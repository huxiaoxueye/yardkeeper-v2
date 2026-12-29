import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createApp} from '../../backend/server.mjs'
import {createPreflight,initializeEmptyFixture} from './preflight.mjs'

async function listen(server){
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
 return 'http://127.0.0.1:'+server.address().port
}
const close=server=>new Promise(r=>server.close(r))
async function http(base,path,status,body,token,headers={}){
 const h={'content-type':'application/json',...headers}
 if(token)h.authorization='Bearer '+token
 const res=await fetch(base+path,{method:body?'POST':'GET',headers:h,body:JSON.stringify(body),signal:AbortSignal.timeout(5000)})
 assert.equal(res.headers.get('cache-control'),'no-store')
 const data=await res.json()
 if(status===null)return res.status
 assert.equal(res.status,status,path+' '+(data.error?.code??res.status))
 return data
}
async function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'yk-synthetic-')),dbPath=join(dir,'test.sqlite')
 let app,pf,api,base,time=Date.now(),calls=0
 const proofs=new Map(),key=randomBytes(32)
 const settings={mode:'isolated-synthetic',appId:'syn-app',key,clock:()=>time,
  transport:async({appId,code})=>{
   calls++
   if(code==='syn-error')throw Error('discard-upstream-details')
   if(code==='syn-wrong')return {ok:true,openid:'syn-other',appId:'syn-mismatch'}
   return {ok:true,appId,openid:code.split('_')[0],session_key:'discard-this-value'}
  },
  verifyContact:ref=>proofs.get(ref)}
 const stop=async()=>{if(pf)await close(pf.server);if(app)await app.close()}
 t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true})})
 async function start(first){
  app=createApp({demo:false,dbPath})
  const {db}=app
  if(first){
   initializeEmptyFixture(db)
   db.exec(`INSERT INTO identities VALUES ('syn-manager','合成管家'),('syn-owner','合成业主'),('syn-next','合成成员');
    INSERT INTO yards(id,name) VALUES('syn-yard','合成甲院'),('syn-other','合成乙院');
    INSERT INTO memberships(identity_id,yard_id,role) VALUES('syn-manager','syn-yard','manager')`)
  }
  pf=createPreflight({...settings,db})
  if(first){
   pf.seedBinding('syn-manager','syn-m')
   pf.provision({id:'syn-r',inviter:'syn-manager',target:'syn-owner',role:'owner',yard:'syn-yard',contact:'syn-independent'})
   pf.provision({id:'syn-next',inviter:'syn-manager',target:'syn-next',role:'manager',yard:'syn-yard',contact:'syn-second'})
  }
  base=await listen(pf.server);api=await listen(app.server)
 }
 await start(true)
 const post=(route,data,status=201,token,headers)=>http(base,'/api/wechat/'+route,status,data,token,headers)
 const login=(code,status)=>post('session',{code},status)
 const normal=(path,status,token,headers,body)=>http(api,'/api/'+path,status,body,token,headers)
 const prepare=async(code='syn-u_one',reservationId='syn-r')=>{
  const {token}=await login('syn-m_'+code)
  const {invite}=await post('invite',{reservationId},201,token)
  const {preToken}=await login(code)
  const {challenge}=await post('challenge',{invite},201,preToken)
  const evidence={...pf.verificationContext(challenge),verified:true,id:'syn-proof',contact:reservationId==='syn-r'?'syn-independent':'syn-second',expiresMs:time+60000}
  proofs.set(code,evidence)
  const payload={challenge,invite,opaqueProof:code}
  return {invite,challenge,preToken,evidence,token,payload,claim:(status=201)=>post('claim',payload,status,preToken)}
 }
 return {post,login,normal,prepare,settings,proofs,get calls(){return calls},get db(){return app.db},
  restart:async()=>{await stop();await start(false)},advance:n=>{time+=n}}
}
test('missing configuration and all live modes stay disabled, original server unchanged',async t=>{
 const x=await fixture(t)
 for(const overrides of [{mode:'live'},{mode:'mock'},{mode:undefined},{verifyContact:null},{key:null},{appId:null},{transport:null}]){
  const {server}=createPreflight({...x.settings,db:x.db,...overrides})
  try{await http(await listen(server),'/api/wechat/session',503,{code:'syn-disabled'})}finally{await close(server)}
 }
 assert.equal(x.calls,0)
 assert.equal((await x.normal('health',200)).wechatConfigured,false)
 await x.normal('wechat/session',503,null,{}, {code:'syn-disabled'})
 await x.normal('demo/session',404,null,{}, {identityId:'demo-owner'})
 const demo=createApp({demo:true})
 try{assert.throws(()=>initializeEmptyFixture(demo.db),e=>e.status===503)}finally{await demo.close()}
})
test('strict input, no private upstream response, durable single-attempt exchange',async t=>{
 const x=await fixture(t)
 for(const extra of [{phone:'synthetic'},{role:'manager'},{openid:'syn-m'},{identityId:'demo-owner'}])
  await x.post('session',{code:'syn-z',...extra},400)
 assert.equal(x.calls,0)
 const error=await x.login('syn-error',502)
 assert.equal(error.error.code,'EXCHANGE_FAILED')
 await x.login('syn-wrong',401)
 await x.restart()
 await x.login('syn-error',409)
 const login=await x.login('syn-z')
 assert.deepEqual(Object.keys(login).sort(),['expiresMs','preToken','synthetic'])
 await x.normal('me',401,login.preToken)
 await x.post('invite',{reservationId:'syn-r'},401,login.preToken)
 await x.post('invite',{reservationId:'syn-r',role:'manager'},400,login.preToken)
 await x.post('session',{code:'syn-y'},400,null,{'x-role':'manager'})
 assert.equal(x.calls,3)
})
test('proof bound to independent contact, challenge, subject, reservation and expiry',async t=>{
 const x=await fixture(t),a=await x.prepare()
 const {preToken}=await x.login('syn-other')
 await x.post('challenge',{invite:a.invite},409,preToken)
 await x.post('claim',a.payload,403,preToken)
 await x.post('claim',{...a.payload,phone:'synthetic'},400,a.preToken)
 await x.post('claim',{...a.payload,opaqueProof:'untrusted'},403,a.preToken)
 for(const change of [{verified:false},{subject:'different'},{challenge:'different'},{reservationId:'syn-next'},{contact:'syn-other'},{expiresMs:1}]){
  x.proofs.set(a.payload.opaqueProof,{...a.evidence,...change})
  await a.claim(403)
 }
 assert.equal(x.db.prepare('SELECT count(*) n FROM pf_proofs').get().n,0)
 assert.equal(x.db.prepare('SELECT count(*) n FROM memberships').get().n,1)
})
test('revoke, inviter authority loss, invitation expiry and pre-session expiry',async t=>{
 const x=await fixture(t),a=await x.prepare()
 await x.post('revoke',{invite:a.invite},201,a.token)
 await a.claim(404)
 const b=await x.prepare('syn-u_two')
 x.db.exec("UPDATE memberships SET active=0 WHERE identity_id='syn-manager'")
 await b.claim(404)
 await x.post('invite',{reservationId:'syn-r'},403,b.token)
 x.db.exec("UPDATE memberships SET active=1 WHERE identity_id='syn-manager'")
 await b.claim(404)
 const c=await x.prepare('syn-u_three')
 x.advance(120001);await c.claim(403)
 x.advance(180000);await c.claim(401)
 x.advance(300000);await c.claim(404)
})
test('failed member insert rolls back all writes, duplicate claim commits once, receipt cannot be reused',async t=>{
 const x=await fixture(t),a=await x.prepare()
 x.db.exec("CREATE TEMP TRIGGER simulated_failure BEFORE INSERT ON memberships BEGIN SELECT RAISE(ABORT,'synthetic'); END")
 await a.claim(503)
 assert.equal(x.db.prepare("SELECT state FROM pf_invites").get().state,'open')
 assert.equal(x.db.prepare('SELECT count(*) n FROM pf_bindings').get().n,1)
 assert.equal(x.db.prepare('SELECT count(*) n FROM pf_proofs').get().n,0)
 await x.restart()
 const statuses=await Promise.all([a.claim(null),a.claim(null)])
 assert.deepEqual(statuses.sort(),[201,404])
 const b=await x.prepare('syn-b_first','syn-next')
 await b.claim(409)
 x.proofs.set(b.payload.opaqueProof,{...b.evidence,id:'syn-second-proof'})
 const second=await b.claim()
 assert.deepEqual((await x.normal('me',200,second.token)).yards[0].roles,['manager'])
 assert.deepEqual(x.db.prepare('PRAGMA foreign_key_check').all(),[])
})
test('original v0.5.5 session, yard/role checks, restart, logout and live revocation',async t=>{
 const x=await fixture(t),a=await x.prepare()
 const {token}=await a.claim()
 await x.restart()
 await a.claim(404)
 const me=await x.normal('me',200,token)
 assert.equal(me.identity.id,'syn-owner');assert.deepEqual(me.yards[0].roles,['owner'])
 const headers={'x-role':'owner','x-yard-id':'syn-yard'}
 await x.normal('points',200,token,headers)
 await x.normal('points',403,token,{...headers,'x-role':'manager'})
 await x.normal('points',403,token,{...headers,'x-yard-id':'syn-other'})
 await x.post('invite',{reservationId:'syn-next'},403,token)
 const rows=['pf_codes','pf_pre','pf_bindings','pf_invites','pf_reservations','pf_proofs','sessions'].map(name=>x.db.prepare('SELECT * FROM '+name).all())
 for(const secret of [a.invite,a.challenge,a.preToken,token,'syn-u_one','syn-independent','discard-this-value'])
  assert.ok(!JSON.stringify(rows).includes(secret))
 await x.normal('logout',200,token,{},{});await x.normal('me',401,token)
 const again=await x.login('syn-u_again')
 assert.notEqual(again.token,token)
 x.db.exec("UPDATE memberships SET active=0 WHERE identity_id='syn-owner'")
 assert.deepEqual((await x.normal('me',200,again.token)).yards,[])
 await x.normal('points',403,again.token,headers)
 await x.login('syn-u_last',403)
})
test('reservation withdrawal, replacement, membership expiry and simultaneous code redemption',async t=>{
 const x=await fixture(t)
 const results=await Promise.all([x.login('syn-repeat',null),x.login('syn-repeat',null)])
 assert.deepEqual(results.sort(),[201,409]);assert.equal(x.calls,1)
 const a=await x.prepare()
 await x.post('invite',{reservationId:'syn-r'},201,a.token)
 await a.claim(404)
 const b=await x.prepare('syn-u_next')
 x.db.exec("UPDATE pf_reservations SET enabled=0 WHERE id='syn-r'")
 await b.claim(404)
 await x.post('invite',{reservationId:'syn-r'},403,b.token)
 const c=await x.prepare('syn-c','syn-next')
 x.db.exec("UPDATE memberships SET expires_at='2000-01-01T00:00:00.000Z' WHERE identity_id='syn-manager'")
 await c.claim(404)
 await x.login('syn-m_relogin',403)
 await x.normal('points',403,c.token,{'x-role':'manager','x-yard-id':'syn-yard'})
})

test('fixture path, exact schema and non-synthetic rows fail closed; ephemeral loopback only',async t=>{
 const x=await fixture(t)
 const {server}=createPreflight({...x.settings,db:x.db})
 assert.throws(()=>server.listen(0,'0.0.0.0'),e=>e.status===503)
 assert.throws(()=>server.listen(8080,'127.0.0.1'),e=>e.status===503)
 const fresh=createApp({demo:false})
 try{assert.throws(()=>initializeEmptyFixture(fresh.db),e=>e.status===503)}finally{await fresh.close()}
 x.db.exec("INSERT INTO identities VALUES('not-synthetic','隔离拒绝测试')")
 await x.login('syn-denied',503);assert.equal(x.calls,0)
 x.db.exec("DELETE FROM identities WHERE id='not-synthetic'; INSERT INTO yards(id,name) VALUES('not-synthetic','隔离拒绝测试')")
 await x.login('syn-denied',503);assert.equal(x.calls,0)
 x.db.exec("DELETE FROM yards WHERE id='not-synthetic'")
 x.db.exec("DELETE FROM schema_migrations WHERE version=10")
 await x.login('syn-denied',503);assert.equal(x.calls,0)
})
