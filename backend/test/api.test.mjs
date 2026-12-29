import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.mjs'

async function running(t,config={demo:true}) {
  const app=createApp(config)
  t.after(()=>app.close())
  await new Promise((r,j)=>{
    app.server.once('error',j)
    app.server.listen(0,'127.0.0.1',r)
  })
  const base='http://127.0.0.1:'+app.server.address().port
  async function http(path,{token,yard,role,method='GET',body}={}) {
    const headers={}
    if(token)headers.Authorization='Bearer '+token
    if(yard)headers['X-Yard-Id']=yard
    if(role)headers['X-Role']=role
    if(body!==undefined)headers['Content-Type']='application/json'
    const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)})
    assert.equal(r.headers.get('cache-control'),'no-store')
    return {status:r.status,b:await r.json()}
  }
  async function login(identityId) {
    const r=await http('/api/demo/session',{method:'POST',body:{identityId}})
    assert.equal(r.status,201)
    return r.b
  }
  return {...app,http,login}
}
const auth=(login,yard='yard-a',role='owner')=>({token:login.token,yard,role})
const post=(login,body,yard='yard-a',role='owner')=>({...auth(login,yard,role),method:'POST',body})
function verifyError(r,status,code) {assert.equal(r.status,status);assert.equal(r.b.error.code,code)}
test('demo defaults disabled and actual WeChat not configured',async t=>{
  const a=await running(t,{demo:false})
  assert.deepEqual((await a.http('/api/health')).b,{ok:true,version:'0.6.4',demo:false,wechatConfigured:false})
  verifyError(await a.http('/api/demo/identities'),404,'NOT_AVAILABLE')
  verifyError(await a.http('/api/demo/session',{method:'POST',body:{identityId:'demo-owner'}}),404,'NOT_AVAILABLE')
  verifyError(await a.http('/api/wechat/session',{method:'POST',body:{code:'not-a-real-wechat-code'}}),503,'WECHAT_NOT_CONFIGURED')
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM identities').get().n,0)
})
test('demo DB fixture explicit, six role variants and token hashes only',async t=>{
  const a=await running(t)
  const identities=(await a.http('/api/demo/identities')).b.identities
  assert.equal(identities.length,6)
  const owner=await a.login('demo-owner'),mgr=await a.login('demo-manager'),dual=await a.login('demo-dual'),visitor=await a.login('demo-visitor'),other=await a.login('demo-owner-other')
  assert.deepEqual(owner.yards.map(({id,roles})=>({id,roles})),[{id:'yard-a',roles:['owner']}])
  assert.deepEqual(mgr.yards.map(({id,roles})=>({id,roles})),[{id:'yard-a',roles:['manager']},{id:'yard-b',roles:['manager']}])
  assert.deepEqual(dual.yards.map(({id,roles})=>({id,roles})),[{id:'yard-a',roles:['manager','owner']}])
  assert.deepEqual(visitor.yards,[])
  assert.deepEqual(other.yards.map(x=>x.id),['yard-b'])
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash=?').get(owner.token).n,0)
  assert.match(a.db.prepare('SELECT token_hash FROM sessions LIMIT 1').get().token_hash,/^[0-9a-f]{64}$/)
})
test('explicit context and every query respects active membership',async t=>{
  const a=await running(t), owner=await a.login('demo-owner'),mgr=await a.login('demo-manager'),dual=await a.login('demo-dual'),visitor=await a.login('demo-visitor')
  for(const path of ['/api/home','/api/points','/api/requests','/api/contact']){
    verifyError(await a.http(path),401,'LOGIN_REQUIRED')
    verifyError(await a.http(path,{token:owner.token}),400,'CONTEXT_REQUIRED')
    verifyError(await a.http(path,auth(owner,'yard-b')),403,'FORBIDDEN')
    verifyError(await a.http(path,auth(owner,'yard-a','manager')),403,'FORBIDDEN')
    verifyError(await a.http(path,auth(visitor)),403,'FORBIDDEN')
    assert.equal((await a.http(path,auth(mgr,'yard-b','manager'))).status,200)
  }
  assert.equal((await a.http('/api/home',auth(dual,'yard-a','manager'))).b.role,'manager')
  assert.equal((await a.http('/api/home',auth(dual))).b.role,'owner')
  const home=(await a.http('/api/home',auth(owner))).b
  assert.equal(home.yard.id,'yard-a')
  assert.match(home.message,/不代表现场正常/)
  assert.equal(home.recentResults.length,0)
  a.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=?').run('demo-manager','yard-b')
  verifyError(await a.http('/api/home',auth(mgr,'yard-b','manager')),403,'FORBIDDEN')
  assert.deepEqual((await a.http('/api/yards',{token:mgr.token})).b.yards.map(x=>x.id),['yard-a'])
  a.db.prepare('UPDATE memberships SET expires_at=? WHERE identity_id=?').run('2000-01-01T00:00:00.000Z','demo-owner')
  verifyError(await a.http('/api/home',auth(owner)),403,'FORBIDDEN')
})
test('same QR grants only authorized private or separately published public data',async t=>{
  const a=await running(t),owner=await a.login('demo-owner'),mgr=await a.login('demo-manager'),dual=await a.login('demo-dual'),other=await a.login('demo-owner-other'),visitor=await a.login('demo-visitor')
  const p=(await a.http('/api/points',auth(owner))).b.points
  const p1=p.find(x=>x.id==='point-a1'),p2=p.find(x=>x.id==='point-a2')
  const url='/api/scan/'+p1.code
  const pub=(await a.http(url)).b
  assert.deepEqual(Object.keys(pub).sort(),['summary','title','visibility'])
  assert.equal(pub.visibility,'public')
  for(const i of [other,visitor])assert.deepEqual((await a.http(url,{token:i.token,yard:'yard-b',role:'owner'})).b,pub)
  const privateOwner=(await a.http(url,auth(owner))).b
  assert.equal(privateOwner.visibility,'private')
  assert.equal(privateOwner.point.id,p1.id)
  assert.equal(privateOwner.point.status,'not-recorded')
  assert.equal((await a.http(url,auth(mgr,'yard-a','manager'))).b.visibility,'private')
  const context=(await a.http(url,auth(mgr,'yard-b','manager'))).b
  assert.deepEqual(context,{visibility:'select-context',yard:{id:'yard-a',name:'示范院甲'},roles:['manager']})
  const dualContext=(await a.http(url,{token:dual.token})).b
  assert.deepEqual(dualContext.roles,['manager','owner'])
  assert.equal(dualContext.point,undefined)
  const hidden=(await a.http('/api/scan/'+p2.code))
  verifyError(hidden,404,'NOT_AVAILABLE')
  const revoked=a.db.prepare('SELECT code FROM scan_codes WHERE active=0 LIMIT 1').get().code
  assert.deepEqual(await a.http('/api/scan/'+revoked,auth(owner)),hidden)
  assert.deepEqual(await a.http('/api/scan/unknownunknownabcdef'),hidden)
  const yardCode=owner.yards[0].code
  assert.equal((await a.http('/api/scan/'+yardCode)).b.visibility,'public')
  assert.equal((await a.http('/api/scan/'+yardCode,auth(owner))).b.point,null)
  const b=(await a.http('/api/points',auth(other,'yard-b'))).b.points[0]
  assert.deepEqual(await a.http('/api/scan/'+b.code),hidden)
  assert.deepEqual(await a.http('/api/scan/'+b.code,auth(owner)),hidden)
  a.db.prepare('UPDATE yards SET public_enabled=0 WHERE id=?').run('yard-a')
  assert.deepEqual(await a.http(url),hidden)
  assert.equal((await a.http(url,auth(owner))).b.visibility,'private')
  a.db.prepare('UPDATE yards SET public_enabled=1 WHERE id=?').run('yard-a')
  a.db.prepare('UPDATE public_intros SET published=0 WHERE code=?').run(p1.code)
  assert.deepEqual(await a.http(url),hidden)
  a.db.prepare('UPDATE scan_codes SET active=0 WHERE code=?').run(p1.code)
  assert.deepEqual(await a.http(url,auth(owner)),hidden)
})
test('new request has no authorization; idempotency and conflicts; multi-yard isolation',async t=>{
  const a=await running(t),owner=await a.login('demo-owner'),mgr=await a.login('demo-manager'),other=await a.login('demo-owner-other'),dual=await a.login('demo-dual')
  const body={title:'检查花架',description:'希望了解情况',pointId:'point-a1',clientRequestId:'r001',desiredDate:'2027-01-10'}
  const r=await a.http('/api/requests',post(owner,body))
  assert.equal(r.status,201)
  assert.equal(r.b.request.authorization,false)
  assert.equal(r.b.request.status,'awaiting-reply')
  assert.equal(r.b.replayed,false)
  const reps=await Promise.all(Array.from({length:8},()=>a.http('/api/requests',post(owner,body))))
  for(const rr of reps){assert.equal(rr.status,200);assert.equal(rr.b.replayed,true);assert.deepEqual(rr.b.request,r.b.request)}
  verifyError(await a.http('/api/requests',post(owner,{...body,title:'内容变化'})),409,'IDEMPOTENCY_CONFLICT')
  verifyError(await a.http('/api/requests',post(owner,{...body,clientRequestId:'r002',pointId:'point-b1'})),400,'POINT_NOT_IN_YARD')
  verifyError(await a.http('/api/requests',post(mgr,body,'yard-a','manager')),403,'FORBIDDEN')
  verifyError(await a.http('/api/requests',post(dual,body,'yard-a','manager')),403,'FORBIDDEN')
  verifyError(await a.http('/api/requests',post(owner,{...body,authorization:true})),400,'INVALID_INPUT')
  verifyError(await a.http('/api/requests',post(owner,{...body,desiredDate:'2027-02-30'})),400,'INVALID_INPUT')
  assert.equal((await a.http('/api/home',auth(mgr,'yard-a','manager'))).b.todos[0].id,r.b.request.id)
  assert.deepEqual((await a.http('/api/home',auth(mgr,'yard-b','manager'))).b.todos,[])
  assert.equal((await a.http('/api/requests',auth(other,'yard-b'))).b.requests.length,0)
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM requests').get().n,1)
  const concurrently=await Promise.all(Array.from({length:12},()=>a.http('/api/requests',post(owner,{...body,clientRequestId:'r002'}))))
  assert.equal(concurrently.filter(x=>x.status===201).length,1)
  assert.equal(new Set(concurrently.map(x=>x.b.request.id)).size,1)
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM requests').get().n,2)
})
test('contact is a separate message, idempotent, not a request or authorization',async t=>{
  const a=await running(t),owner=await a.login('demo-owner'),mgr=await a.login('demo-manager')
  const o={body:'询问服务安排',clientRequestId:'msg1'}
  const r=await a.http('/api/contact',post(owner,o))
  assert.equal(r.status,201)
  assert.equal((await a.http('/api/contact',post(owner,o))).b.replayed,true)
  verifyError(await a.http('/api/contact',post(owner,{...o,body:'变化'})),409,'IDEMPOTENCY_CONFLICT')
  assert.equal((await a.http('/api/contact',auth(mgr,'yard-a','manager'))).b.messages.length,1)
  assert.equal((await a.http('/api/contact',auth(mgr,'yard-b','manager'))).b.messages.length,0)
  assert.equal((await a.http('/api/requests',auth(owner))).b.requests.length,0)
})
test('logout and mode mismatch preserve boundary',async t=>{
  const a=await running(t),owner=await a.login('demo-owner')
  assert.equal((await a.http('/api/logout',{token:owner.token,method:'POST'})).status,200)
  verifyError(await a.http('/api/me',{token:owner.token}),401,'LOGIN_REQUIRED')
  const dir=mkdtempSync(join(tmpdir(),'yardkeeper-test-'))
  try{
    const dbPath=join(dir,'db.sqlite')
    const demo=createApp({demo:true,dbPath})
    const code=demo.db.prepare('SELECT code FROM scan_codes LIMIT 1').get().code
    await demo.close()
    assert.throws(()=>createApp({demo:false,dbPath}),/mode mismatch/)
    const again=createApp({demo:true,dbPath})
    assert.ok(again.db.prepare('SELECT code FROM scan_codes WHERE code=?').get(code))
    await again.close()
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('scan-origin owner request requires exact current code; historical retry is harmless; manual remains explicit',async t=>{
 const a=await running(t),owner=await a.login('demo-owner'),manager=await a.login('demo-manager'),other=await a.login('demo-owner-other')
 const p=(await a.http('/api/points',auth(owner))).b.points
 const p1=p.find(x=>x.id==='point-a1'),p2=p.find(x=>x.id==='point-a2')
 const body={title:'扫码请管家核对',description:'合成定位验证',pointId:p1.id,scanCode:p1.code,clientRequestId:'scan-001'}
 verifyError(await a.http('/api/requests',post(owner,{...body,pointId:p2.id})),409,'SCAN_CONTEXT_INVALID')
 verifyError(await a.http('/api/requests',post(owner,{...body,scanCode:owner.yards[0].code})),409,'SCAN_CONTEXT_INVALID')
 const bpoint=(await a.http('/api/points',auth(other,'yard-b'))).b.points[0]
 verifyError(await a.http('/api/requests',post(other,{...body,pointId:bpoint.id},'yard-b')),409,'SCAN_CONTEXT_INVALID')
 const first=await a.http('/api/requests',post(owner,body))
 assert.equal(first.status,201);assert.equal(first.b.request.authorization,false)
 assert.equal(a.db.prepare('SELECT COUNT(*) n FROM requests').get().n,1)
 // Stop the actual label through normal public API; not a DB-only deletion.
 const stopped=await a.http('/api/labels/'+p1.code+'/mismatch',post(manager,{reason:'物理位置待核对',clientRequestId:'stop-001'},'yard-a','manager'))
 assert.equal(stopped.status,201)
 assert.equal((await a.http('/api/scan/'+p1.code,auth(owner))).status,404)
 const same=await a.http('/api/requests',post(owner,body))
 assert.equal(same.status,200);assert.equal(same.b.replayed,true);assert.equal(same.b.request.id,first.b.request.id)
 verifyError(await a.http('/api/requests',post(owner,{...body,clientRequestId:'scan-002'})),409,'SCAN_CONTEXT_INVALID')
 verifyError(await a.http('/api/requests',post(owner,{...body,scanCode:p2.code})),409,'IDEMPOTENCY_CONFLICT')
 assert.equal(a.db.prepare('SELECT COUNT(*) n FROM requests').get().n,1)
 // An explicitly newly selected manual point is still valid and is not labeled a scan.
 const manual=await a.http('/api/requests',post(owner,{title:'手动选择点位',description:'重新核对',pointId:p1.id,clientRequestId:'manual-001'}))
 assert.equal(manual.status,201)
 assert.equal(a.db.prepare('SELECT COUNT(*) n FROM requests').get().n,2)
 assert.match(a.db.prepare('SELECT reason FROM request_events WHERE request_id=?').get(first.b.request.id).reason,/扫码定位已核验/)
 assert.match(a.db.prepare('SELECT reason FROM request_events WHERE request_id=?').get(manual.b.request.id).reason,/明确手工定位/)
})
