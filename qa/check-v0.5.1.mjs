import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../backend/server.mjs'
const RealDate=globalThis.Date;let tm=RealDate.parse('2026-11-28T01:00:00Z');class QAClock extends RealDate{constructor(...args){super(...(args.length?args:[tm]))}static now(){return tm}};globalThis.Date=QAClock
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


let a,b,c,pa,pb,pc,overdue,paused,review,taskB,taskC,pointIssue,work
const today=async(s=manager)=>ok(await req('/api/today',{s,role:'manager'}))
const ctxY=async(name,s)=>{
 const yard=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name,ownerId:s.identity.id})).yard.id,mc=ctx(manager,yard,'manager'),oc=ctx(s,yard,'owner')
 const z=ok(await post('/api/zones',mc,{name:'QA 分区'})).zone
 const p=ok(await post('/api/points',mc,{zoneId:z.id,name:'QA '+name,type:'garden',shortNo:'QA1'})).point
 const h=ok(await post('/api/handover',mc,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:p.id,kind:'normal',note:''}]})).version
 ok(await transition('handover',h.id,'submit',mc));ok(await transition('handover',h.id,'confirm',oc))
 const m=ok(await post('/api/mandates',mc,{effectiveFrom:day(-1),effectiveTo:day(90),items:['past','paused','review','work'].map(serviceCode=>({pointId:p.id,serviceCode,scopeDescription:'QA '+serviceCode,pricingKind:'included',frequency:'每日',feeLimitMinor:0,acceptanceMode:'manager'}))})).version
 ok(await transition('mandates',m.id,'submit',mc));ok(await transition('mandates',m.id,'confirm',oc));ok(await post('/api/onboarding/activate',mc));return {yard,mc,oc,p,mandate:m.id}
}
async function make(y,service,date,time='10:00',backupId=null){
 const cfg=ok(await post('/api/configs',y.mc,{pointId:y.p.id,serviceCode:service,frequency:'daily',photoRule:'required-on-abnormal',problemOptions:['QA 异常'],assigneeId:manager.identity.id,backupId,enabled:true})).config
 const pre=ok(await post('/api/plans/preview',y.mc,{configId:cfg.id,dates:[date],time})).preview
 return ok(await post('/api/plans/'+pre.id+'/publish',y.mc))
}
try{
 await run('T01','真实跨院任务独立投影；暂停、到期、未来、待复核状态真实保留',async()=>{
  a=await ctxY('QA A',owner);b=await ctxY('QA B',other);c=await ctxY('QA C',owner)
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,a.yard,'manager')
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(manager.identity.id,a.yard,'owner')
  overdue=(await make(a,'past',day(0),'10:00',dual.identity.id)).occurrences[0]
  const p=await make(a,'paused',day(1));paused=p.occurrences[0]
  const pv=ok(await get('/api/plans/'+p.plan.id+'/pause-preview',a.mc))
  ok(await post('/api/plans/'+p.plan.id+'/pause',a.mc,{previewToken:pv.previewToken,reason:'QA 暂停'}))
  review=(await make(a,'review',day(1))).occurrences[0]
  taskB=(await make(b,'past',day(1))).occurrences[0]
  taskC=(await make(c,'past',day(1))).occurrences[0]
  tm=RealDate.parse('2026-11-29T03:00:00Z')
  for(const s of [manager,owner,other,dual])Object.assign(s,await login(s.identity.id))
  const d=ok(await post('/api/observation-drafts',a.mc,{pointId:a.p.id,source:'manual'})).draft
  const o=ok(await post('/api/observations',a.mc,{pointId:a.p.id,draftId:d.id,result:'normal',serviceCode:'review',observedAt:now(),attachmentIds:[]}));assert.equal(o.observation.taskId,review.id)
  const t=await today();assert.ok(Array.isArray(t.items)&&Array.isArray(t.fieldTasks))
  const find=id=>t.fieldTasks.find(r=>r.id===id)
  assert.equal(find(overdue.id).overdue,true);assert.equal(find(paused.id).category,'paused');assert.equal(find(review.id).category,'needs-review')
  assert.ok(find(taskB.id));assert.ok(find(taskC.id));assert.equal(find(taskB.id).yard.id,b.yard);assert.equal(t.fieldTaskCounts.paused,t.fieldTasks.filter(r=>r.category==='paused').length);assert.equal(t.fieldTaskCounts.overdue,t.fieldTasks.filter(r=>r.overdue).length);assert.equal(t.counts.needsReply,0)
 })
 await run('T02','替补不是负责人；撤权院任务、其它院及身份不泄露',async()=>{
  const d=await today(dual);assert.ok(d.fieldTasks.some(x=>x.id===overdue.id&&x.assignmentRole==='backup'))
  assert.ok(!d.fieldTasks.some(x=>x.yard.id===b.yard||x.yard.id===c.yard))
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(b.yard,manager.identity.id)
  const t=await today();assert.ok(!t.fieldTasks.some(x=>x.yard.id===b.yard))
  assert.ok(t.fieldTasks.some(x=>x.id===overdue.id))
  assert.equal((await req('/api/today',{s:manager,role:'owner'})).status,403)
 })
 await run('T03','委托无效时不能呈现可执行动作；只读资格提醒',async()=>{
  // Isolated qualification change while tasks retain original actual history.
  db.prepare("UPDATE mandate_versions SET effective_to='2026-11-28' WHERE id=?").run(c.mandate)
  const t=await today();const row=t.fieldTasks.find(x=>x.id===taskC.id)
  if(row){assert.equal(row.qualification,'needs-review');assert.equal(row.category,'qualification-review');assert.deepEqual(row.allowedActions,[])}
  assert.ok(!t.fieldTasks.some(x=>x.yard.id===c.yard&&x.qualification==='effective'))
 })
 await run('T04','真实问题工单读回准确且原问题不自动结；他院拒绝',async()=>{
  const d=ok(await post('/api/observation-drafts',a.mc,{pointId:a.p.id,source:'manual'})).draft
  const p=ok(await post('/api/attachments',a.mc,{pointId:a.p.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  pointIssue=ok(await post('/api/observations',a.mc,{pointId:a.p.id,draftId:d.id,result:'abnormal',note:'QA 实际异常',observedAt:now(),attachmentIds:[p.id]})).issue
  const prev=ok(await get('/api/issues/'+pointIssue.id,a.mc)).issue;assert.equal(prev.workOrder,null)
  work=ok(await post('/api/issues/'+pointIssue.id+'/to-work-order',a.mc,{responsibleId:manager.identity.id,scope:[{code:'work',description:'QA work'}]})).receipt.order
  const r=ok(await get('/api/issues/'+pointIssue.id,a.oc)).issue;assert.equal(r.orderId,work.id);assert.equal(r.workOrder.id,work.id);assert.equal(r.status,pointIssue.status)
  deny(await get('/api/issues/'+pointIssue.id,ctx(other,b.yard,'owner')))
  const base='/api/work-orders/'+work.id,scope=work.scope,act=async(path,body,c=a.mc)=>ok(await post(base+'/'+path,c,{expectedVersion:ok(await get(base,a.mc)).order.version,...body}))
  const q=(await act('quotes',{scope,lines:[{category:'labor',description:'QA 无费用',amountMinor:0}],expiresAt:new Date(Date.now()+86400000).toISOString(),reason:'QA 零费用明确确认'})).receipt
  await act('quotes/'+q.quoteId+'/submit',{revision:q.revision});await act('quotes/'+q.quoteId+'/decide',{revision:q.revision,decision:'approved'},a.oc);await act('start',{scope})
  const v=ok(await get(base,a.mc)).order.version,draft=ok(await post(base+'/evidence/drafts',a.mc,{kind:'completion',title:'QA 完工凭证',expectedVersion:v})).draft
  const file=ok(await post(base+'/evidence-upload/'+draft.id,a.mc,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  const proof=ok(await post(base+'/evidence-finalize/'+draft.id,a.mc,{attachmentId:file.id,expectedVersion:v})).receipt.attachmentId
  const comp=(await act('complete',{scope,summary:'QA 完工',evidenceRefs:[proof],noFee:true})).receipt
  await act('review',{completionRevision:comp.completionRevision,decision:'accepted'},a.oc);await act('close',{})
  const end=ok(await get('/api/issues/'+pointIssue.id,a.oc)).issue;assert.equal(end.workOrder.status,'closed');assert.equal(end.status,pointIssue.status)
 })
}finally{await app.close();globalThis.Date=RealDate}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual synthetic loopback cross-yard task and issue projection'}))
process.exitCode=failed?1:0
