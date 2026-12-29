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
