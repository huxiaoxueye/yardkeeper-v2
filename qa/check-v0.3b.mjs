import {supported,enabled,limits,generated,checkImage} from './private-preview.mjs'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../backend/server.mjs'
const app=createApp({demo:true,dbPath:':memory:'})
await new Promise((r,j)=>{app.server.once('error',j);app.server.listen(0,'127.0.0.1',r)})
const base='http://127.0.0.1:'+app.server.address().port,db=app.db
const rows=[];let passed=0,failed=0
async function run(id,detail,fn){try{await fn();passed++;rows.push({id,detail,state:'PASS'})}catch(e){failed++;rows.push({id,detail,state:'FAIL',error:e.message})}}
const day=(n=0)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+n*86400000))
const now=()=>new Date().toISOString()
const sha=x=>createHash('sha256').update(x).digest('hex')
function png(){
 const crc=x=>{let c=0xffffffff;for(const b of x){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0)}return (c^0xffffffff)>>>0}
 const chunk=(type,data)=>{const h=Buffer.alloc(4),tail=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]);h.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([h,body,tail])}
 const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(2,4);header[8]=8;header[9]=2
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,1,2,3,4,5,6,0,7,8,9,10,11,12]))),chunk('IEND',Buffer.alloc(0))])
}
const bytes=png(),digest=sha(bytes)
async function req(path,{s,role,yard,method='GET',body,binary=false}={}){
 const headers={}
 if(s?.token)headers.Authorization='Bearer '+s.token
 if(role)headers['X-Role']=role
 if(yard)headers['X-Yard-Id']=yard
 if(body!==undefined){headers['Content-Type']='application/json';body=JSON.stringify(body)}
 const res=await fetch(base+path,{method,headers,body,signal:AbortSignal.timeout(5000)})
 assert.match(res.headers.get('cache-control')||'',/no-store/)
 const data=binary&&res.ok?Buffer.from(await res.arrayBuffer()):await res.json()
 return {status:res.status,data,headers:res.headers}
}
function ok(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r.data));else assert.ok(r.status>=200&&r.status<300,JSON.stringify(r.data));return r.data}
function deny(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r.data));else assert.ok(r.status>=400&&r.status<500,JSON.stringify(r.data));return r.data}
const ctx=(s,yard,role)=>({s,yard,role})
const login=async id=>ok(await req('/api/demo/session',{method:'POST',body:{identityId:id}}))
const post=(path,c,body={})=>req(path,{...c,method:'POST',body:{clientRequestId:randomUUID(),...body}})
const get=(path,c,extra={})=>req(path,{...c,...extra})
const transition=(kind,id,op,c,body={})=>post('/api/'+kind+'/'+id+'/'+op,c,kind==='handover'?{expectedContentRevision:1,...body}:body)
const manager=await login('demo-manager'),owner=await login('demo-owner'),other=await login('demo-owner-other'),dual=await login('demo-dual')
let a,b,pa,pm,pn,pu,pb,ta,tm1,tm2,tn,tu,code,deadCode,draft1,photo,observation,issue,manual,abnormalPhoto
let req1,badPayload,manualObs,unknownObs,riskConfig
const count=(table,yard)=>db.prepare('SELECT count(*) AS n FROM '+table+' WHERE yard_id=?').get(yard).n
const created=async(name,s)=>{const r=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name,ownerId:s.identity.id}));return {id:r.yard.id,manager:ctx(manager,r.yard.id,'manager'),owner:ctx(s,r.yard.id,'owner')}}
async function build(y,defs){
 const z=ok(await post('/api/zones',y.manager,{name:'QA 检查分区'})).zone
 const ps=[]
 for(const [name,shortNo,services] of defs){const p=ok(await post('/api/points',y.manager,{zoneId:z.id,name,type:'garden',shortNo})).point;ps.push({...p,services})}
 let h=ok(await post('/api/handover',y.manager,{custodyDeclaration:'none',custodyReason:'',custody:[],items:ps.map(p=>({pointId:p.id,kind:'normal',note:''}))})).version
 await transition('handover',h.id,'submit',y.manager).then(ok);await transition('handover',h.id,'confirm',y.owner).then(ok)
 const items=ps.flatMap(p=>p.services.map(serviceCode=>({pointId:p.id,serviceCode,scopeDescription:'QA 巡查授权',pricingKind:'included',frequency:'每周一次',feeLimitMinor:0,acceptanceMode:'manager'})))
 const m=ok(await post('/api/mandates',y.manager,{effectiveFrom:day(-30),effectiveTo:day(200),items})).version
 ok(await transition('mandates',m.id,'submit',y.manager));ok(await transition('mandates',m.id,'confirm',y.owner));ok(await post('/api/onboarding/activate',y.manager))
 return ps
}
async function config(y,p,service,photoRule='required-on-abnormal',readingRule=null){return ok(await post('/api/configs',y.manager,{pointId:p.id,serviceCode:service,frequency:'weekly',photoRule,problemOptions:['QA 损坏','其他'],readingRule,assigneeId:manager.identity.id,enabled:true})).config}
async function plan(y,c,date=day(0)){
 // Actual plan creation/publish through HTTP; if target already past, use future and explicitly move only the isolated fixture slot to the test business date.
 const future=date===day(0)?date:day(2)
 let result=await post('/api/plans/preview',y.manager,{configId:c.id,dates:[future],time:'23:59'})
 if(result.status>=400)result=await post('/api/plans/preview',y.manager,{configId:c.id,dates:[day(7)],time:'12:00'})
 const pre=ok(result).preview
 const t=ok(await post('/api/plans/'+pre.id+'/publish',y.manager)).occurrences[0]
 if(t.date!==date)db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(date+'T09:00',t.id)
 return (ok(await get('/api/tasks',y.manager)).occurrences).find(x=>x.id===t.id)
}
const currentTask=async(y,id)=>ok(await get('/api/tasks',y.manager)).occurrences.find(x=>x.id===id)
const draft=async(y,p,source='manual',scanCode=undefined,c=y.manager)=>ok(await post('/api/observation-drafts',c,{pointId:p.id,source,...(scanCode?{scanCode}:{})})).draft
const uploadBody=(p,d,fields={})=>({pointId:p.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),capturedAt:null,captureSource:'unknown',...fields})
const upload=(y,p,d,fields={},c=y.manager)=>post('/api/attachments',c,uploadBody(p,d,fields))
const bodyFor=(p,d,fields={})=>({pointId:p.id,draftId:d.id,observedAt:now(),attachmentIds:[],...fields})
const observe=(y,p,d,fields={},c=y.manager)=>post('/api/observations',c,bodyFor(p,d,fields))
const route='/api/inspection-progress'
const progress=async(c,date)=>ok(await get(route+(date?'?date='+date:''),c),200)
const taskState=async(y,t,state)=>assert.equal((await currentTask(y,t.id)).state,state)
try{
 await run('S4-B01','独立两院实际激活；按真实合同配置并生成任务，尚无事实、附件和问题',async()=>{
  a=await created('QA 巡查合成甲',owner);b=await created('QA 巡查合成乙',other)
  ;[pa,pm,pn,pu]=await build(a,[['QA 正常读数点','U1',['unique']],['QA 多候选点','M1',['one','two']],['QA 未检查点','N1',['not-inspected']],['QA 临时风险点','R1',['risk']]])
  ;[pb]=await build(b,[['QA 外院点','B1',['other']]])
  ta=await plan(a,await config(a,pa,'unique','always',{label:'QA 读数',unit:'cm'}))
  tm1=await plan(a,await config(a,pm,'one','none'))
  tm2=await plan(a,await config(a,pm,'two','none'))
  tn=await plan(a,await config(a,pn,'not-inspected','always'))
  riskConfig=await config(a,pu,'risk','required-on-abnormal')
  await config(b,pb,'other','none')
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,a.id,'manager')
  code=ok(await get('/api/points',a.manager)).points.find(x=>x.id===pa.id).code
  deadCode=ok(await get('/api/points',a.manager)).points.find(x=>x.id===pu.id).code
  assert.equal(count('inspection_observations',a.id),0);assert.equal(count('attachments',a.id),0)
  assert.equal(count('issues',a.id),0)
 })
 await run('S4-B02','正确扫码详情按点位显示候选，不签到、不自动正常；跨院/错点不返回私人数据',async()=>{
  const r=ok(await get('/api/points/'+pa.id+'?scanCode='+code,a.manager));assert.equal(r.point.id,pa.id);assert.equal(r.point.status,'not-recorded');assert.equal(r.latestObservation,null)
  assert.ok(r.candidates.some(x=>x.id===ta.id));await taskState(a,ta,'scheduled')
  deny(await get('/api/points/'+pm.id+'?scanCode='+code,a.manager),409);deny(await get('/api/points/'+pa.id,b.manager),404)
  deny(await post('/api/observation-drafts',a.owner,{pointId:pa.id,source:'manual'}),403)
  deny(await post('/api/observation-drafts',a.manager,{pointId:pm.id,source:'scan',scanCode:code}),409)
  deny(await post('/api/observation-drafts',b.manager,{pointId:pa.id,source:'scan',scanCode:code}),404)
  assert.equal(count('inspection_observations',a.id),0)
 })
 await run('S4-B03','新草稿绑定当前身份、院和点；无状态或缺必填照片/读数不写事实',async()=>{
  draft1=await draft(a,pa,'scan',code)
  assert.equal(draft1.pointId,pa.id);assert.equal(db.prepare('SELECT actor_id FROM observation_drafts WHERE id=?').get(draft1.id).actor_id,manager.identity.id);assert.equal(draft1.source,'scan')
  deny(await observe(a,pa,draft1,{}),400)
  deny(await observe(a,pa,draft1,{result:'normal',serviceCode:'unique',reading:0,readingUnit:'cm'}),400)
  assert.equal(count('inspection_observations',a.id),0);await taskState(a,ta,'scheduled')
 })
 await run('S4-B04','真实小PNG上传错误校验值拒、同编号修正成功，回执 SHA 与原件字节准确；草稿不公开',async()=>{
  const key='qa-photo-01'
  deny(await upload(a,pa,draft1,{clientRequestId:key,sha256:'0'.repeat(64)}),400)
  assert.equal(count('attachments',a.id),0)
  const r=ok(await upload(a,pa,draft1,{clientRequestId:key}),201);photo=r.receipt
  assert.equal(photo.sha256,digest);assert.equal(photo.bytes,bytes.length);assert.equal(photo.capturedAt,null);assert.equal(photo.previewStatus,'not-generated')
  const replay=ok(await upload(a,pa,draft1,{clientRequestId:key}),200);assert.equal(replay.replayed,true);assert.equal(replay.receipt.id,photo.id)
  const original=await get('/api/attachments/'+photo.id+'/original',a.manager,{binary:true})
  assert.deepEqual(ok(original,200),bytes);assert.equal(sha(original.data),photo.sha256);assert.equal(original.headers.get('content-type'),'image/png')
  deny(await get('/api/attachments/'+photo.id+'/preview',a.manager),404)
  deny(await get('/api/attachments/'+photo.id,a.owner));deny(await get('/api/attachments/'+photo.id,b.manager));deny(await get('/api/attachments/'+photo.id,ctx(dual,a.id,'manager')))
  assert.equal(count('attachments',a.id),1)
 })
 await run('S4-B05','错院/错点/别人的草稿及重复照片附件不允许绑定；正常必填读数0有效',async()=>{
  deny(await upload(b,pb,draft1),404);deny(await upload(a,pm,draft1),404);deny(await upload(a,pa,draft1,{},ctx(dual,a.id,'manager')),404)
  deny(await observe(a,pa,draft1,{result:'normal',serviceCode:'unique',attachmentIds:[photo.id]}),400)
  deny(await observe(a,pa,draft1,{result:'normal',serviceCode:'unique',reading:0,readingUnit:'mm',attachmentIds:[photo.id]}),400)
  deny(await observe(a,pa,draft1,{result:'normal',serviceCode:'unique',reading:0,readingUnit:'cm',attachmentIds:[photo.id,photo.id]}),400)
  req1=bodyFor(pa,draft1,{result:'normal',serviceCode:'unique',reading:0,readingUnit:'cm',attachmentIds:[photo.id],clientRequestId:'qa-normal-observation'})
  const result=ok(await post('/api/observations',a.manager,req1),201);observation=result.observation
  assert.equal(observation.result,'normal');assert.equal(observation.reading,0);assert.equal(observation.matching,'auto-linked');assert.equal(observation.taskId,ta.id)
  assert.deepEqual(observation.attachmentIds,[photo.id]);assert.equal(result.issue,null);await taskState(a,ta,'review-pending')
  assert.equal(count('issues',a.id),0)
  assert.deepEqual(ok(await get('/api/attachments/'+photo.id+'/original',a.owner,{binary:true})),bytes)
 })
 if(supported)await run('PV01','观察图按需派生、无缓存、原件及全部表不变、禁用和失权拒绝',async()=>{
  const path='/api/attachments/'+photo.id+'/preview'
  const snapshot=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,sha(JSON.stringify(db.prepare('SELECT * FROM "'+name+'"').all()))])
  delete process.env.YK_ENABLE_PRIVATE_PREVIEW
  deny(await get(path,a.owner),404)
  const before=snapshot()
  await enabled(async()=>{
   const r=await get(path,a.owner,{binary:true}),derived=ok(r,200)
   assert.notDeepEqual(derived,bytes);assert.equal(r.headers.get('content-type'),'image/jpeg')
   assert.equal(r.headers.get('x-source-sha256'),digest);assert.equal(r.headers.get('x-preview-sha256'),sha(derived))
   assert.match(r.headers.get('cache-control'),/private, no-store/)
   assert.deepEqual(ok(await get(path,a.manager,{binary:true})),derived)
   deny(await get(path,b.manager));deny(await get(path,{}),401)
   const member=db.prepare("UPDATE memberships SET active=? WHERE yard_id=? AND identity_id=? AND role='owner'")
   member.run(0,a.id,owner.identity.id)
   try{deny(await get(path,a.owner),403)}finally{member.run(1,a.id,owner.identity.id)}
   const damage=db.prepare('UPDATE attachment_originals SET data=? WHERE storage_key=(SELECT storage_key FROM attachments WHERE id=?)')
   damage.run(Buffer.alloc(bytes.length),photo.id)
   try{assert.equal((await get(path,a.owner)).status,500)}finally{damage.run(bytes,photo.id)}
   assert.deepEqual(ok(await get('/api/attachments/'+photo.id+'/original',a.owner,{binary:true})),bytes)
  })
  assert.deepEqual(snapshot(),before)
 })
 if(supported)await run('PV02','独立 PNG 派生，尺寸、像素、输入、格式、损坏、缺解码器、超时及元数据',limits)
 await run('S4-B06','同提交编号重试不制造重复事实、照片、任务；显式复核才通过',async()=>{
  const replay=ok(await post('/api/observations',a.manager,req1),200);assert.equal(replay.replayed,true);assert.equal(replay.observation.id,observation.id)
  deny(await post('/api/observations',a.manager,{...req1,result:'abnormal'}),409)
  assert.equal(count('inspection_observations',a.id),1);assert.equal(count('attachments',a.id),1)
  const task=await currentTask(a,ta.id)
  deny(await post('/api/tasks/'+ta.id+'/review',a.owner,{expectedVersion:task.version,decision:'review'}),403)
  deny(await post('/api/tasks/'+ta.id+'/review',ctx(dual,a.id,'manager'),{expectedVersion:task.version,decision:'review'}),403)
  const cmd={clientRequestId:'qa-review',expectedVersion:task.version,decision:'review'}
  const reviewed=ok(await post('/api/tasks/'+ta.id+'/review',a.manager,cmd),201).occurrence;assert.equal(reviewed.state,'reviewed')
  const again=ok(await post('/api/tasks/'+ta.id+'/review',a.manager,cmd),200);assert.equal(again.replayed,true)
  assert.equal((await currentTask(a,ta.id)).version,reviewed.version);assert.equal(count('issues',a.id),0)
 })
 await run('S4-B07','同点两个候选时不自动结任何计划，事实保存并只可显式关联原候选之一',async()=>{
  const d=await draft(a,pm);manualObs=ok(await observe(a,pm,d,{result:'normal'})).observation
  assert.equal(manualObs.matching,'needs-selection');assert.equal(manualObs.taskId,null);assert.deepEqual(new Set(manualObs.candidates),new Set([tm1.id,tm2.id]))
  await taskState(a,tm1,'scheduled');await taskState(a,tm2,'scheduled')
  await run('IP01','同点两个真实候选保留两项待核，不自动算正常',async()=>{
   const r=await progress(a.manager)
   assert.deepEqual(new Set(r.items.filter(t=>t.status==='ambiguous').map(t=>t.id)),new Set([tm1.id,tm2.id]))
   assert.equal(r.unlinked.find(o=>o.id===manualObs.id).kind,'ambiguous')
   assert.equal(r.counts.reviewedNormal,1)
  })
  deny(await post('/api/observations/'+manualObs.id+'/link',a.manager,{taskId:tn.id,expectedVersion:manualObs.version}),409)
  manualObs=ok(await post('/api/observations/'+manualObs.id+'/link',a.manager,{taskId:tm1.id,expectedVersion:manualObs.version,reason:'QA 选择一项'})).observation
  assert.equal(manualObs.matching,'manually-linked');assert.equal(manualObs.taskId,tm1.id)
  await taskState(a,tm1,'review-pending');await taskState(a,tm2,'scheduled')
  deny(await post('/api/observations/'+manualObs.id+'/link',a.manager,{taskId:tm2.id,expectedVersion:manualObs.version}),409)
 })
 await run('S4-B07b','复核退回保留原观察与原日期、重开实际任务；新事实再复核',async()=>{
  let task=await currentTask(a,tm1.id)
  deny(await post('/api/tasks/'+tm1.id+'/review',a.manager,{expectedVersion:task.version,decision:'return'}),400)
  task=ok(await post('/api/tasks/'+tm1.id+'/review',a.manager,{expectedVersion:task.version,decision:'return',reason:'QA 复核待补'})).occurrence
  assert.ok(['scheduled','in-progress'].includes(task.state));assert.equal(task.originSlot,tm1.originSlot)
  await run('IP02','退回解除旧关联，不把原观察当成新记录',async()=>{
   const r=await progress(a.manager)
   const t=r.items.find(t=>t.id===tm1.id)
   assert.equal(t.status,'in-progress');assert.equal(t.observation,null)
   assert.equal(r.unlinked.find(o=>o.id===manualObs.id).kind,'returned')
  })
  const old=ok(await get('/api/observations/'+manualObs.id,a.manager)).observation;assert.equal(old.status,'active')
  const d=await draft(a,pm),fresh=ok(await observe(a,pm,d,{result:'normal',serviceCode:'one'})).observation
  assert.equal(fresh.taskId,tm1.id);assert.notEqual(fresh.id,manualObs.id)
  task=await currentTask(a,tm1.id);assert.equal(task.state,'review-pending')
  ok(await post('/api/tasks/'+tm1.id+'/review',a.manager,{expectedVersion:task.version,decision:'review'}));await taskState(a,tm1,'reviewed')
 })
 await run('S4-B08','未知实际时间不能伪造当天巡查；留事实，显式关联必须原因',async()=>{
  const d=await draft(a,pm)
  unknownObs=ok(await observe(a,pm,d,{result:'normal',serviceCode:'two',observedAt:null})).observation
  assert.equal(unknownObs.observedAt,null);assert.equal(unknownObs.taskId,null);assert.equal(unknownObs.matching,'needs-selection')
  await taskState(a,tm2,'scheduled')
  deny(await post('/api/observations/'+unknownObs.id+'/link',a.manager,{taskId:tm2.id,expectedVersion:unknownObs.version}),400)
  unknownObs=ok(await post('/api/observations/'+unknownObs.id+'/link',a.manager,{taskId:tm2.id,expectedVersion:unknownObs.version,reason:'QA 人工核对来源理由'})).observation
  assert.equal(unknownObs.matching,'manually-linked');await taskState(a,tm2,'review-pending')
 })
 await run('S4-B09','无法检查明确原因和未来复查日期；不被复核为正常或完成',async()=>{
  const d=await draft(a,pn)
  deny(await observe(a,pn,d,{result:'not-inspected',serviceCode:'not-inspected',note:'QA 无法进入'}),400)
  const r=ok(await observe(a,pn,d,{result:'not-inspected',serviceCode:'not-inspected',note:'QA 无法安全进入',recheckDate:day(2)})).observation
  assert.equal(r.result,'not-inspected');assert.equal(r.recheckDate,day(2));assert.equal(r.taskId,tn.id);await taskState(a,tn,'not-inspected')
  const task=await currentTask(a,tn.id);deny(await post('/api/tasks/'+tn.id+'/review',a.manager,{expectedVersion:task.version,decision:'review'}),409)
 })
 await run('S4-B10','零候选临时报异常必须真实上传照片和选项；生成问题且不自动派工或关闭',async()=>{
  const d=await draft(a,pu)
  deny(await observe(a,pu,d,{result:'abnormal',serviceCode:'risk',problemOption:'QA 损坏',note:'QA 损坏现象'}),400)
  abnormalPhoto=ok(await upload(a,pu,d,{capturedAt:now(),captureSource:'camera'})).receipt
  deny(await observe(a,pu,d,{result:'abnormal',serviceCode:'risk',problemOption:'不在配置',attachmentIds:[abnormalPhoto.id]}),400)
  deny(await observe(a,pu,d,{result:'abnormal',serviceCode:'risk',problemOption:'其他',attachmentIds:[abnormalPhoto.id]}),400)
  const r=ok(await observe(a,pu,d,{result:'abnormal',serviceCode:'risk',problemOption:'QA 损坏',note:'QA 损坏事实',attachmentIds:[abnormalPhoto.id]}))
  assert.equal(r.observation.matching,'no-match');assert.equal(r.observation.taskId,null);issue=r.issue;assert.equal(issue.status,'open')
  assert.ok(issue.attachmentIds.includes(abnormalPhoto.id));assert.ok(issue.sources.some(x=>x.observationId===r.observation.id))
  assert.equal(count('issues',a.id),1)
 })
 await run('S4-B11','现场处理仍问题待跟踪、“补进展”需同点本人新草稿；不自动关单',async()=>{
  const d=await draft(a,pu)
  deny(await observe(a,pu,d,{result:'site-treated',serviceCode:'risk',problemOption:'QA 损坏',issueId:issue.id,attachmentIds:[]}),400)
  const pic=ok(await upload(a,pu,d)).receipt
  const r=ok(await observe(a,pu,d,{result:'site-treated',serviceCode:'risk',problemOption:'QA 损坏',issueId:issue.id,note:'QA 现场临时处理',attachmentIds:[pic.id]}))
  assert.equal(r.issue.id,issue.id);assert.equal(r.issue.status,'open');assert.equal(count('issues',a.id),1);issue=r.issue
  const wrong=await draft(a,pm)
  deny(await post('/api/issues/'+issue.id+'/progress',a.manager,{draftId:wrong.id,text:'QA 错点',expectedVersion:issue.version,attachmentIds:[]}),404)
  const right=await draft(a,pu)
  issue=ok(await post('/api/issues/'+issue.id+'/progress',a.manager,{draftId:right.id,text:'QA 实际新进展',expectedVersion:issue.version,attachmentIds:[]})).issue
  assert.equal(issue.status,'open');assert.equal(issue.progress.length,1);assert.ok(issue.sources.length>=3)
 })
 await run('S4-B12','紧急危险先避险不要求冒险照片，需说明和复查，仍未完成',async()=>{
  const d=await draft(a,pu)
  deny(await observe(a,pu,d,{result:'urgent',serviceCode:'risk',problemOption:'QA 损坏',safeReason:'QA 现场危险'}),400)
  const r=ok(await observe(a,pu,d,{result:'urgent',serviceCode:'risk',problemOption:'QA 损坏',safeReason:'QA 现场危险，先撤离',recheckDate:day(2)}))
  assert.equal(r.observation.result,'urgent');assert.equal(r.observation.attachmentIds.length,0);assert.equal(r.observation.safeReason,'QA 现场危险，先撤离');assert.equal(r.issue.status,'open')
 })
 await run('S4-B13','跨日补录必须理由，保持真实 observedAt、提交日和补录说明；不自动关联旧任务',async()=>{
  const historic=await plan(a,riskConfig,day(-2))
  const d=await draft(a,pu),observedAt=new Date(Date.now()-2*86400000).toISOString()
  deny(await observe(a,pu,d,{result:'normal',serviceCode:'risk',observedAt}),400)
  const r=ok(await observe(a,pu,d,{result:'normal',serviceCode:'risk',observedAt,backfillReason:'QA 断网补录'})).observation
  assert.equal(r.observedAt,observedAt);assert.equal(r.backfillReason,'QA 断网补录');assert.notEqual(r.submittedAt,r.observedAt);assert.equal(r.taskId,null)
  assert.ok(r.candidates.includes(historic.id));await taskState(a,historic,'scheduled')
  deny(await post('/api/observations/'+r.id+'/link',a.manager,{taskId:historic.id,expectedVersion:r.version}),400)
  const linked=ok(await post('/api/observations/'+r.id+'/link',a.manager,{taskId:historic.id,expectedVersion:r.version,reason:'QA 人工核对跨日原任务'})).observation
  assert.equal(linked.taskId,historic.id);assert.equal(linked.matching,'manually-linked');assert.equal(linked.observedAt,observedAt)
 })
 await run('S4-B14','观察补正保留原事实和照片，解除推导出的任务完成；原问题未删除',async()=>{
  const before=await currentTask(a,ta.id);assert.equal(before.state,'reviewed')
  const r=ok(await post('/api/observations/'+observation.id+'/correct',a.manager,{expectedVersion:observation.version,reason:'QA 补正旧事实'})).observation
  assert.equal(r.id,observation.id);assert.equal(r.status,'corrected');assert.equal(r.result,observation.result);assert.deepEqual(r.attachmentIds,[photo.id])
  const task=await currentTask(a,ta.id);assert.notEqual(task.state,'reviewed')
  assert.equal(task.originSlot,before.originSlot);assert.equal(task.version,before.version+1)
  assert.deepEqual(ok(await get('/api/attachments/'+photo.id+'/original',a.owner,{binary:true})),bytes)
  assert.equal(count('inspection_observations',a.id)>=1,true)
  assert.ok(ok(await get('/api/issues?pointId='+pu.id,a.owner)).issues.every(x=>x.status==='open'))
 })
 await run('S4-B15','停码前草稿不可继续上传或新写；已成功编号历史回执不新增',async()=>{
  const priorDraft=await draft(a,pu,'scan',deadCode)
  const priorBody=bodyFor(pu,priorDraft,{result:'normal',clientRequestId:'qa-before-stop-observation'})
  const original=ok(await post('/api/observations',a.manager,priorBody),201).observation
  const d=await draft(a,pu,'scan',deadCode)
  const uploadKey={clientRequestId:'qa-completed-upload-before-stop'}
  const priorPhoto=ok(await upload(a,pu,d,uploadKey),201).receipt
  const label=ok(await get('/api/labels',a.manager)).labels.find(x=>x.code===deadCode)
  ok(await post('/api/labels/'+label.id+'/mismatch',a.manager,{reason:'QA 停旧入口'}))
  deny(await post('/api/observation-drafts',a.manager,{pointId:pu.id,source:'scan',scanCode:deadCode}),409)
  const before=count('inspection_observations',a.id),photos=count('attachments',a.id)
  deny(await upload(a,pu,d),409);deny(await observe(a,pu,d,{result:'normal',attachmentIds:[priorPhoto.id]}),409)
  const oldUpload=ok(await upload(a,pu,d,uploadKey),200)
  assert.equal(oldUpload.replayed,true);assert.equal(oldUpload.historicalReceipt,true);assert.equal(oldUpload.canWrite,false);assert.equal(oldUpload.receipt.id,priorPhoto.id)
  const historical=ok(await post('/api/observations',a.manager,priorBody),200)
  assert.equal(historical.replayed,true);assert.equal(historical.observation.id,original.id)
  assert.equal(count('inspection_observations',a.id),before);assert.equal(count('attachments',a.id),photos)
 })
 await run('S4-B17','业主首页和点位事实投影保留真实异常、未查及补录时间，不把补正或未知当现场正常',async()=>{
  const home=ok(await get('/api/home',a.owner))
  assert.ok(home.risks.some(x=>x.pointId===pu.id&&x.status==='open'))
  assert.ok(home.recentResults.some(x=>x.pointId===pn.id&&x.result==='not-inspected'))
  assert.ok(home.recentResults.some(x=>x.id===unknownObs.id&&x.observedAt===null))
  assert.ok(!home.recentResults.some(x=>x.id===observation.id))
  const paDetail=ok(await get('/api/points/'+pa.id,a.owner))
  assert.equal(paDetail.point.status,'not-recorded')
  assert.equal(paDetail.latestObservation,null)
  const all=ok(await get('/api/points',a.owner)).points
  assert.equal(all.find(x=>x.id===pa.id).status,'not-recorded')
  const ownerB=ok(await get('/api/home',b.owner));assert.equal(ownerB.recentResults.length,0);assert.equal(ownerB.risks.length,0)
 })
 await run('S4-B18','公开文字只使用独立对象，源站私图不允许匿名或外院读，原件非公开预览',async()=>{
  await post('/api/public-settings',a.owner,{enabled:true}).then(ok)
  let v=ok(await post('/api/public-intros',a.owner,{pointId:pa.id,title:'QA 公开文字',summary:'QA 独立公开介绍'})).version
  v=ok(await transition('public-intros',v.id,'preview',a.owner)).version
  v=ok(await transition('public-intros',v.id,'publish',a.owner,{privacyConfirmed:true})).version
  const publicData=ok(await get('/api/scan/'+code,undefined));assert.deepEqual(Object.keys(publicData).sort(),['summary','title','visibility'])
  assert.equal(publicData.visibility,'public')
  deny(await get('/api/attachments/'+photo.id,undefined));deny(await get('/api/attachments/'+photo.id+'/original',undefined,{binary:true}))
  deny(await get('/api/attachments/'+photo.id+'/original',b.owner,{binary:true}))
  deny(await post('/api/public-intros',a.owner,{pointId:pa.id,title:'QA 照片不得引用',summary:'QA',attachmentIds:[photo.id]}),400)
  const metadata=ok(await get('/api/attachments/'+photo.id,a.owner)).attachment
  assert.equal(metadata.previewStatus,'not-generated');assert.equal(metadata.sha256,digest);assert.equal(metadata.storageKey,undefined)
 })
 await run('S4-B16','撤权即时阻断私图/新写及旧提交回执；同院不同点和他院不泄露',async()=>{
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='owner'").run(a.id,owner.identity.id)
  try{deny(await get('/api/attachments/'+photo.id+'/original',a.owner,{binary:true}));deny(await get('/api/observations',a.owner))}
  finally{db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='owner'").run(a.id,owner.identity.id)}
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.id,manager.identity.id)
  try{deny(await post('/api/observations',a.manager,req1));deny(await get('/api/attachments/'+photo.id,a.manager));deny(await post('/api/observation-drafts',a.manager,{pointId:pa.id,source:'manual'}))}
  finally{db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.id,manager.identity.id)}
  deny(await get('/api/attachments/'+photo.id,b.manager));deny(await get('/api/observations?pointId='+pa.id,b.manager),404)
  assert.equal(count('inspection_observations',b.id),0);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 })
 await run('IP03','按任务真实关联读取未检、未知时间、纠正后重开、临时异常及跨日补录，不改任何表或原件',async()=>{
  const snapshot=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
   .map(({name})=>[name,sha(JSON.stringify(db.prepare('SELECT * FROM "'+name+'"').all()))])
  const before=snapshot()
  const m=await progress(a.manager),o=await progress(a.owner)
  assert.equal(o.items.length,4);assert.equal(o.counts.reviewedNormal,1)
  assert.ok(o.items.every(t=>!t.canOpen))
  const row=t=>m.items.find(x=>x.id===t.id)
  assert.equal(row(tn).status,'not-inspected');assert.equal(row(tn).observation.recheckDate,day(2))
  assert.equal(row(ta).status,'in-progress');assert.equal(row(ta).observation,null)
  assert.equal(row(tm2).status,'review-pending');assert.equal(row(tm2).observation.observedAt,null)
  assert.equal(row(tm1).status,'reviewed');assert.notEqual(row(tm1).observation.id,manualObs.id)
  assert.ok(m.unlinked.some(z=>z.kind==='temporary'&&z.result==='abnormal'))
  assert.ok(m.unlinked.some(z=>z.kind==='returned'&&z.id===manualObs.id))
  assert.ok(!JSON.stringify(m).includes(observation.id))
  const back=await progress(a.owner,day(-2))
  assert.equal(back.items.length,1);assert.equal(back.items[0].observation.businessDate,day(-2));assert.equal(back.items[0].overdue,true)
  assert.deepEqual((await progress(b.manager)).items,[]);assert.deepEqual((await progress(b.owner)).unlinked,[])
  assert.deepEqual(await progress(a.manager),m)
  assert.deepEqual(ok(await get('/api/attachments/'+photo.id+'/original',a.owner,{binary:true})),bytes)
  for(const q of ['?date=2031-02-29','?date=','?date='+day()+'&date='+day(),'??','?yardId='+b.id])deny(await get(route+q,a.manager),400)
  deny(await post(route,a.manager),405);deny(await get(route,{}),401);deny(await get(route,ctx(other,a.id,'owner')),403)
  assert.deepEqual(snapshot(),before)
 })
 await run('IP04','同院两人不同任务与替补隔离，异常复核不计正常，暂停取消和失权',async()=>{
  const y=await created('QA 清单多执行人',owner)
  const [first,second,third]=await build(y,[['甲点','A1',['alpha']],['乙点','B1',['beta']],['丙点','C1',['gamma']]])
  db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,'manager')").run(dual.identity.id,y.id)
  const executor=ctx(dual,y.id,'manager')
  const add=async(p,assigneeId,backupId)=>plan(y,ok(await post('/api/configs',y.manager,{pointId:p.id,serviceCode:p.services[0],frequency:'weekly',photoRule:'required-on-abnormal',problemOptions:['QA 损坏'],assigneeId,backupId,enabled:true})).config)
  const one=await add(first,manager.identity.id),two=await add(second,dual.identity.id),three=await add(third,manager.identity.id,dual.identity.id)
  const d=await draft(y,first),pic=ok(await upload(y,first,d)).receipt
  const obs=ok(await observe(y,first,d,{result:'abnormal',serviceCode:'alpha',problemOption:'QA 损坏',note:'合成异常',attachmentIds:[pic.id]})).observation
  assert.equal(obs.taskId,one.id)
  const peer=await progress(executor)
  assert.equal(peer.items.length,2);assert.ok(!JSON.stringify(peer).includes(first.id))
  assert.equal(peer.items.find(t=>t.id===two.id).canOpen,true)
  const backup=peer.items.find(t=>t.id===three.id);assert.equal(backup.assignment,'backup');assert.equal(backup.canOpen,false)
  const secondDraft=await draft(y,second,'manual',undefined,executor)
  const record=ok(await observe(y,second,secondDraft,{serviceCode:'beta',result:'normal'},executor)).observation
  assert.equal(record.taskId,two.id)
  const m=await progress(y.manager)
  assert.equal(m.items.find(t=>t.id===two.id).observation.id,record.id)
  assert.equal(m.items.find(t=>t.id===two.id).canOpen,true)
  assert.equal((await progress(executor)).items.find(t=>t.id===two.id).canOpen,false)
  ok(await post('/api/tasks/'+one.id+'/review',y.manager,{expectedVersion:(await currentTask(y,one.id)).version,decision:'review'}))
  const read=await progress(y.owner),reviewed=read.items.find(t=>t.id===one.id)
  assert.equal(reviewed.status,'reviewed');assert.equal(reviewed.observation.result,'abnormal');assert.equal(read.counts.reviewedNormal,0)
  // Only the isolated fixture supplies states that have no direct single-task write route.
  for(const state of ['paused','cancelled']){
   db.prepare('UPDATE task_occurrences SET state=? WHERE yard_id=? AND id=?').run(state,y.id,three.id)
   const after=(await progress(y.manager)).items.find(t=>t.id===three.id)
   assert.equal(after.status,state);assert.equal(after.canOpen,false)
  }
  db.prepare('UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=?').run(y.id,dual.identity.id)
  deny(await get(route,executor),403)
  assert.equal((await progress(y.manager)).items.find(t=>t.id===two.id).qualificationCheck,true)
 })
 await run('IP-QA01','已复核任务其必需原件后被独立退回时，不再宣传为正常且已复核',async()=>{
  const y=await created('QA 后退照片',owner)
  const [p]=await build(y,[['照片点','A1',['photo-check']]])
  const t=await plan(y,await config(y,p,'photo-check','always'))
  const d=await draft(y,p),pic=ok(await upload(y,p,d)).receipt
  const rec=ok(await observe(y,p,d,{result:'normal',serviceCode:'photo-check',attachmentIds:[pic.id]})).observation
  assert.equal(rec.taskId,t.id)
  ok(await post('/api/tasks/'+t.id+'/review',y.manager,{expectedVersion:(await currentTask(y,t.id)).version,decision:'review'}))
  assert.equal((await progress(y.owner)).counts.reviewedNormal,1)
  ok(await post('/api/attachments/'+pic.id+'/review',y.manager,{decision:'rejected',reason:'原件不合格须待补'}))
  const state=ok(await get('/api/attachments/'+pic.id,y.owner)).attachment.state
  const after=await progress(y.owner)
  assert.equal(state,'rejected');assert.equal((await currentTask(y,t.id)).state,'reviewed')
  assert.equal(after.counts.reviewedNormal,0,'必需证据已退回，但新巡查进度仍展示正常且已复核: '+JSON.stringify(after.items[0]))
 })
 await run('IP-QA02','同一合成账号本院业主与非指定管家角色区别，跨院和撤权后不复用',async()=>{
  const y=await created('QA 双角色巡查',owner)
  const [p,q]=await build(y,[['甲点','A1',['alpha']],['乙点','B1',['beta']]])
  db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,'manager'),(?,?,'owner')").run(dual.identity.id,y.id,dual.identity.id,y.id)
  const dM=ctx(dual,y.id,'manager'),dO=ctx(dual,y.id,'owner')
  const one=await plan(y,await config(y,p,'alpha','none'))
  const c=ok(await post('/api/configs',y.manager,{pointId:q.id,serviceCode:'beta',frequency:'weekly',photoRule:'none',problemOptions:[],assigneeId:dual.identity.id,enabled:true})).config
  const two=await plan(y,c)
  const mine=await progress(dM),all=await progress(dO)
  assert.equal(mine.actorId,all.actorId);assert.equal(mine.role,'manager');assert.equal(all.role,'owner')
  assert.deepEqual(mine.items.map(t=>t.id),[two.id]);assert.equal(mine.items[0].canOpen,true)
  assert.deepEqual(new Set(all.items.map(t=>t.id)),new Set([one.id,two.id]));assert.ok(all.items.every(t=>!t.canOpen))
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(y.id,dual.identity.id)
  deny(await get(route,dM),403);assert.ok((await progress(dO)).items.every(t=>!t.canOpen))
  deny(await get(route,ctx(dual,b.id,'owner')),403)
 })
 await run('IP06','必要原件丢失、同长度损坏或关联缺失均待核，复原后仍是同一历史任务',async()=>{
  const y=await created('QA 证据完整性',owner)
  const [p]=await build(y,[['合成点','P1',['check']]])
  const t=await plan(y,await config(y,p,'check','always'))
  const d=await draft(y,p),pic=ok(await upload(y,p,d)).receipt
  const obs=ok(await observe(y,p,d,{result:'normal',serviceCode:'check',attachmentIds:[pic.id]})).observation
  ok(await post('/api/tasks/'+t.id+'/review',y.manager,{expectedVersion:(await currentTask(y,t.id)).version,decision:'review'}))
  const previous=await currentTask(y,t.id)
  const key=db.prepare('SELECT storage_key FROM attachments WHERE yard_id=? AND id=?').get(y.id,pic.id).storage_key
  const original=db.prepare('SELECT data FROM attachment_originals WHERE storage_key=?').get(key).data
  assert.equal((await progress(y.owner)).counts.reviewedNormal,1)
  const link=db.prepare('SELECT * FROM attachment_links WHERE yard_id=? AND object_id=?').get(y.id,obs.id)
  for(const mode of ['absent','damaged','unlinked']){
   if(mode==='unlinked')db.prepare('DELETE FROM attachment_links WHERE yard_id=? AND object_id=?').run(y.id,obs.id)
   else db.prepare('DELETE FROM attachment_originals WHERE storage_key=?').run(key)
   if(mode==='damaged')db.prepare('INSERT INTO attachment_originals VALUES(?,?)').run(key,Buffer.alloc(original.length))
   try{
    for(const actor of [y.owner,y.manager]){
     const r=await progress(actor),item=r.items[0]
     assert.equal(item.state,'reviewed');assert.equal(item.status,'evidence-check')
     assert.equal(item.canOpen,false);assert.equal(r.counts.reviewedNormal,0)
     assert.equal(r.counts.byStatus['evidence-check'],1)
     assert.ok(!JSON.stringify(r).includes(pic.id));assert.ok(!JSON.stringify(r).includes(key))
     assert.deepEqual(await progress(actor),r)
    }
   }finally{
    if(mode==='unlinked')db.prepare('INSERT INTO attachment_links VALUES(?,?,?,?,?,?,?,?,?)').run(...Object.values(link))
    else db.prepare('INSERT OR REPLACE INTO attachment_originals VALUES(?,?)').run(key,original)
   }
   assert.deepEqual(await currentTask(y,t.id),previous)
   assert.equal((await progress(y.manager)).counts.reviewedNormal,1)
  }
 })
 if(supported)await run('PV03','启用 JPEG 真实上传、草稿拒绝、退回历史可核对、去 EXIF 与原件仍独立',()=>enabled(async()=>{
  const y=await created('合成 JPEG',owner),[p]=await build(y,[['合成照片点','J1',['sample']]])
  const d=await draft(y,p),jpeg=generated('JPEG')
  process.env.YK_ENABLE_JPEG='1'
  try{
   const pic=ok(await upload(y,p,d,{mimeType:'image/jpeg',base64:jpeg.toString('base64'),sha256:sha(jpeg)})).receipt
   const path='/api/attachments/'+pic.id
   deny(await get(path+'/preview',y.manager));deny(await get(path+'/preview',y.owner))
   ok(await observe(y,p,d,{result:'normal',attachmentIds:[pic.id]}))
   const thumb=ok(await get(path+'/preview',y.owner,{binary:true}))
   checkImage(thumb);assert.notDeepEqual(thumb,jpeg)
   ok(await post(path+'/review',y.manager,{decision:'rejected',reason:'合成质量退回'}))
   assert.deepEqual(ok(await get(path+'/preview',y.owner,{binary:true})),thumb)
   assert.equal(ok(await get(path,y.owner)).attachment.state,'rejected')
   delete process.env.YK_ENABLE_JPEG
   assert.equal((await get(path+'/preview',y.owner)).status,503)
   assert.deepEqual(ok(await get(path+'/original',y.owner,{binary:true})),jpeg)
  }finally{delete process.env.YK_ENABLE_JPEG}
 }))
 await run('IP05','北京时间最后一秒与次日零点，按当前排期日分开，过期资格不续查',async()=>{
  const RealDate=Date,selected=day()
  let at=RealDate.parse(selected+'T15:59:59Z')
  globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[at]))}static now(){return at}}
  try{
   const c=ctx(await login('demo-manager'),a.id,'manager')
   assert.equal((await progress(c)).date,selected)
   at+=1000
   const next=await progress(c)
   assert.equal(next.date,day());assert.notEqual(next.date,selected);assert.equal(next.items.length,0)
   const yesterday=await progress(c,selected)
   assert.ok(yesterday.items.find(t=>t.id===ta.id).overdue)
   const expiry=db.prepare("UPDATE memberships SET expires_at=? WHERE yard_id=? AND role='owner' AND identity_id=?")
   expiry.run(now(),a.id,owner.identity.id)
   try{assert.ok((await progress(c,selected)).items.every(t=>!t.canOpen))}finally{expiry.run(null,a.id,owner.identity.id)}
  }finally{globalThis.Date=RealDate}
 })
 await run('S4-B19','正式默认非演示、未配置真实微信不可登录或创建草稿/读取私图',async()=>{
  const service=createApp({demo:false,dbPath:':memory:'})
  await new Promise((resolve,reject)=>{service.server.once('error',reject);service.server.listen(0,'127.0.0.1',resolve)})
  const address='http://127.0.0.1:'+service.server.address().port
  try{
   const h=await fetch(address+'/api/health').then(r=>r.json())
   assert.equal(h.demo,false);assert.equal(h.wechatConfigured,false)
   const login=await fetch(address+'/api/wechat/session',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
   assert.equal(login.status,503)
   const noDemo=await fetch(address+'/api/demo/identities');assert.equal(noDemo.status,404)
   const img=await fetch(address+'/api/attachments/'+photo.id+'/original');assert.ok(img.status===401||img.status===404)
   assert.equal(count('attachments',a.id)>0,true)
   assert.equal(service.db.prepare('SELECT count(*) AS n FROM attachments').get().n,0)
  }finally{await service.close()}
 })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{await app.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'actual isolated synthetic HTTP; generated PNG, not real camera/field'}}))
if(failed)process.exitCode=1
