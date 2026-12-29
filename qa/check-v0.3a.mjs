import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createApp} from '../backend/server.mjs'
import {validateScanContext,inspectionConfig} from '../backend/planning.mjs'
const app=createApp({demo:true,dbPath:':memory:'})
await new Promise((r,j)=>{app.server.once('error',j);app.server.listen(0,'127.0.0.1',r)})
const base='http://127.0.0.1:'+app.server.address().port
const db=app.db,rows=[];let passed=0,failed=0
async function run(id,detail,fn){try{await fn();passed++;rows.push({id,detail,state:'PASS'})}catch(e){failed++;rows.push({id,detail,state:'FAIL',error:String(e.message)})}}
async function req(path,{s,role,yard,method='GET',body}={}){
  const headers={}
  if(s?.token)headers.Authorization='Bearer '+s.token
  if(role)headers['X-Role']=role
  if(yard)headers['X-Yard-Id']=yard
  if(body!==undefined){headers['Content-Type']='application/json';body=JSON.stringify(body)}
  const r=await fetch(base+path,{method,headers,body,signal:AbortSignal.timeout(5000)})
  assert.equal(r.headers.get('cache-control'),'no-store')
  return {status:r.status,data:await r.json()}
}
function ok(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r));else assert.ok(r.status>=200&&r.status<300,JSON.stringify(r));return r.data}
function deny(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r));else assert.ok(r.status>=400&&r.status<500,JSON.stringify(r));return r.data}
const ctx=(s,yard,role)=>({s,yard,role})
const login=async id=>ok(await req('/api/demo/session',{method:'POST',body:{identityId:id}}))
const post=(path,c,body={})=>req(path,{...c,method:'POST',body:{clientRequestId:randomUUID(),...body}})
const get=(path,c)=>req(path,c)
const current=async c=>ok(await get('/api/onboarding',c)).onboarding
const transition=(kind,id,op,c,body={})=>post('/api/'+kind+'/'+id+'/'+op,c,kind==='handover'?{expectedContentRevision:1,...body}:body)
const years={effectiveFrom:'2020-01-01',effectiveTo:'2099-01-01'}
const scan=(code,c)=>get('/api/scan/'+code,c)
const manager=await login('demo-manager'),owner=await login('demo-owner'),other=await login('demo-owner-other'),dual=await login('demo-dual')
const day=(days)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10)
const d1=day(14),d2=day(21),d3=day(28),d4=day(35)
const future={effectiveFrom:day(-14),effectiveTo:day(200)}
const createYard=async(name,s)=>{const r=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name,ownerId:s.identity.id}));return {id:r.yard.id,manager:ctx(manager,r.yard.id,'manager'),owner:ctx(s,r.yard.id,'owner')}}
async function point(y,name,type,shortNo){
 const z=ok(await post('/api/zones',y.manager,{name:'区 '+shortNo})).zone
 return ok(await post('/api/points',y.manager,{zoneId:z.id,name,type,shortNo})).point
}
async function activate(y,points){
 const h=ok(await post('/api/handover',y.manager,{custodyDeclaration:'none',custodyReason:'',custody:[],items:points.map(p=>({pointId:p.id,kind:'normal',note:''}))})).version
 ok(await transition('handover',h.id,'submit',y.manager));ok(await transition('handover',h.id,'confirm',y.owner))
 const items=points.flatMap((p,i)=>[
   {pointId:p.id,serviceCode:'weekly-inspection',scopeDescription:'QA 套餐内巡查',pricingKind:'included',frequency:'每周一次',feeLimitMinor:0,acceptanceMode:'manager'},
   {pointId:p.id,serviceCode:'extra-repair',scopeDescription:'QA 费用另报',pricingKind:'quoted',frequency:'每周一次',feeLimitMinor:0,acceptanceMode:'owner'},
   {pointId:p.id,serviceCode:'excluded-work',scopeDescription:'QA 不纳入',pricingKind:'excluded',frequency:'',feeLimitMinor:0,acceptanceMode:'manager'}
 ])
 const m=ok(await post('/api/mandates',y.manager,{...future,items})).version
 ok(await transition('mandates',m.id,'submit',y.manager));ok(await transition('mandates',m.id,'confirm',y.owner))
 ok(await post('/api/onboarding/activate',y.manager));return {h,m}
}
const cfgBody=p=>({pointId:p.id,serviceCode:'weekly-inspection',frequency:'weekly',photoRule:'required-on-abnormal',problemOptions:['QA 损坏','QA 缺水'],readingRule:null,assigneeId:manager.identity.id,backupId:null,enabled:true})
const config=(c,p,fields={})=>post('/api/configs',c,{...cfgBody(p),...fields})
const preview=(c,id,dates=[d1,d2,d3],time='10:30',fields={})=>post('/api/plans/preview',c,{configId:id,dates,time,...fields})
const taskCount=yard=>db.prepare('SELECT count(*) AS n FROM task_occurrences WHERE yard_id=?').get(yard).n
const list=async y=>ok(await get('/api/tasks',y.manager)).occurrences
const pausePreview=async(y,p,op)=>ok(await get('/api/plans/'+p.id+'/'+op+'-preview',y.manager))
async function op(y,p,action,fields={}){return post('/api/plans/'+p.id+'/'+action,y.manager,fields)}
let a,b,pa,pb,qi,oldLabel,renewed,cA,cB,plan,secondPlan,tasks,saved,previewToken,scanRequest,scanRequestReceipt
try{
 await run('S4-A01','两个合成院先草稿未确认；禁止提前配置与排期',async()=>{
  a=await createYard('QA 计划院甲',owner);b=await createYard('QA 计划院乙',other)
  pa=await point(a,'QA 甲院观察点','garden','P-01');pb=await point(b,'QA 乙院观察点','drainage','P-01')
  deny(await config(a.manager,pa),409);assert.equal(ok(await get('/api/configs',a.manager)).authorizationEffective,false)
  assert.equal(taskCount(a.id),0);assert.equal(taskCount(b.id),0)
  await activate(a,[pa]);await activate(b,[pb])
  // A second synthetic manager is deliberately granted only yard A.
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,a.id,'manager')
 })
 await run('S4-A02','仅本院有效套餐内服务可配置，不改变合同频次、拒另报价/排除/外院点位',async()=>{
  const r=ok(await get('/api/configs',a.manager));assert.equal(r.authorizationEffective,true)
  assert.ok(r.eligibleServices.some(x=>x.serviceCode==='weekly-inspection'&&x.planningEligible))
  assert.ok(r.eligibleServices.filter(x=>['extra-repair','excluded-work'].includes(x.serviceCode)).every(x=>!x.planningEligible))
  deny(await config(a.manager,pa,{serviceCode:'extra-repair'}),409);deny(await config(a.manager,pa,{serviceCode:'excluded-work'}),409)
  deny(await config(a.manager,pa,{frequency:'daily'}),409);deny(await config(a.manager,pb),409);deny(await config(a.owner,pa))
  assert.equal(ok(await get('/api/configs',a.manager)).configs.length,0)
 })
 await run('S4-A03','当前院人员与备份独立；无权替补、重复负责人和撤权不可配置',async()=>{
  deny(await config(a.manager,pa,{backupId:manager.identity.id}),409)
  deny(await config(b.manager,pb,{backupId:dual.identity.id}),409)
  deny(await config(a.manager,pa,{assigneeId:owner.identity.id}),409)
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.id,dual.identity.id)
  try{deny(await config(a.manager,pa,{backupId:dual.identity.id}),409)}
  finally{db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.id,dual.identity.id)}
  const r=ok(await get('/api/config-templates',a.manager));assert.ok(r.templates.length);assert.ok(r.templates.every(x=>!x.assigneeId&&!x.backupId&&!x.feeLimitMinor&&!x.pointId))
 })
 await run('S4-A04','各院配置及版本独立，模板只提供规则、同号重放不新增',async()=>{
  const cmd={backupId:dual.identity.id,clientRequestId:'qa-config-a'}
  cA=ok(await config(a.manager,pa,cmd),201).config
  const replay=ok(await config(a.manager,pa,cmd),200);assert.equal(replay.replayed,true);assert.equal(replay.config.id,cA.id)
  deny(await config(a.manager,pa,{...cmd,photoRule:'always'}),409)
  cB=ok(await config(b.manager,pb,{templateId:'drainage',problemOptions:undefined,photoRule:undefined}),201).config
  assert.equal(cA.backupId,dual.identity.id);assert.equal(cB.backupId,null)
  assert.equal(inspectionConfig(db,a.id,pa.id,'weekly-inspection').id,cA.id);assert.equal(inspectionConfig(db,b.id,pb.id,'weekly-inspection').id,cB.id)
  assert.equal(ok(await get('/api/configs',a.manager)).configs.length,1);assert.equal(ok(await get('/api/configs',b.manager)).configs.length,1)
 })
 await run('S4-A05','标签列表只见本院码，均待核对且明确不是微信/实体扫码；读取无写入',async()=>{
  const before=db.prepare('SELECT count(*) AS n FROM label_records').get().n
  const listA=ok(await get('/api/labels',a.manager)),listB=ok(await get('/api/labels',b.manager))
  assert.equal(listA.wechatCodeConfigured,false);assert.equal(listA.physicalVerification,false);assert.equal(listA.printConfigured,false)
  assert.equal(listA.labels.length,2);assert.equal(listB.labels.length,2);assert.equal(db.prepare('SELECT count(*) AS n FROM label_records').get().n,before)
  assert.ok(listA.labels.every(x=>x.state==='pending-check'&&!x.physicalVerification&&!x.wechatCodeConfigured))
  oldLabel=listA.labels.find(x=>x.pointId===pa.id);qi=listB.labels.find(x=>x.pointId===pb.id)
  assert.equal(oldLabel.shortNo,'P-01');assert.notEqual(oldLabel.code,qi.code)
  deny(await get('/api/labels',a.owner))
 })
 await run('S4-A06','回扫演示只核码相等，错院扫码不误认；明确不具有实体证明',async()=>{
  deny(await post('/api/labels/'+oldLabel.id+'/verify',a.manager,{scannedCode:qi.code}),409)
  deny(await post('/api/labels/'+qi.id+'/verify',a.manager,{scannedCode:qi.code}),404)
  const v=ok(await post('/api/labels/'+oldLabel.id+'/verify',a.manager,{scannedCode:oldLabel.code})).label
  assert.equal(v.state,'demo-verified');assert.equal(v.physicalVerification,false);assert.equal(v.wechatCodeConfigured,false)
  assert.equal(v.verifiedBy,manager.identity.id);oldLabel=v
 })
 await run('S4-A06b','业主扫码请求与正确院点位绑定，错院/错对象/总码误用拒绝新写',async()=>{
  scanRequest={title:'QA 合成扫码请求',description:'QA 原入口',pointId:pa.id,scanCode:oldLabel.code,clientRequestId:'qa-bound-scan'}
  const receipt=ok(await post('/api/requests',a.owner,scanRequest),201);scanRequestReceipt=receipt.request
  assert.equal(scanRequestReceipt.pointId,pa.id);assert.equal(scanRequestReceipt.authorization,false)
  deny(await post('/api/requests',a.owner,{...scanRequest,clientRequestId:randomUUID(),scanCode:qi.code}),409)
  deny(await post('/api/requests',a.owner,{...scanRequest,clientRequestId:randomUUID(),pointId:null}),409)
  const total=ok(await get('/api/labels',a.manager)).labels.find(x=>x.pointId===null)
  deny(await post('/api/requests',a.owner,{...scanRequest,clientRequestId:randomUUID(),scanCode:total.code}),409)
  assert.equal(ok(await get('/api/requests',a.owner)).requests.length,1)
 })
 await run('S4-A07','位置不符明确停用旧码，业主/管家/匿名均不能访问或继续用于写入',async()=>{
  const mismatch=ok(await post('/api/labels/'+oldLabel.id+'/mismatch',a.manager,{reason:'QA 合成错贴原因'})).label
  assert.equal(mismatch.state,'mismatch');assert.equal(mismatch.active,false)
  for(const c of [undefined,a.manager,a.owner,b.manager])deny(await get('/api/scan/'+oldLabel.code,c),404)
  assert.equal(validateScanContext(db,a.id,pa.id,oldLabel.code),false)
  deny(await post('/api/labels/'+oldLabel.id+'/verify',a.manager,{scannedCode:oldLabel.code}),409)
  assert.equal(validateScanContext(db,b.id,pb.id,qi.code),true)
  const invalid=deny(await post('/api/requests',a.owner,{...scanRequest,clientRequestId:'qa-stale-scan-new'}),409)
  assert.equal(invalid.error.code,'SCAN_CONTEXT_INVALID')
  const prior=ok(await post('/api/requests',a.owner,scanRequest),200)
  assert.equal(prior.replayed,true);assert.equal(prior.request.id,scanRequestReceipt.id)
  assert.equal(ok(await get('/api/requests',a.owner)).requests.length,1)
  const {scanCode,...manual}=scanRequest
  const next=ok(await post('/api/requests',a.owner,{...manual,title:'QA 明确手工点位',clientRequestId:'qa-manual-request'}),201)
  assert.equal(next.request.pointId,pa.id);assert.equal(ok(await get('/api/requests',a.owner)).requests.length,2)
 })
 await run('S4-A08','补发新码保留旧记录和来源，重试不生成第二码，旧码不可再改发',async()=>{
  const cmd={reason:'QA 合成换贴',clientRequestId:'qa-reissue-p'}
  const r=ok(await post('/api/labels/'+oldLabel.id+'/reissue',a.manager,cmd),201)
  renewed=r.label;assert.equal(r.previousLabel.state,'reissued');assert.equal(r.previousLabel.active,false)
  assert.equal(renewed.previousId,r.previousLabel.id);assert.equal(renewed.pointId,pa.id);assert.notEqual(renewed.code,oldLabel.code)
  assert.equal(renewed.state,'pending-check');assert.equal(renewed.physicalVerification,false)
  const replay=ok(await post('/api/labels/'+oldLabel.id+'/reissue',a.manager,cmd),200);assert.equal(replay.label.id,renewed.id)
  deny(await post('/api/labels/'+oldLabel.id+'/reissue',a.manager,{reason:'QA 再换'}),409)
  deny(await get('/api/scan/'+oldLabel.code,a.manager),404)
  assert.equal(ok(await get('/api/scan/'+renewed.code,a.manager)).point.id,pa.id)
  assert.equal(validateScanContext(db,a.id,pa.id,renewed.code),true);assert.equal(validateScanContext(db,b.id,pb.id,renewed.code),false)
  assert.equal(db.prepare('SELECT count(*) AS n FROM scan_codes WHERE yard_id=? AND point_id=? AND active=1').get(a.id,pa.id).n,1)
 })
 await run('S4-A09','只允许手选未来且有效期内日期；同一周两个时段冲突，预览不生成任务',async()=>{
  deny(await preview(a.manager,cA.id,[day(-1)]),409);deny(await preview(a.manager,cA.id,[day(201)]),409)
  const duplicate=ok(await preview(a.manager,cA.id,[d1,d1],'08:00')).preview
  assert.equal(duplicate.counts.conflicts,1);assert.equal(taskCount(a.id),0)
  assert.equal(taskCount(b.id),0)
  deny(await preview(a.manager,cB.id,[d1]),404)
 })
 await run('S4-A10','显式三日期预览和发布，每个发生项只 scheduled，日期/对象/负责人/替补真实',async()=>{
  plan=ok(await preview(a.manager,cA.id,[d1,d2,d3],'10:30')).preview
  assert.equal(plan.counts.new,3);assert.equal(taskCount(a.id),0)
  const p=ok(await op(a,plan,'publish',{clientRequestId:'qa-publish-a'}),201);plan=p.plan;tasks=p.occurrences
  assert.equal(p.counts.new,3);assert.equal(tasks.length,3);assert.equal(taskCount(a.id),3)
  assert.ok(tasks.every(x=>x.state==='scheduled'&&x.pointId===pa.id&&x.assigneeId===manager.identity.id&&x.backupId===dual.identity.id))
  assert.deepEqual(tasks.map(x=>x.date),[d1,d2,d3])
  const y=ok(await get('/api/tasks',b.manager));assert.equal(y.occurrences.length,0)
 })
 await run('S4-A11','同发布提交号重试和再次预览只统计 existing，不重复任务',async()=>{
  const same=ok(await op(a,plan,'publish',{clientRequestId:'qa-publish-a'}),200);assert.equal(same.replayed,true)
  deny(await op(a,plan,'publish'),409)
  const duplicate=ok(await preview(a.manager,cA.id,[d1,d2,d3],'10:30')).preview
  assert.equal(duplicate.counts.new,0);assert.equal(duplicate.counts.existing,3)
  const r=ok(await op(a,duplicate,'publish'));assert.equal(r.counts.new,0);assert.equal(taskCount(a.id),3)
  assert.equal(db.prepare('SELECT count(DISTINCT origin_slot) AS n FROM task_occurrences WHERE yard_id=?').get(a.id).n,3)
 })
 await run('S4-A12','已配置另一院仍可独立发布相同日期时段，互不影响',async()=>{
  const pre=ok(await preview(b.manager,cB.id,[d1],'10:30')).preview
  secondPlan=ok(await op(b,pre,'publish')).plan
  assert.equal(taskCount(b.id),1);assert.equal(taskCount(a.id),3)
  deny(await op(b,plan,'publish'),404)
 })
 await run('S4-A13','配置已有未结任务不能覆盖，原配置及历史保持不变',async()=>{
  deny(await config(a.manager,pa,{backupId:dual.identity.id,photoRule:'always'}),409)
  assert.equal(ok(await get('/api/configs',a.manager)).configs[0].id,cA.id)
  assert.equal(taskCount(a.id),3)
 })
 await run('S4-A14','单次改期仅更新当前时段和版本，原时段、同计划其它项不变',async()=>{
  const t=tasks[0],rest=tasks.slice(1)
  deny(await post('/api/tasks/'+t.id+'/reschedule',a.manager,{date:d2,time:'10:30',expectedVersion:t.version,reason:'QA 冲突'}),409)
  const moved=ok(await post('/api/tasks/'+t.id+'/reschedule',a.manager,{date:d4,time:'14:30',expectedVersion:t.version,reason:'QA 单次改期'})).occurrence
  assert.equal(moved.id,t.id);assert.equal(moved.originSlot,t.originSlot);assert.equal(moved.version,t.version+1);assert.equal(moved.date,d4);assert.equal(moved.state,'scheduled')
  deny(await post('/api/tasks/'+t.id+'/reschedule',a.manager,{date:d1,time:'10:30',expectedVersion:t.version,reason:'QA 旧版本'}),409)
  const after=await list(a);for(const r of rest)assert.deepEqual(after.find(x=>x.id===r.id),r)
  assert.equal(taskCount(a.id),3)
  tasks=after
 })
 await run('S4-A15','暂停预览过期或清单变更须重新核对；只暂停未来项，已过期/在办历史保留',async()=>{
  const expired=tasks[0],ongoing=tasks[1]
  // Isolated temporal/state fixture to prove the pause operation does not rewrite historical/in-progress tasks.
  db.prepare("UPDATE task_occurrences SET current_slot=?,state='scheduled' WHERE id=?").run(day(-1)+'T09:00',expired.id)
  db.prepare("UPDATE task_occurrences SET state='in-progress' WHERE id=?").run(ongoing.id)
  const before=await list(a);saved=before
  deny(await op(a,plan,'pause',{reason:'QA 暂停',previewToken:'stale'}),409)
  const p=await pausePreview(a,plan,'pause');assert.equal(p.counts.affected,1);assert.equal(p.counts.retained,2)
  const result=ok(await op(a,plan,'pause',{reason:'QA 暂停',previewToken:p.previewToken}));assert.equal(result.plan.state,'paused')
  const now=await list(a)
  for(const old of before.filter(x=>x.id===expired.id||x.id===ongoing.id))assert.deepEqual(now.find(x=>x.id===old.id),old)
  assert.equal(now.filter(x=>x.state==='paused').length,1);assert.equal(taskCount(a.id),3);assert.equal(taskCount(b.id),1)
 })
 await run('S4-A16','恢复须新预览并校验人员有效性；恢复不生成额外或假完成任务',async()=>{
  const p=await pausePreview(a,plan,'resume')
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.id,dual.identity.id)
  try{deny(await op(a,plan,'resume',{reason:'QA 恢复',previewToken:p.previewToken}),409)}
  finally{db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.id,dual.identity.id)}
  const r=ok(await op(a,plan,'resume',{reason:'QA 恢复',previewToken:p.previewToken,clientRequestId:'qa-resume'}));assert.equal(r.plan.state,'published')
  const again=ok(await op(a,plan,'resume',{reason:'QA 恢复',previewToken:p.previewToken,clientRequestId:'qa-resume'}),200);assert.equal(again.replayed,true)
  const now=await list(a);assert.equal(now.length,3);assert.equal(now.filter(x=>x.state==='reviewed').length,0)
  assert.ok(now.some(x=>x.state==='scheduled'&&x.slot<day(0)+'T00:00'));assert.ok(now.some(x=>x.state==='in-progress'));assert.equal(taskCount(b.id),1)
  deny(await post('/api/tasks/'+now[0].id+'/reschedule',a.manager,{date:d4,time:'12:00',expectedVersion:now[0].version,reason:'QA 历史不得改'}),409)
 })
 await run('S4-A17','不存在自动天气派工或扫标签自动执行，所有原对象与审计完整',async()=>{
  deny(await post('/api/plans/auto-weather',a.manager,{forecast:'QA 合成'}),404)
  const before=await list(a);ok(await get('/api/scan/'+renewed.code,a.manager));assert.deepEqual(await list(a),before)
  assert.ok((await list(a)).every(x=>x.state!=='reviewed'))
  assert.ok(db.prepare("SELECT count(*) AS n FROM planning_events WHERE yard_id=? AND kind IN('plan:publish','task:reschedule','task:pause','task:resume','label:mismatch','label:reissue')").get(a.id).n>=6)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 })
 await run('TH-01','指定替补同版接收，拒绝、撤回、重复、撤权、跨院、改期和暂停隔离',async()=>{
  const y=await createYard('QA 单项交接',owner),p=await point(y,'QA 交接点','garden','TH1')
  await activate(y,[p])
  db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,'manager')").run(dual.identity.id,y.id)
  const sub=ctx(dual,y.id,'manager'),cfg=ok(await config(y.manager,p,{backupId:dual.identity.id})).config
  const plan=ok(await preview(y.manager,cfg.id)).preview
  const [t,sibling,third]=ok(await op(y,plan,'publish')).occurrences
  const snap=()=>['service_configs','plan_previews','mandate_versions','mandate_items','memberships','attachments','inspection_links'].map(table=>db.prepare('SELECT * FROM '+table+' WHERE yard_id=?').all(y.id))
  const before=snap()
  const change=(c,action,expectedVersion,clientRequestId=randomUUID(),id=t.id)=>post('/api/tasks/'+id+'/handoff',c,{action,expectedVersion,clientRequestId,reason:'QA '+action})
  const row=async id=>(await list(y)).find(x=>x.id===id)
  deny(await change(y.owner,'offer',1),403);deny(await change(b.manager,'offer',1),404)
  deny(await change(sub,'accept',1),409);deny(await change(sub,'offer',1),409)
  const key=randomUUID()
  assert.equal(ok(await change(y.manager,'offer',1,key)).occurrence.assigneeId,manager.identity.id)
  assert.equal(ok(await change(y.manager,'offer',1,key)).replayed,true)
  deny(await change(y.manager,'accept',2),409);deny(await change(sub,'accept',1),409)
  ok(await change(sub,'reject',2));deny(await change(y.manager,'offer',1,key),409)
  ok(await change(y.manager,'offer',3));ok(await change(y.manager,'cancel',4))
  ok(await change(y.manager,'offer',5))
  const set=active=>db.prepare("UPDATE memberships SET active=? WHERE yard_id=? AND identity_id=? AND role='manager'").run(active,y.id,dual.identity.id)
  set(0);deny(await change(sub,'accept',6),403);deny(await change(y.manager,'cancel',6),409);set(1)
  for(const action of ['pause','resume']){
   const pre=await pausePreview(y,plan,action)
   ok(await op(y,plan,action,{reason:'QA',previewToken:pre.previewToken}))
  }
  deny(await change(sub,'accept',6),409);deny(await change(sub,'accept',8),409)
  ok(await change(y.manager,'offer',8))
  ok(await post('/api/tasks/'+t.id+'/reschedule',y.manager,{date:d4,time:'09:00',reason:'QA',expectedVersion:9}))
  deny(await change(sub,'accept',10),409)
  ok(await change(y.manager,'offer',10))
  const receipt=randomUUID(),accept=()=>change(sub,'accept',11,receipt)
  const race=await Promise.all([accept(),change(sub,'accept',11)])
  assert.deepEqual(race.map(x=>x.status).sort(),[201,409])
  const next=await row(t.id)
  assert.equal(next.assigneeId,dual.identity.id);assert.equal(next.backupId,null);assert.equal(next.originSlot,t.slot);assert.equal(next.version,12)
  assert.equal((await row(sibling.id)).assigneeId,manager.identity.id)
  assert.deepEqual(snap(),before)
  assert.equal(ok(await preview(y.manager,cfg.id,[d1])).preview.counts.conflicts,1)
  assert.equal(taskCount(y.id),3)
  const log=db.prepare("SELECT * FROM planning_events WHERE yard_id=? AND object_id=? AND kind='task:handoff:accept'").all(y.id,t.id)
  assert.equal(log.length,1);assert.equal(JSON.parse(log[0].before_json).assigneeId,manager.identity.id)
  assert.equal(JSON.parse(log[0].after_json).assigneeId,dual.identity.id)
  const won=race[0].status===201
  if(won)assert.equal(ok(await accept()).replayed,true)
  set(0);deny(await accept(),403);set(1)
  for(const action of ['pause','resume']){
   const pre=await pausePreview(y,plan,action)
   ok(await op(y,plan,action,{reason:'QA',previewToken:pre.previewToken}))
  }
  assert.equal((await row(t.id)).assigneeId,dual.identity.id);deny(await accept(),409)
  // Move the synthetic clock fixture to today's civil date. All business writes below use HTTP.
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
  db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(today+'T09:00',t.id)
  const observe=async(c,serviceCode)=>{
   const draft=ok(await post('/api/observation-drafts',c,{pointId:p.id,source:'manual'})).draft
   return ok(await post('/api/observations',c,{pointId:p.id,draftId:draft.id,result:'normal',serviceCode,observedAt:new Date().toISOString(),attachmentIds:[]})).observation
  }
  assert.equal((await observe(y.manager,'weekly-inspection')).taskId,null)
  assert.equal((await observe(sub)).taskId,null)
  const obs=await observe(sub,'weekly-inspection');assert.equal(obs.taskId,t.id)
  assert.equal((await row(t.id)).state,'review-pending')
  deny(await change(sub,'offer',(await row(t.id)).version),409)
  // Before acceptance only the original assignee can report the specific task.
  db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(today+'T11:00',sibling.id)
  const waiting=await row(sibling.id)
  ok(await change(y.manager,'offer',waiting.version,randomUUID(),sibling.id))
  assert.equal((await observe(sub,'weekly-inspection')).taskId,null)
  const original=await observe(y.manager,'weekly-inspection')
  assert.equal(original.taskId,sibling.id)
  deny(await change(sub,'accept',waiting.version+1,randomUUID(),sibling.id),409)
  assert.equal((await row(sibling.id)).assigneeId,manager.identity.id)
  assert.equal(ok(await get('/api/observations/'+original.id,y.manager)).observation.actorId,manager.identity.id)
  const pending=await row(third.id)
  ok(await change(y.manager,'offer',pending.version,randomUUID(),third.id))
  db.prepare("UPDATE memberships SET expires_at='2000-01-01' WHERE yard_id=? AND identity_id=?").run(y.id,owner.identity.id)
  deny(await change(sub,'accept',pending.version+1,randomUUID(),third.id),409)
 })
 await run('ITH-1','逾期待接收申请不因计划暂停恢复复活',async()=>{
  const y=await createYard('QA overdue pending',owner),p=await point(y,'QA point','garden','ITH1')
  await activate(y,[p])
  db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,'manager')").run(dual.identity.id,y.id)
  const sub=ctx(dual,y.id,'manager'),cfg=ok(await config(y.manager,p,{backupId:dual.identity.id})).config
  const plan=ok(await preview(y.manager,cfg.id)).preview
  const payload={clientRequestId:randomUUID()}
  const [t,sibling]=ok(await op(y,plan,'publish',payload)).occurrences
  const change=(c,action,version,clientRequestId=randomUUID())=>post('/api/tasks/'+t.id+'/handoff',c,{clientRequestId,action,expectedVersion:version,reason:'QA '+action})
  const row=async()=>(ok(await get('/api/plans',sub))).occurrences.find(x=>x.id===t.id)
  // Synthetic fixture advances only this occurrence to a past date, within existing contract window.
  db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(day(-2)+'T09:00',t.id)
  const key=randomUUID(),offer=()=>change(y.manager,'offer',t.version,key)
  const offered=ok(await offer()).occurrence
  const retained=()=>db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND id=?').get(y.id,t.id)
  const original=retained()
  assert.equal(ok(await offer()).replayed,true)
  const futurePath='/api/tasks/'+sibling.id+'/handoff'
  const future=ok(await post(futurePath,y.manager,{action:'offer',expectedVersion:sibling.version,reason:'QA future'})).occurrence
  assert.equal((await row()).handoff.state,'pending')
  for(const action of ['pause','resume']){
    const pre=await pausePreview(y,plan,action)
    assert.equal(pre.affected.some(x=>x.id===t.id),false)
    ok(await op(y,plan,action,{reason:'QA '+action,previewToken:pre.previewToken}))
    assert.deepEqual(retained(),original)
    assert.equal((await row()).handoff.state,'stale')
    assert.deepEqual((await row()).handoff.actions,[])
    deny(await offer(),409)
    if(action==='pause')deny(await change(sub,'accept',offered.version),409)
  }
  const current=await row(),reply=await change(sub,'accept',offered.version)
  assert.equal(current.version,offered.version)
  assert.equal(reply.status,409,'paused and restored overdue offer must never become actionable again')
  deny(await post(futurePath,sub,{action:'accept',expectedVersion:future.version,reason:'QA stale'}),409)
  deny(await change(sub,'reject',offered.version),409)
  deny(await change(y.manager,'cancel',offered.version),409)
  assert.deepEqual(retained(),original)
  const fresh=ok(await change(y.manager,'offer',offered.version)).occurrence
  assert.equal((await row()).handoff.state,'pending')
  deny(await change(sub,'accept',offered.version),409)
  assert.equal(ok(await change(sub,'accept',fresh.version)).occurrence.assigneeId,dual.identity.id)
 })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'actual synthetic loopback HTTP; no physical QR or WeChat service'}}))
if(failed)process.exitCode=1
