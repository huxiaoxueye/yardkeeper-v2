import {historicalBackend} from '../../qa/history-source.mjs'
import {execFileSync} from 'node:child_process'
import {pathToFileURL,fileURLToPath} from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createApp} from '../server.mjs'
let serial=0
async function launch(appFactory=createApp, opts={demo:true}){
 const app=appFactory(opts);await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+app.server.address().port
 async function req(path,token,yard,role,body){const headers={};if(token)headers.authorization='Bearer '+token;if(yard)headers['x-yard-id']=yard;if(role)headers['x-role']=role;if(body!==undefined)headers['content-type']='application/json';const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});assert.equal(response.headers.get('cache-control'),'no-store');return {status:response.status,body:await response.json()}}
 const post=(path,token,yard,role,body={})=>req(path,token,yard,role,{clientRequestId:'cu-'+(++serial),...body})
 const login=async id=>ok(await req('/api/demo/session',null,null,null,{identityId:id})).token
 return {app,req,post,login,close:()=>app.close()}
}
function ok(r,n=201){assert.equal(r.status,n,JSON.stringify(r.body));return r.body}
async function make(a){const manager=await a.login('demo-manager'),owner=await a.login('demo-owner'),other=await a.login('demo-owner-other'),visitor=await a.login('demo-visitor');const yard=ok(await a.post('/api/onboarding',manager,null,'manager',{name:'合成院',ownerId:'demo-owner'})).yard.id;const m=(p,b)=>a.post(p,manager,yard,'manager',b),o=(p,b)=>a.post(p,owner,yard,'owner',b);const z=ok(await m('/api/zones',{name:'合成区'})).zone.id;const p=ok(await m('/api/points',{zoneId:z,name:'合成点',type:'building',shortNo:'P1'})).point.id;return {manager,owner,other,visitor,yard,m,o,p,items:[{pointId:p,kind:'normal',note:''}]}}
test('actual HTTP custody precision, rejection, explicit version, owner confirmation and independent authorization',async()=>{
 const a=await launch();try{const {manager,owner,other,visitor,yard,m,o,p,items}=await make(a)
 const row={pointId:p,kind:'key',reference:'KEY-1',unit:'把',status:'verified',amount:'0',reason:'',custodianId:'demo-manager'}
 const water={...row,kind:'water-meter',reference:'WATER-1',unit:'m³',amount:'12.345'}
 const unknown={...row,kind:'access-card',reference:'CARD-1',unit:'张',status:'unverified',amount:null,reason:'尚未看到'}
 const body={items,custodyDeclaration:'listed',custodyReason:'',custody:[row,water,unknown],clientRequestId:'new-custody'}
 for(const bad of [{items},{...body,custodyReason:undefined},{...body,custody:[]},{...body,custodyDeclaration:'none'},{...body,custody:[row,row]},{...body,custody:[{...row,amount:0}]},{...body,custody:[{...row,amount:'-1'}]},{...body,custody:[{...water,amount:'1.2345'}]},{...body,custody:[{...row,reference:'1234567890'}]},{...body,custody:[{...row,reason:'门禁密码1234'}]},{...body,custody:[{...row,custodianId:'demo-owner'}]},{...body,custody:[{...row,pointId:'point-b1'}]},{...body,custody:[{...unknown,reason:''}]},{...body,custody:[{...unknown,amount:'0'}]}])assert.equal((await m('/api/handover',bad)).status,400)
 const r=ok(await m('/api/handover',body)).version
 assert.equal(r.contentRevision,1);assert.deepEqual(r.custody.map(x=>x.amount).sort(),['0','12.345',null].sort());assert.equal(r.evidence.length,0)
 assert.equal(ok(await m('/api/handover',body),200).version.id,r.id)
 assert.equal((await m('/api/handover',{...body,custody:[row]})).status,409)
 assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM handover_versions').get().n,1)
 assert.equal((await a.req('/api/handover',other,yard,'owner')).status,403)
 assert.equal((await a.req('/api/handover',visitor,yard,'owner')).status,403)
 assert.equal(ok(await a.req('/api/handover',owner,yard,'owner'),200).versions.length,0)
 const view=ok(await a.req('/api/handover',manager,yard,'manager'),200);assert.equal(view.capabilities.evidenceVersion,1);assert.deepEqual(view.versions[0].allowedActions,['submit'])
 assert.equal((await m('/api/handover/'+r.id+'/submit',{expectedContentRevision:0})).status,409)
 ok(await m('/api/handover/'+r.id+'/submit',{expectedContentRevision:1}))
 assert.equal((await m('/api/handover/'+r.id+'/confirm',{expectedContentRevision:1})).status,403)
 assert.equal((await o('/api/handover/'+r.id+'/confirm',{expectedContentRevision:0})).status,409)
 const confirm=ok(await o('/api/handover/'+r.id+'/confirm',{expectedContentRevision:1}));assert.equal(confirm.version.state,'confirmed');assert.equal(confirm.onboarding.authorizationEffective,false)
 assert.equal((await m('/api/onboarding/activate')).status,409)
 assert.throws(()=>a.app.db.prepare('UPDATE handover_custody SET amount_text=? WHERE handover_id=?').run('9',r.id))
 assert.equal(ok(await a.req('/api/handover',owner,yard,'owner'),200).versions[0].custody.length,3)
 assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM mandate_versions').get().n,0)
 assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM v02_events WHERE object_id=?').get(r.id).n,3)
 }finally{await a.close()}
})
test('return creates independent version; revoked real custodian prevents submit and confirm',async()=>{
 const a=await launch();try{const {yard,m,o,p,items,owner}=await make(a)
 a.app.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(yard)
 const row={pointId:p,kind:'remote',reference:'REMOTE-1',unit:'个',status:'verified',amount:'2',reason:'',custodianId:'demo-dual'}
 const r=ok(await m('/api/handover',{items,custodyDeclaration:'listed',custodyReason:'',custody:[row]})).version
 a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-dual'").run(yard)
 assert.equal((await m('/api/handover/'+r.id+'/submit',{expectedContentRevision:1})).status,409)
 a.app.db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id='demo-dual'").run(yard)
 ok(await m('/api/handover/'+r.id+'/submit',{expectedContentRevision:1}))
 a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-dual'").run(yard)
 assert.equal((await o('/api/handover/'+r.id+'/confirm',{expectedContentRevision:1})).status,409)
 assert.deepEqual(ok(await a.req('/api/handover',owner,yard,'owner'),200).versions[0].allowedActions,['return'])
 ok(await o('/api/handover/'+r.id+'/return',{expectedContentRevision:1,reason:'责任人待核'}))
 const n=ok(await m('/api/handover',{items,custodyDeclaration:'unverified',custodyReason:'接手尚未完成',custody:[]})).version
 assert.notEqual(r.id,n.id);assert.equal(n.revision,2);assert.equal(a.app.db.prepare('SELECT amount_text FROM handover_custody WHERE handover_id=?').get(r.id).amount_text,'2')
 }finally{await a.close()}
})
test('actual prior schema8 API confirmed handover and authorization survive schema9, never fabricated custody',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'yk-custody-')),dbPath=join(dir,'old.sqlite')
 let a,b
 try{
 const source=historicalBackend(fileURLToPath(new URL('../..',import.meta.url)),'v0.5.2').archive
 execFileSync('tar',['-x','-C',dir],{input:source})
 const {createApp:oldApp}=await import(pathToFileURL(join(dir,'backend/server.mjs')).href)
 a=await launch(oldApp,{demo:true,dbPath});const {yard,m,o,p,items}=await make(a)
 const hand=ok(await m('/api/handover',{items})).version
 ok(await m('/api/handover/'+hand.id+'/submit'));ok(await o('/api/handover/'+hand.id+'/confirm'))
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
 const md=ok(await m('/api/mandates',{items:[{pointId:p,serviceCode:'test',scopeDescription:'合成巡查',pricingKind:'included',frequency:'daily',feeLimitMinor:0,acceptanceMode:'manager'}],effectiveFrom:date,effectiveTo:date})).version
 ok(await m('/api/mandates/'+md.id+'/submit'));ok(await o('/api/mandates/'+md.id+'/confirm'));ok(await m('/api/onboarding/activate'))
 const old=a.app.db.prepare('SELECT * FROM handover_versions WHERE id=?').get(hand.id)
 assert.equal(a.app.db.prepare('SELECT max(version) AS n FROM schema_migrations').get().n,8);await a.close();a=null
 b=await launch(createApp,{demo:true,dbPath});assert.equal(b.app.db.prepare('SELECT max(version) AS n FROM schema_migrations').get().n,11)
 const owner=await b.login('demo-owner'),manager=await b.login('demo-manager')
 const list=ok(await b.req('/api/handover',owner,yard,'owner'),200)
 assert.equal(list.versions[0].id,hand.id);assert.equal(list.versions[0].custodyDeclaration,null);assert.equal(list.versions[0].contentRevision,0);assert.deepEqual(list.versions[0].custody,[])
 const {custody_declaration,custody_reason,content_revision,...same}=b.app.db.prepare('SELECT * FROM handover_versions WHERE id=?').get(hand.id);assert.deepEqual(same,{...old})
 assert.equal(ok(await b.req('/api/onboarding',manager,yard,'manager'),200).onboarding.authorizationEffective,true)
 assert.equal((await b.post('/api/handover',manager,yard,'manager',{items,custodyDeclaration:'none',custodyReason:'',custody:[]})).status,409)
 assert.deepEqual(b.app.db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{if(a)await a.close();if(b)await b.close();rmSync(dir,{recursive:true,force:true})}
})
test('schema9 backup restores exact readings and original custodian snapshot after rename',async()=>{
 const {createBackup,restoreBackup}=await import('../backup.mjs')
 const dir=mkdtempSync(join(tmpdir(),'custody-backup-')),dbPath=join(dir,'source.sqlite')
 let app,restored
 try{
  app=await launch(createApp,{demo:true,dbPath})
  const {yard,p,m,o,items}=await make(app)
  const row={pointId:p,kind:'electric-meter',reference:'E-1',unit:'kWh',amount:'0.010',status:'verified',reason:'',custodianId:'demo-manager'}
  const v=ok(await m('/api/handover',{items,custodyDeclaration:'listed',custodyReason:'',custody:[row]})).version
  assert.ok(v.custody[0].custodianName)
  const path='/api/handover/'+v.id
  assert.equal((await m(path+'/submit')).status,409)
  ok(await m(path+'/submit',{expectedContentRevision:1}))
  assert.equal((await o(path+'/confirm')).status,409)
  ok(await o(path+'/confirm',{expectedContentRevision:1}))
  app.app.db.prepare("UPDATE identities SET name='合成新称呼' WHERE id='demo-manager'").run()
  const dest=join(dir,'backup'),b=await createBackup(dbPath,dest)
  restoreBackup(dest,join(dir,'restore'),b.manifestSha256)
  restored=await launch(createApp,{demo:true,dbPath:join(dir,'restore','database.sqlite')})
  const list=ok(await restored.req('/api/handover',await restored.login('demo-owner'),yard,'owner'),200)
  assert.equal(list.managers.find(m=>m.id==='demo-manager').name,'合成新称呼')
  assert.deepEqual(list.versions[0].custody,v.custody)
  assert.equal(list.versions[0].state,'confirmed')
 }finally{if(app)await app.close();if(restored)await restored.close();rmSync(dir,{recursive:true,force:true})}
})
