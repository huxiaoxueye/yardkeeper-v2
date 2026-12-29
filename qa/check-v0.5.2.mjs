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

let closedOrder,reqBody,replayBody,raw,photoID,oldReport,originalObservation
async function makeClosed(){
 const d=ok(await post('/api/observation-drafts',a.mc,{pointId:a.p.id,source:'manual'})).draft
 const p=ok(await post('/api/attachments',a.mc,{pointId:a.p.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
 const fact=ok(await post('/api/observations',a.mc,{pointId:a.p.id,draftId:d.id,result:'abnormal',note:'QA 真实问题',observedAt:now(),attachmentIds:[p.id]}));const issue=fact.issue;originalObservation=fact.observation
 const w=ok(await post('/api/issues/'+issue.id+'/to-work-order',a.mc,{responsibleId:manager.identity.id,scope:[{code:'work',description:'QA work'}]})).receipt.order
 const base='/api/work-orders/'+w.id,scope=w.scope,act=async(path,body,c=a.mc)=>ok(await post(base+'/'+path,c,{expectedVersion:ok(await get(base,a.mc)).order.version,...body}))
 const q=(await act('quotes',{scope,lines:[{category:'labor',description:'QA 无费用',amountMinor:0}],expiresAt:new Date(Date.now()+86400000).toISOString(),reason:'QA 零费用'})).receipt
 await act('quotes/'+q.quoteId+'/submit',{revision:q.revision});await act('quotes/'+q.quoteId+'/decide',{revision:q.revision,decision:'approved'},a.oc);await act('start',{scope})
 const v=ok(await get(base,a.mc)).order.version,draft=ok(await post(base+'/evidence/drafts',a.mc,{kind:'completion',title:'QA 完工凭证',expectedVersion:v})).draft
 const file=ok(await post(base+'/evidence-upload/'+draft.id,a.mc,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
 const proof=ok(await post(base+'/evidence-finalize/'+draft.id,a.mc,{attachmentId:file.id,expectedVersion:v})).receipt.attachmentId
 const comp=(await act('complete',{scope,summary:'QA 完工',evidenceRefs:[proof],noFee:true})).receipt
 await act('review',{completionRevision:comp.completionRevision,decision:'accepted'},a.oc)
 return {issue,w,proof,act,base}
}
const resolve=(body={},c=a.mc)=>post('/api/issues/'+pointIssue.id+'/resolve',c,{...reqBody,...body})
try{
 await run('R521','实际问题工单未关闭不可结案；关闭后问题仍open，旧报告未结',async()=>{
  a=await ctxY('QA 结案院',owner);b=await ctxY('QA 独立院',other)
  const r=await makeClosed();pointIssue=r.issue;photoID=r.proof
  raw=db.prepare('SELECT * FROM issues WHERE id=?').get(pointIssue.id)
  const read=ok(await get(r.base,a.mc)).order;reqBody={orderId:r.w.id,expectedIssueVersion:pointIssue.version,expectedOrderVersion:read.version,reason:'QA 核实原因',confirm:true}
  deny(await resolve(),409);closedOrder=(await r.act('close',{})).receipt.order;reqBody.expectedOrderVersion=closedOrder.version
  const issued=ok(await get('/api/issues/'+pointIssue.id,a.oc)).issue;assert.equal(issued.status,'open')
  deny(await get('/api/issues/'+pointIssue.id+'/resolution',a.oc),404)
  const p=ok(await post('/api/reports/preview',a.mc,{month:day().slice(0,7)})).report;assert.equal(p.content.counts.openIssuesSnapshot,1)
  oldReport=ok(await post('/api/reports/'+p.id+'/publish',a.mc,{expectedDigest:p.contentDigest,confirm:true})).report
 })
 await run('R522','非指定人、业主本人、错误院、版本不同和缺明确理由/确认不能结案',async()=>{
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,a.yard,'manager')
  deny(await resolve({},ctx(dual,a.yard,'manager')));deny(await resolve({},a.oc));deny(await resolve({},b.mc))
  deny(await resolve({expectedOrderVersion:closedOrder.version-1}),409);deny(await resolve({expectedIssueVersion:999}),409)
  deny(await resolve({reason:''}));deny(await resolve({confirm:false}));assert.equal(db.prepare('SELECT count(*) n FROM issue_resolutions').get().n,0)
 })
 await run('R523','坏原件阻止结案、恢复原合成字节后指定管家一次明确结案',async()=>{
  const original=db.prepare('SELECT o.* FROM attachments a JOIN attachment_originals o ON o.storage_key=a.storage_key WHERE a.id=?').get(photoID)
  assert.ok(original)
  const col=Object.keys(original).find(k=>original[k] instanceof Uint8Array);assert.ok(col)
  db.prepare('UPDATE attachment_originals SET '+col+'=? WHERE storage_key=?').run(Buffer.from('QA坏字节'),original.storage_key)
  deny(await resolve(),409)
  db.prepare('UPDATE attachment_originals SET '+col+'=? WHERE storage_key=?').run(original[col],original.storage_key)
  replayBody={clientRequestId:randomUUID()}
  const first=ok(await resolve(replayBody),201);assert.equal(first.resolution.status,'resolved');assert.equal(first.resolution.orderId,closedOrder.id)
  const again=ok(await resolve(replayBody),200);assert.equal(again.replayed,true);assert.deepEqual(again.resolution,first.resolution)
  deny(await resolve(),409);assert.deepEqual(db.prepare('SELECT * FROM issues WHERE id=?').get(pointIssue.id),raw)
  assert.equal(ok(await get('/api/issues/'+pointIssue.id,a.oc)).issue.status,'resolved')
  assert.equal(ok(await get('/api/issues/'+pointIssue.id+'/resolution',a.oc)).resolution.id,first.resolution.id)
  assert.equal(db.prepare('SELECT count(*) n FROM issue_resolutions').get().n,1)
 })

 await run('R525','取消工单不能视为问题解决，结案后来源与进展不能暗改',async()=>{
  const d=ok(await post('/api/observation-drafts',a.mc,{pointId:a.p.id,source:'manual'})).draft
  const p=ok(await post('/api/attachments',a.mc,{pointId:a.p.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  const i=ok(await post('/api/observations',a.mc,{pointId:a.p.id,draftId:d.id,result:'abnormal',note:'QA 取消反例',observedAt:now(),attachmentIds:[p.id]})).issue
  const w=ok(await post('/api/issues/'+i.id+'/to-work-order',a.mc,{responsibleId:manager.identity.id,scope:[{code:'work',description:'QA work'}]})).receipt.order
  const r=ok(await post('/api/work-orders/'+w.id+'/cancel',a.mc,{expectedVersion:w.version,reason:'QA 取消'})).receipt.order
  assert.equal(r.state,'cancelled');deny(await post('/api/issues/'+i.id+'/resolve',a.mc,{orderId:w.id,expectedIssueVersion:i.version,expectedOrderVersion:r.version,reason:'QA 不应结案',confirm:true}),409)
  assert.equal(ok(await get('/api/issues/'+i.id,a.oc)).issue.status,'open')
  const draft=ok(await post('/api/observation-drafts',a.mc,{pointId:a.p.id,source:'manual'})).draft
  deny(await post('/api/issues/'+pointIssue.id+'/progress',a.mc,{draftId:draft.id,text:'QA 已结案不可改',attachmentIds:[],expectedVersion:pointIssue.version}),409)
  deny(await post('/api/observations/'+originalObservation.id+'/correct',a.mc,{reason:'QA 不允许覆盖已结案来源',expectedVersion:originalObservation.version}),409)
  assert.deepEqual(db.prepare('SELECT * FROM issues WHERE id=?').get(pointIssue.id),raw)
 })
 await run('R524','新月报未结下降、旧发布不改、风险投影及撤权后重放拒绝',async()=>{
  const p=ok(await post('/api/reports/preview',a.mc,{month:day().slice(0,7)})).report;assert.equal(p.content.counts.openIssuesSnapshot,1);assert.ok(!p.content.sources.some(z=>z.type==='issue'&&z.entityId===pointIssue.id&&z.state==='open'))
  assert.deepEqual(ok(await get('/api/reports/'+oldReport.id,a.oc)).report,oldReport)
  const home=ok(await get('/api/home',a.oc));assert.ok(!home.risks.some(x=>x.id===pointIssue.id||x.issueId===pointIssue.id))
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(a.yard,manager.identity.id)
  deny(await resolve(replayBody));deny(await get('/api/issues/'+pointIssue.id+'/resolution',a.mc))
 })
}finally{await app.close();globalThis.Date=RealDate}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual local synthetic issue resolution authority and original evidence'}))
process.exitCode=failed?1:0
