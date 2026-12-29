import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createApp} from '../server.mjs'
import {migrateOnboarding,serviceAuthorization,serviceScope} from '../onboarding.mjs'
async function launch(opts={demo:true}){
 const app=createApp(opts)
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+app.server.address().port
 let serial=0
 const req=async(path,token=null,yard=null,role=null,body=undefined)=>{
  const headers={}
  if(token)headers.authorization='Bearer '+token
  if(yard)headers['x-yard-id']=yard
  if(role)headers['x-role']=role
  if(body!==undefined)headers['content-type']='application/json'
  const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)})
  assert.equal(response.headers.get('cache-control'),'no-store')
  return {s:response.status,b:await response.json()}
 }
 const login=async(id)=>{const r=await req('/api/demo/session',null,null,null,{identityId:id});assert.equal(r.s,201);return r.b.token}
 const post=(path,token,yard,role,body={})=>req(path,token,yard,role,{clientRequestId:'reg-'+(++serial),...body})
 return {app,req,post,login,close:()=>app.close()}
}
const good=(x,status=201)=>{assert.equal(x.s,status,JSON.stringify(x.b));return x.b}
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
test('01 legacy scan remains scoped; migration does not turn seed into a contract; twice applied',async()=>{
 const a=await launch()
 try{
  const m=await a.login('demo-manager')
  const v=await a.login('demo-visitor')
  const p=a.app.db.prepare("SELECT code FROM scan_codes WHERE point_id='point-a1' AND active=1").get().code
  assert.deepEqual((await a.req('/api/scan/'+p,v)).b,{visibility:'public',title:'观赏花架',summary:'这是一处用于演示的花园景物。'})
  assert.equal((await a.req('/api/onboarding',m,'yard-a','manager')).b.onboarding.status,'draft')
  assert.equal(serviceAuthorization(a.app.db,'yard-a').effective,false)
  migrateOnboarding(a.app.db,{demo:true})
  assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM public_intro_versions').get().n,2)
  a.app.db.prepare('UPDATE public_intros SET published=0 WHERE code=?').run(p)
  assert.equal((await a.req('/api/scan/'+p)).s,404)
 }finally{await a.close()}
})
test('02 demo creates isolated draft, idempotency, cross-yard and self-owner rejected',async()=>{
 const a=await launch()
 try{
  const m=await a.login('demo-manager'),o=await a.login('demo-owner'),d=await a.login('demo-dual'),other=await a.login('demo-owner-other')
  const payload={name:'合成测试院',ownerId:'demo-owner',clientRequestId:'new-yard'}
  assert.equal((await a.req('/api/onboarding',o,null,'owner',payload)).s,403)
  assert.equal((await a.post('/api/onboarding',d,null,'manager',{name:'自批院',ownerId:'demo-dual'})).s,400)
  const made=good(await a.req('/api/onboarding',m,null,'manager',payload))
  const yard=made.yard.id
  assert.equal(made.onboarding.authorizationEffective,false)
  assert.equal(good(await a.req('/api/onboarding',m,null,'manager',payload),200).yard.id,yard)
  assert.equal((await a.req('/api/onboarding',m,null,'manager',{...payload,name:'另一个名字'})).s,409)
  assert.equal((await a.req('/api/zones',other,yard,'owner')).s,403)
  assert.equal((await a.post('/api/zones',o,yard,'owner',{name:'禁建'})).s,403)
  assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM scan_codes WHERE yard_id=?').get(yard).n,0)
  a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(yard)
  assert.equal((await a.req('/api/onboarding',m,null,'manager',payload)).s,403)
 }finally{await a.close()}
})
test('03–14 complete HTTP workflow, separate versions, denied self-confirm, authorization, public lifecycle',async(t)=>{
 const a=await launch()
 try{
  const manager=await a.login('demo-manager'),owner=await a.login('demo-owner'),other=await a.login('demo-owner-other'),dual=await a.login('demo-dual'),visitor=await a.login('demo-visitor')
  const yard=good(await a.post('/api/onboarding',manager,null,'manager',{name:'私人测试院甲',ownerId:'demo-owner'})).yard.id
  const m=(path,body)=>a.post(path,manager,yard,'manager',body),o=(path,body)=>a.post(path,owner,yard,'owner',body)
  const list=(path)=>a.req(path,manager,yard,'manager')
  let zone,p1,p2,p3,h,md
  await t.test('03 zones/points scoped, stable code and uninspected defaults',async()=>{
   zone=good(await m('/api/zones',{name:'后园'})).zone
   assert.equal((await m('/api/zones',{name:'后园'})).s,409)
   assert.equal((await m('/api/points',{zoneId:'forged',name:'错院',type:'garden',shortNo:'X'})).s,404)
   p1=good(await m('/api/points',{zoneId:zone.id,name:'仅内部花架',type:'garden',shortNo:'F01'})).point
   p2=good(await m('/api/points',{zoneId:zone.id,name:'私有排水口',type:'drainage',shortNo:'P02'})).point
   p3=good(await m('/api/points',{zoneId:zone.id,name:'隐私门锁',type:'lock',shortNo:'S03'})).point
   assert.equal((await m('/api/points',{zoneId:zone.id,name:'重复',type:'garden',shortNo:'P02'})).s,409)
   assert.equal(p1.status,'not-recorded');assert.equal(p1.code,null)
   const r=good(await list('/api/zones'),200)
   assert.equal(r.points.length,3);assert.equal(r.points.every(x=>x.zoneId===zone.id),true)
  })
  const hItems=()=>[{pointId:p1.id,kind:'normal',note:''},{pointId:p2.id,kind:'existing-damage',note:'合成既有破损'},{pointId:p3.id,kind:'not-inspected',note:'尚未准入'}]
  const mandateItems=()=>[{pointId:p1.id,serviceCode:'garden',scopeDescription:'只检查',pricingKind:'included',frequency:'每周',feeLimitMinor:0,acceptanceMode:'manager'},{pointId:p2.id,serviceCode:'drainage',scopeDescription:'另报价清理',pricingKind:'quoted',frequency:'每月',feeLimitMinor:20000,acceptanceMode:'owner'},{pointId:p3.id,serviceCode:'lock',scopeDescription:'不管理',pricingKind:'excluded',frequency:'',feeLimitMinor:0,acceptanceMode:'owner'}]
  await t.test('04 partial handover submit blocked; existing damage and uninspected preserved',async()=>{
   assert.equal((await m('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:p3.id,kind:'not-inspected',note:''}]})).s,400)
   const partial=good(await m('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[hItems()[0]]})).version
   assert.equal((await m('/api/handover/'+partial.id+'/submit',{expectedContentRevision:1})).s,409)
   h=good(await m('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:hItems()})).version
   assert.equal((await m('/api/handover/'+partial.id+'/submit',{expectedContentRevision:1})).s,409)
   assert.equal(good(await m('/api/handover/'+h.id+'/submit',{expectedContentRevision:1})).version.state,'submitted')
   assert.equal((await m('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1})).s,403)
   assert.equal((await a.post('/api/handover/'+h.id+'/confirm',other,yard,'owner',{expectedContentRevision:1})).s,403)
   assert.equal((await o('/api/handover/'+h.id+'/return',{expectedContentRevision:1,reason:''})).s,400)
   assert.equal(good(await o('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1})).version.state,'confirmed')
   const row=good(await list('/api/handover'),200).versions[0]
   assert.equal(row.items.find(i=>i.pointId===p2.id).kind,'existing-damage')
   assert.equal(row.items.find(i=>i.pointId===p3.id).kind,'not-inspected')
   assert.equal(good(await list('/api/onboarding'),200).onboarding.authorizationEffective,false)
   assert.equal((await m('/api/onboarding/activate')).s,409)
   assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM requests WHERE yard_id=?').get(yard).n,0)
  })
  await t.test('05 mandate is independently approved, return and stale decisions rejected',async()=>{
   const items=mandateItems()
   assert.equal((await m('/api/mandates',{effectiveFrom:today,effectiveTo:'2099-01-01',items:[{...items[2],feeLimitMinor:1}]})).s,400)
   const first=good(await m('/api/mandates',{effectiveFrom:today,effectiveTo:'2099-01-01',items})).version
   good(await m('/api/mandates/'+first.id+'/submit'))
   assert.equal(good(await o('/api/mandates/'+first.id+'/return',{reason:'修订范围'})).version.state,'returned')
   md=good(await m('/api/mandates',{effectiveFrom:today,effectiveTo:'2099-01-01',items})).version
   assert.equal(md.revision,2)
   good(await m('/api/mandates/'+md.id+'/submit'))
   assert.equal((await o('/api/mandates/'+first.id+'/confirm')).s,409)
   const decisions=await Promise.all([o('/api/mandates/'+md.id+'/confirm'),o('/api/mandates/'+md.id+'/confirm')])
   assert.deepEqual(decisions.map(x=>x.s).sort(),[201,409])
   assert.equal(a.app.db.prepare("SELECT state FROM handover_versions WHERE id=?").get(h.id).state,'confirmed')
   assert.equal(good(await list('/api/onboarding'),200).onboarding.status,'ready')
   assert.equal(serviceAuthorization(a.app.db,yard).effective,false)
  })
  await t.test('06 explicit activation generates internal opaque codes, no fee authorization',async()=>{
   const act=good(await m('/api/onboarding/activate'))
   assert.equal(act.onboarding.status,'active')
   assert.equal(act.wechatCodeConfigured,false)
   assert.equal((await m('/api/onboarding/activate')).s,409)
   assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM scan_codes WHERE yard_id=?').get(yard).n,4)
   assert.equal(serviceAuthorization(a.app.db,yard).effective,true)
   assert.equal(serviceScope(a.app.db,yard,p1.id,'garden').allowed,true)
   assert.equal(serviceScope(a.app.db,yard,p2.id,'drainage').allowed,false)
   assert.equal(serviceScope(a.app.db,yard,p3.id,'lock').requiresSeparateApproval,true)
   assert.equal(serviceScope(a.app.db,yard,p1.id,'unlisted').allowed,false)
   assert.equal((await m('/api/points',{zoneId:zone.id,name:'未确认增项',type:'garden',shortNo:'NEW'})).s,409)
  })
  const pointCode=()=>a.app.db.prepare('SELECT code FROM scan_codes WHERE yard_id=? AND point_id=? AND active=1').get(yard,p1.id).code
  await t.test('07 three roles and anonymous private projection',async()=>{
   const c=pointCode()
   assert.equal((await a.req('/api/scan/'+c,visitor)).s,404)
   assert.equal((await a.req('/api/scan/'+c,other,'yard-b','owner')).s,404)
   assert.equal(good(await a.req('/api/scan/'+c,owner,yard,'owner'),200).point.name,'仅内部花架')
   assert.equal(good(await a.req('/api/scan/'+c,manager,yard,'manager'),200).visibility,'private')
  })
  let pub
  await t.test('08 owner drafts and previews independently; privacy confirmation and full-yard switch required',async()=>{
   assert.equal((await m('/api/public-intros',{pointId:p1.id,title:'不当',summary:'描述',attachmentId:'private-photo'})).s,400)
   pub=good(await m('/api/public-intros',{pointId:p1.id,title:'公开花架',summary:'沿步道欣赏'})).version
   assert.equal(good(await m('/api/public-intros/'+pub.id+'/preview')).version.state,'previewed')
   assert.equal((await m('/api/public-intros/'+pub.id+'/publish',{privacyConfirmed:true})).s,403)
   assert.equal((await o('/api/public-intros/'+pub.id+'/publish',{privacyConfirmed:true})).s,409)
   assert.equal((await m('/api/public-settings',{enabled:true})).s,403)
   good(await o('/api/public-settings',{enabled:true}))
   assert.equal((await o('/api/public-intros/'+pub.id+'/publish',{privacyConfirmed:true})).s,409)
   good(await o('/api/public-intros/'+pub.id+'/preview'))
   assert.equal((await o('/api/public-intros/'+pub.id+'/publish')).s,400)
   assert.equal(good(await o('/api/public-intros/'+pub.id+'/publish',{privacyConfirmed:true})).version.state,'published')
   assert.deepEqual(good(await a.req('/api/scan/'+pointCode()),200),{visibility:'public',title:'公开花架',summary:'沿步道欣赏'})
   assert.deepEqual(good(await a.req('/api/scan/'+pointCode(),other,'yard-b','owner'),200),{visibility:'public',title:'公开花架',summary:'沿步道欣赏'})
  })
  await t.test('09 new draft is not published, old code projection resilient, sensitive point cannot publish',async()=>{
   const draft=good(await o('/api/public-intros',{pointId:p1.id,title:'新草稿',summary:'尚未公开'})).version
   assert.equal(good(await a.req('/api/scan/'+pointCode()),200).title,'公开花架')
   const lock=good(await o('/api/public-intros',{pointId:p3.id,title:'锁具',summary:'文字示例'})).version
   good(await o('/api/public-intros/'+lock.id+'/preview'))
   assert.equal((await o('/api/public-intros/'+lock.id+'/publish',{privacyConfirmed:true})).s,403)
   good(await o('/api/public-intros/'+draft.id+'/preview'))
   good(await o('/api/public-intros/'+draft.id+'/publish',{privacyConfirmed:true}))
   assert.equal(good(await a.req('/api/scan/'+pointCode()),200).title,'新草稿')
   assert.equal(a.app.db.prepare('SELECT state FROM public_intro_versions WHERE id=?').get(pub.id).state,'withdrawn')
   pub=draft
  })
  await t.test('10 close full yard revokes and reopen does not resurrect; direct withdrawal no stale page',async()=>{
   good(await o('/api/public-settings',{enabled:false}))
   assert.equal((await a.req('/api/scan/'+pointCode())).s,404)
   good(await o('/api/public-settings',{enabled:true}))
   assert.equal((await a.req('/api/scan/'+pointCode())).s,404)
   assert.equal((await o('/api/public-intros/'+pub.id+'/publish',{privacyConfirmed:true})).s,409)
   const n=good(await o('/api/public-intros',{pointId:p1.id,title:'重新开放',summary:'公开文字'})).version
   good(await o('/api/public-intros/'+n.id+'/preview'))
   good(await o('/api/public-intros/'+n.id+'/publish',{privacyConfirmed:true}))
   assert.equal(good(await a.req('/api/scan/'+pointCode()),200).title,'重新开放')
   good(await o('/api/public-intros/'+n.id+'/withdraw'))
   assert.equal((await a.req('/api/scan/'+pointCode())).s,404)
  })
  await t.test('11 disabled code remains invalid, even to members; new active code sees explicit publication',async()=>{
   const n=good(await o('/api/public-intros',{pointId:p1.id,title:'公开景物',summary:'公开文字'})).version
   good(await o('/api/public-intros/'+n.id+'/preview'));good(await o('/api/public-intros/'+n.id+'/publish',{privacyConfirmed:true}))
   const old=pointCode()
   a.app.db.prepare('UPDATE scan_codes SET active=0 WHERE code=?').run(old)
   assert.equal((await a.req('/api/scan/'+old)).s,404)
   assert.equal((await a.req('/api/scan/'+old,owner,yard,'owner')).s,404)
   const fresh='abcdefghijABCDEFGHIJ'
   a.app.db.prepare('INSERT INTO scan_codes(code,yard_id,point_id,active) VALUES(?,?,?,1)').run(fresh,yard,p1.id)
   assert.equal(good(await a.req('/api/scan/'+fresh),200).title,'公开景物')
  })
  await t.test('12 designated owner only, self approval blocked after manual role grant',async()=>{
   // Separate demo yard with actor holding both roles; onboarding explicitly assigns other owner.
   const newYard=good(await a.post('/api/onboarding',dual,null,'manager',{name:'兼任验证',ownerId:'demo-owner'})).yard.id
   a.app.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'owner')").run(newYard)
   const dz=good(await a.post('/api/zones',dual,newYard,'manager',{name:'分区'})).zone
   const dp=good(await a.post('/api/points',dual,newYard,'manager',{zoneId:dz.id,name:'点位',type:'garden',shortNo:'P1'})).point
   const dh=good(await a.post('/api/handover',dual,newYard,'manager',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:dp.id,kind:'normal',note:''}]})).version
   good(await a.post('/api/handover/'+dh.id+'/submit',dual,newYard,'manager',{expectedContentRevision:1}))
   assert.equal((await a.post('/api/handover/'+dh.id+'/confirm',dual,newYard,'owner',{expectedContentRevision:1})).s,403)
   assert.equal(good(await a.post('/api/handover/'+dh.id+'/confirm',owner,newYard,'owner',{expectedContentRevision:1})).version.state,'confirmed')
  })
  await t.test('13 expiry/revocation does not leave effective authorization; no fake work',async()=>{
   a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-owner' AND role='owner'").run(yard)
   assert.equal(serviceAuthorization(a.app.db,yard).effective,false)
   assert.equal((await o('/api/public-settings',{enabled:false})).s,403)
   assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM v02_events WHERE yard_id=?').get(yard).n>0,true)
   assert.equal(a.app.db.prepare('PRAGMA foreign_key_check').all().length,0)
   assert.equal(a.app.db.prepare('SELECT count(*) AS n FROM requests WHERE yard_id=?').get(yard).n,0)
  })
 }finally{await a.close()}
})
test('15 non-demo arbitrary invitation disabled; failed migration does not publish old data',async()=>{
 const a=await launch({demo:false})
 try{
  assert.equal((await a.req('/api/demo/session',null,null,null,{identityId:'demo-manager'})).s,404)
  assert.equal((await a.req('/api/onboarding',null,null,'manager',{clientRequestId:'x',name:'x',ownerId:'demo-owner'})).s,401)
  const db=a.app.db
  assert.equal(db.prepare('SELECT count(*) AS n FROM public_intro_versions').get().n,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM onboarding_yards').get().n,0)
 }finally{await a.close()}
})
test('16 persistent DB reopen preserves historical snapshots and migration idempotency',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ykv2-onboard-')),dbPath=join(dir,'fixture.sqlite')
 try{
  const a=await launch({demo:true,dbPath})
  let id
  try{const m=await a.login('demo-manager');id=good(await a.post('/api/onboarding',m,null,'manager',{name:'持久合成院',ownerId:'demo-owner'})).yard.id}finally{await a.close()}
  const b=await launch({demo:true,dbPath})
  try{assert.equal(b.app.db.prepare('SELECT yard_id FROM onboarding_yards WHERE yard_id=?').get(id).yard_id,id);assert.equal(b.app.db.prepare('SELECT count(*) AS n FROM public_intro_versions').get().n,2);assert.equal(b.app.db.prepare('PRAGMA foreign_key_check').all().length,0)}finally{await b.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
})

test('17 eligible demo owners constrain identities, current yard, explicit manager role; returned yardId and no implicit binding',async()=>{
 const a=await launch()
 try {
   const manager=await a.login('demo-manager'),dual=await a.login('demo-dual'),owner=await a.login('demo-owner'),visitor=await a.login('demo-visitor')
   const global=good(await a.req('/api/onboarding/demo-owners',manager,null,'manager'),200)
   assert.ok(global.owners.some(x=>x.id==='demo-owner-other'))
   assert.equal(global.owners.some(x=>x.id==='demo-visitor'||x.id==='demo-manager'),false)
   assert.equal(good(await a.req('/api/onboarding/demo-owners',dual,null,'manager'),200).owners.some(x=>x.id==='demo-dual'),false)
   assert.equal((await a.req('/api/onboarding/demo-owners',owner,null,'owner')).s,403)
   assert.equal((await a.req('/api/onboarding/demo-owners',visitor,null,'manager')).s,403)
   const local=good(await a.req('/api/onboarding/eligible-owners',dual,'yard-a','manager'),200)
   assert.equal(local.yardId,'yard-a');assert.deepEqual(local.owners.map(x=>x.id),['demo-owner','demo-owner-third'])
   assert.equal((await a.req('/api/onboarding/eligible-owners',dual,'yard-b','manager')).s,403)
   a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id='yard-a' AND identity_id='demo-owner-third' AND role='owner'").run()
   assert.deepEqual(good(await a.req('/api/onboarding/eligible-owners',dual,'yard-a','manager'),200).owners.map(x=>x.id),['demo-owner'])
   const current=good(await a.req('/api/onboarding',manager,'yard-a','manager'),200)
   assert.equal(current.yardId,'yard-a');assert.equal(current.onboarding.managerId,null)
   const created=good(await a.post('/api/onboarding',manager,null,'manager',{name:'独立合成院',ownerId:'demo-owner'}))
   assert.equal(created.yardId,created.yard.id);assert.equal(created.onboarding.yardId,created.yardId)
   const z=good(await a.post('/api/zones',manager,created.yardId,'manager',{name:'测试分区'}))
   const p=good(await a.post('/api/points',manager,created.yardId,'manager',{zoneId:z.zone.id,name:'点位X',type:'garden',shortNo:'PX'}))
   assert.equal(z.yardId,created.yardId);assert.equal(z.zone.yardId,created.yardId);assert.equal(p.point.yardId,created.yardId)
   const points=good(await a.req('/api/points',manager,created.yardId,'manager'),200)
   assert.equal(points.yardId,created.yardId);assert.equal(points.points[0].zoneId,z.zone.id);assert.equal(points.points[0].shortNo,'PX')
 }finally{await a.close()}
})
test('18 imported legacy demo introduction cannot become published under a new code without owner choice',async()=>{
 const a=await launch()
 try {
   const old=a.app.db.prepare("SELECT code FROM scan_codes WHERE point_id='point-a1' AND active=1").get().code
   assert.equal((await a.req('/api/scan/'+old)).s,200)
   a.app.db.prepare('UPDATE scan_codes SET active=0 WHERE code=?').run(old)
   const fresh='ABCDEFGHIJKLMNOP1234'
   a.app.db.prepare("INSERT INTO scan_codes(code,yard_id,point_id,active) VALUES(?,'yard-a','point-a1',1)").run(fresh)
   assert.equal((await a.req('/api/scan/'+old)).s,404)
   assert.equal((await a.req('/api/scan/'+fresh)).s,404)
 }finally{await a.close()}
})
