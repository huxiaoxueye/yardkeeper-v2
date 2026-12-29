import test from 'node:test'
import assert from 'node:assert/strict'
import {createApp} from '../server.mjs'
import {validateScanContext,inspectionConfig,PLANNING_SCHEMA_CHECKSUM} from '../planning.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const datePlus=n=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const ok=(r,status=201)=>{assert.equal(r.s,status,JSON.stringify(r.b));return r.b}
async function launch(dbPath=':memory:'){
 const a=createApp({demo:true,dbPath});await new Promise(r=>a.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+a.server.address().port
 let n=0
 const http=async(path,token=null,yard=null,role=null,body=undefined)=>{
  const h={}
  if(token)h.Authorization='Bearer '+token;if(yard)h['X-Yard-Id']=yard;if(role)h['X-Role']=role;if(body!==undefined)h['Content-Type']='application/json'
  const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:h,body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.headers.get('cache-control'),'no-store');return {s:r.status,b:await r.json()}
 }
 const login=async(id)=>ok(await http('/api/demo/session',null,null,null,{identityId:id})).token
 const post=(p,t,y,r,b={})=>http(p,t,y,r,{clientRequestId:'test-'+(++n),...b})
 return {a,db:a.db,http,post,login,close:()=>a.close()}
}
async function setup(a){
 const manager=await a.login('demo-manager'),owner=await a.login('demo-owner'),other=await a.login('demo-owner-other'),dual=await a.login('demo-dual')
 const mk=await a.post('/api/onboarding',manager,null,'manager',{name:'合成规划院',ownerId:'demo-owner'});const yard=ok(mk).yard.id
 const m=(p,b={})=>a.post(p,manager,yard,'manager',b),o=(p,b={})=>a.post(p,owner,yard,'owner',b),get=(p)=>a.http(p,manager,yard,'manager')
 const z=ok(await m('/api/zones',{name:'园区'})).zone.id
 const p=ok(await m('/api/points',{zoneId:z,name:'合成设施',type:'garden',shortNo:'P01'})).point.id
 const q=ok(await m('/api/points',{zoneId:z,name:'合成沟渠',type:'drainage',shortNo:'P02'})).point.id
 const mandateItems=[
  {pointId:p,serviceCode:'weekly',scopeDescription:'每周观测',pricingKind:'included',frequency:'每周',feeLimitMinor:0,acceptanceMode:'manager'},
  {pointId:p,serviceCode:'ambiguous',scopeDescription:'不明确节律',pricingKind:'included',frequency:'每月两三次',feeLimitMinor:0,acceptanceMode:'manager'},
  {pointId:q,serviceCode:'once',scopeDescription:'一次观察',pricingKind:'included',frequency:'仅一次',feeLimitMinor:0,acceptanceMode:'manager'},
  {pointId:q,serviceCode:'quoted',scopeDescription:'另报清理',pricingKind:'quoted',frequency:'每周',feeLimitMinor:1000,acceptanceMode:'owner'}]
 const h=ok(await m('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:p,kind:'normal',note:''},{pointId:q,kind:'existing-damage',note:'遗留损坏'}]})).version
 ok(await m('/api/handover/'+h.id+'/submit',{expectedContentRevision:1}));ok(await o('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1}))
 const v=ok(await m('/api/mandates',{effectiveFrom:day,effectiveTo:datePlus(100),items:mandateItems})).version
 ok(await m('/api/mandates/'+v.id+'/submit',{archiveUnrecognized:true}));ok(await o('/api/mandates/'+v.id+'/confirm',{archiveUnrecognized:true}))
 return {manager,owner,other,dual,yard,m,o,get,p,q,v}
}
test('01 migration and no plan without activated authorized mandate',async()=>{
 const a=await launch()
 try{
  assert.deepEqual(a.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(x=>x.version),[1,2,3,4,5,6,7,8,9,10,11])
  assert.equal(a.db.prepare('SELECT checksum FROM schema_migrations WHERE version=4').get().checksum,PLANNING_SCHEMA_CHECKSUM)
  const x=await setup(a)
  const r=ok(await x.get('/api/configs'),200);assert.equal(r.authorizationEffective,false);assert.equal(r.eligibleServices.length,0)
  assert.equal((await x.m('/api/configs',{pointId:x.p,serviceCode:'weekly',assigneeId:'demo-manager',enabled:true,photoRule:'none',problemOptions:[]})).s,409)
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM task_occurrences').get().n,0)
 }finally{await a.close()}
})
test('02–15 API flow: valid scope, labels, occurrence uniqueness, pause/resume and history',async(t)=>{
 const a=await launch()
 try{
  const x=await setup(a),{m,o,get,p,q,yard}=x
  ok(await m('/api/onboarding/activate'))
  a.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(yard)
  let cfg,one
  const config=(pointId,serviceCode,extra={})=>({pointId,serviceCode,assigneeId:'demo-manager',backupId:'demo-dual',enabled:true,photoRule:'required-on-abnormal',problemOptions:['堵塞','其他'],...extra})
  await t.test('02 explicit role, mandate frequency and templates',async()=>{
   const avail=ok(await get('/api/configs'),200)
   assert.equal(avail.authorizationEffective,true)
   assert.deepEqual(avail.eligibleServices.filter(x=>x.planningEligible).map(x=>x.serviceCode).sort(),['once','weekly'])
   const templates=ok(await get('/api/config-templates'),200).templates
   assert.ok(templates.every(x=>Object.keys(x).sort().join(',')==='id,label,photoRule,problemOptions,readingRule'))
   assert.equal((await o('/api/configs',config(p,'weekly'))).s,403)
   assert.equal((await m('/api/configs',config(q,'quoted'))).s,409)
   assert.equal((await m('/api/configs',config(p,'ambiguous'))).s,409)
   assert.equal((await m('/api/configs',config(p,'weekly',{frequency:'daily'}))).s,409)
   assert.equal((await m('/api/configs',config(p,'weekly',{assigneeId:'demo-owner-other'}))).s,409)
   assert.equal((await m('/api/configs',config(p,'weekly',{backupId:'demo-manager'}))).s,409)
   cfg=ok(await m('/api/configs',{pointId:p,serviceCode:'weekly',assigneeId:'demo-manager',backupId:'demo-dual',enabled:true,templateId:'visual'})).config
   assert.equal(cfg.frequency,'weekly');assert.equal(cfg.revision,1);assert.equal(inspectionConfig(a.db,yard,p,'weekly').id,cfg.id)
   one=ok(await m('/api/configs',config(q,'once'))).config
  })
  let newCode
  await t.test('03 verify/disable/reissue and stale code write guard, no fake physical verification',async()=>{
   assert.equal(a.db.prepare('SELECT count(*) AS n FROM label_records').get().n,0)
   const labels=ok(await get('/api/labels'),200)
   assert.equal(labels.labels.length,3);assert.equal(labels.wechatCodeConfigured,false);assert.equal(labels.printConfigured,false)
   assert.equal(a.db.prepare('SELECT count(*) AS n FROM label_records').get().n,0)
   const label=labels.labels.find(r=>r.pointId===p)
   assert.equal(label.state,'pending-check')
   assert.equal(validateScanContext(a.db,yard,p,label.code),true);assert.equal(validateScanContext(a.db,yard,q,label.code),false)
   assert.equal((await m('/api/labels/'+label.id+'/verify',{scannedCode:'incorrect'})).s,409)
   const v=ok(await m('/api/labels/'+label.id+'/verify',{scannedCode:label.code})).label
   assert.equal(v.state,'demo-verified');assert.equal(v.physicalVerification,false)
   assert.equal((await a.post('/api/labels/'+v.id+'/mismatch',x.manager,'yard-b','manager',{reason:'错院'})).s,404)
   const mismatch=ok(await m('/api/labels/'+v.id+'/mismatch',{reason:'模拟位置不符'})).label
   assert.equal(mismatch.active,false);assert.equal(mismatch.state,'mismatch');assert.equal(validateScanContext(a.db,yard,p,label.code),false)
   assert.equal((await a.http('/api/scan/'+label.code,x.owner,yard,'owner')).s,404)
   const fresh=ok(await m('/api/labels/'+v.id+'/reissue',{reason:'模拟换码'}))
   assert.equal(fresh.previousLabel.active,false);assert.equal(fresh.previousLabel.state,'reissued');assert.notEqual(fresh.label.code,label.code)
   newCode=fresh.label.code;assert.equal(validateScanContext(a.db,yard,p,newCode),true);assert.equal(validateScanContext(a.db,'yard-b',p,newCode),false)
   assert.equal((await m('/api/labels/'+v.id+'/reissue',{reason:'不可再换旧码'})).s,409)
   assert.equal(ok(await a.http('/api/scan/'+newCode,x.owner,yard,'owner'),200).point.id,p)
  })
  let preview,plan,tasks
  const dates=[datePlus(10),datePlus(17),datePlus(24)]
  await t.test('04 manual plan preview validation and no premature task',async()=>{
   assert.equal((await m('/api/plans/preview',{configId:cfg.id,dates:[datePlus(-1)],time:'12:00'})).s,409)
   assert.equal((await m('/api/plans/preview',{configId:cfg.id,dates:[datePlus(101)],time:'12:00'})).s,409)
   const dupe=ok(await m('/api/plans/preview',{configId:cfg.id,dates:[dates[0],dates[0]],time:'12:00'})).preview
   assert.equal(dupe.counts.conflicts,1)
   assert.equal((await m('/api/plans/'+dupe.id+'/publish')).s,409)
   preview=ok(await m('/api/plans/preview',{configId:cfg.id,dates,time:'12:00'})).preview
   assert.deepEqual(preview.counts,{new:3,existing:0,conflicts:0})
   assert.equal(a.db.prepare('SELECT count(*) AS n FROM task_occurrences').get().n,0)
  })
  await t.test('05 publish race, replay and alternate preview no duplicate occurrence',async()=>{
   assert.equal((await o('/api/plans/'+preview.id+'/publish')).s,403)
   assert.equal((await a.post('/api/plans/'+preview.id+'/publish',x.dual,yard,'manager')).s,403)
   const payload={clientRequestId:'publish-once'}
   const results=await Promise.all([a.http('/api/plans/'+preview.id+'/publish',x.manager,yard,'manager',payload),a.http('/api/plans/'+preview.id+'/publish',x.manager,yard,'manager',payload)])
   assert.deepEqual(results.map(r=>r.s).sort(),[200,201])
   plan=results.find(r=>r.s===201).b.plan;tasks=results.find(r=>r.s===201).b.occurrences
   assert.equal(tasks.length,3);assert.ok(tasks.every(t=>t.state==='scheduled'))
   assert.equal(a.db.prepare('SELECT count(*) AS n FROM task_occurrences').get().n,3)
   const p2=ok(await m('/api/plans/preview',{configId:cfg.id,dates,time:'12:00'})).preview
   assert.equal(p2.counts.existing,3)
   const result=ok(await m('/api/plans/'+p2.id+'/publish'))
   assert.equal(result.counts.new,0);assert.equal(a.db.prepare('SELECT count(*) AS n FROM task_occurrences').get().n,3)
   assert.equal(ok(await get('/api/plans'),200).plans.length,1)
  })
  await t.test('06 duplicate frequency cycle at different time and explicit single-occurrence contract',async()=>{
   const p3=ok(await m('/api/plans/preview',{configId:cfg.id,dates:[dates[0]],time:'14:00'})).preview
   assert.equal(p3.counts.conflicts,1);assert.equal((await m('/api/plans/'+p3.id+'/publish')).s,409)
   const bad=ok(await m('/api/plans/preview',{configId:one.id,dates:[datePlus(11),datePlus(18)],time:'12:00'})).preview
   assert.equal(bad.counts.conflicts,1);assert.equal((await m('/api/plans/'+bad.id+'/publish')).s,409)
   const onePreview=ok(await m('/api/plans/preview',{configId:one.id,dates:[datePlus(11)],time:'12:00'})).preview
   ok(await m('/api/plans/'+onePreview.id+'/publish'))
   const later=ok(await m('/api/plans/preview',{configId:one.id,dates:[datePlus(40)],time:'12:00'})).preview
   assert.equal(later.counts.conflicts,1)
  })
  await t.test('07 stale adjustment token, version control, origin retained and other tasks intact',async()=>{
   const before=ok(await get('/api/plans/'+plan.id+'/pause-preview'),200)
   assert.equal(before.counts.affected,3)
   const first=tasks[0]
   assert.equal((await m('/api/tasks/'+first.id+'/reschedule',{date:tasks[1].date,time:'12:00',expectedVersion:first.version,reason:'冲突'})).s,409)
   const moved=ok(await m('/api/tasks/'+first.id+'/reschedule',{date:first.date,time:'13:00',expectedVersion:first.version,reason:'单次改期'})).occurrence
   assert.equal(moved.originSlot,first.originSlot);assert.equal(moved.slot,first.date+'T13:00');assert.equal(moved.version,2)
   assert.equal((await m('/api/tasks/'+first.id+'/reschedule',{date:first.date,time:'14:00',expectedVersion:1,reason:'旧版本'})).s,409)
   assert.equal((await m('/api/plans/'+plan.id+'/pause',{reason:'停',previewToken:before.previewToken})).s,409)
   const snapshot=ok(await get('/api/tasks'),200).occurrences
   assert.deepEqual(snapshot.find(r=>r.id===tasks[1].id),tasks[1])
   assert.equal((await m('/api/configs',config(p,'weekly',{enabled:false}))).s,409)
  })
  await t.test('08 pause only future scheduled, preserve started/overdue; resume no duplicate',async()=>{
   a.db.prepare("UPDATE task_occurrences SET state='in-progress' WHERE id=?").run(tasks[1].id)
   // Simulated overdue task, retaining original slot and period record.
   a.db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(datePlus(-1)+'T11:00',tasks[2].id)
   const pause=ok(await get('/api/plans/'+plan.id+'/pause-preview'),200)
   assert.equal(pause.counts.affected,1);assert.equal(pause.counts.retained,2)
   assert.equal((await m('/api/plans/'+plan.id+'/pause',{reason:'无预览'})).s,409)
   const result=ok(await m('/api/plans/'+plan.id+'/pause',{reason:'模拟暂停',previewToken:pause.previewToken}))
   assert.equal(result.occurrences.find(r=>r.id===tasks[0].id).state,'paused')
   assert.equal(result.occurrences.find(r=>r.id===tasks[1].id).state,'in-progress')
   assert.equal(result.occurrences.find(r=>r.id===tasks[2].id).state,'scheduled')
   const resume=ok(await get('/api/plans/'+plan.id+'/resume-preview'),200)
   assert.equal(resume.counts.affected,1)
   const r=ok(await m('/api/plans/'+plan.id+'/resume',{reason:'模拟恢复',previewToken:resume.previewToken}))
   assert.equal(r.occurrences.find(t=>t.id===tasks[0].id).state,'scheduled')
   assert.equal(a.db.prepare('SELECT count(*) AS n FROM task_occurrences').get().n,4)
  })
  await t.test('09 role and cross-yard visibility',async()=>{
   assert.equal((await a.http('/api/plans',x.other,yard,'owner')).s,403)
   assert.equal((await a.http('/api/plans/'+plan.id+'/pause-preview',x.manager,'yard-b','manager')).s,404)
   assert.equal((await a.post('/api/tasks/'+tasks[0].id+'/reschedule',x.manager,'yard-b','manager',{date:datePlus(80),time:'12:00',expectedVersion:3,reason:'错院'})).s,404)
   const owner=ok(await a.http('/api/plans',x.owner,yard,'owner'),200)
   assert.equal(owner.occurrences.length,4);assert.equal((await a.http('/api/labels',x.owner,yard,'owner')).s,403)
  })
  await t.test('10 revoked backup and expired mandate block publish and restore',async()=>{
   const pend=ok(await m('/api/plans/preview',{configId:cfg.id,dates:[datePlus(45)],time:'12:00'})).preview
   a.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-dual' AND role='manager'").run(yard)
   assert.equal((await m('/api/plans/'+pend.id+'/publish')).s,409)
   a.db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id='demo-dual' AND role='manager'").run(yard)
   a.db.prepare("UPDATE mandate_versions SET effective_from=?,effective_to=? WHERE id=?").run(datePlus(-10),datePlus(-1),x.v.id)
   assert.equal((await m('/api/plans/'+pend.id+'/publish')).s,409)
   assert.equal((await m('/api/plans/preview',{configId:cfg.id,dates:[datePlus(45)],time:'12:00'})).s,409)
   assert.equal(a.db.prepare('SELECT count(*) AS n FROM task_occurrences').get().n,4)
   assert.equal(a.db.prepare('PRAGMA foreign_key_check').all().length,0)
   assert.equal(a.db.prepare("SELECT count(*) AS n FROM task_occurrences WHERE state='reviewed'").get().n,0)
  })
 }finally{await a.close()}
})
test('11 persistent schema4 and scan label history survive restart',async()=>{
 const d=mkdtempSync(join(tmpdir(),'planning-check-')),path=join(d,'test.sqlite')
 try{
  let yard,code
  const a=await launch(path)
  try{const x=await setup(a);yard=x.yard;ok(await x.m('/api/onboarding/activate'));const labels=ok(await x.get('/api/labels'),200);const l=labels.labels.find(x=>x.pointId===null);code=l.code;ok(await x.m('/api/labels/'+l.id+'/mismatch',{reason:'模拟旧总码'}))}finally{await a.close()}
  const b=await launch(path)
  try{assert.equal(validateScanContext(b.db,yard,null,code),false);assert.equal(b.db.prepare('SELECT state FROM label_records WHERE code=?').get(code).state,'mismatch');assert.equal(b.db.prepare('PRAGMA foreign_key_check').all().length,0)}finally{await b.close()}
 }finally{rmSync(d,{recursive:true,force:true})}
})
