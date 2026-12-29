import {intentCases} from './intent-cases.mjs'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../backend/server.mjs'
// Synthetic-only process clock. No system clock or production data changes.
const RealDate=Date
let instant=RealDate.parse('2030-09-30T15:40:00Z')
globalThis.Date=class extends RealDate{
 constructor(...args){super(...(args.length?args:[instant]))}
 static now(){return instant}
}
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

const scope=[{code:'clean',description:'QA 清洁'}],expanded=[...scope,{code:'replace',description:'QA 更换'}]
const lines=[{category:'labor',description:'QA 人工',amountMinor:18000}],extra=[...lines,{category:'material',description:'QA 材料',amountMinor:5000}]
const owner2=await login('demo-owner-third')
let yard,mc,oc,point,issue,proof,order,q1,q2,approvedVersion,approvalKey
const getD=async(id=order.id,c=mc)=>ok(await get('/api/work-orders/'+id,c))
const act=async(path,body={},c=mc,id=order.id)=>post('/api/work-orders/'+id+'/'+path,c,{expectedVersion:(await getD(id,c)).order.version,...body})
const qpath=(q,cmd)=>'quotes/'+q.quoteId+'/'+cmd
async function setup(frequency='共2次',feeLimitMinor=40000,review){
 const yard=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name:'QA 财务独立样本',ownerId:owner.identity.id})).yard.id
 const mc=ctx(manager,yard,'manager'),oc=ctx(owner,yard,'owner')
 const z=ok(await post('/api/zones',mc,{name:'QA 分区'})).zone
 const point=ok(await post('/api/points',mc,{zoneId:z.id,name:'QA 点位',type:'garden',shortNo:'QA-1'})).point
 const h=ok(await post('/api/handover',mc,{custodyDeclaration:'listed',custodyReason:'',custody:[{pointId:point.id,kind:'key',reference:'KEY-1',unit:'把',status:'verified',amount:'2',reason:'',custodianId:manager.identity.id}],photos:[{pointId:point.id,sha256:digest,mimeType:'image/png',base64:bytes.toString('base64'),captureSource:'unknown'}],items:[{pointId:point.id,kind:'normal',note:''}]})).version
 ok(await transition('handover',h.id,'submit',mc,{expectedEvidenceIds:h.evidence.map(x=>x.id)}));ok(await transition('handover',h.id,'confirm',oc,{expectedEvidenceIds:h.evidence.map(x=>x.id)}))
 const draft=async()=>ok(await post('/api/mandates',mc,{effectiveFrom:day(-1),effectiveTo:day(review?1:0),items:[{pointId:point.id,serviceCode:'clean',scopeDescription:scope[0].description,pricingKind:'included',frequency,feeLimitMinor,acceptanceMode:'owner'},{pointId:point.id,serviceCode:'visit',scopeDescription:'合成巡查',pricingKind:'included',frequency:'每日一次',feeLimitMinor:0,acceptanceMode:'manager'}]})).version

 const m=await draft()
 ok(await transition('mandates',m.id,'submit',mc));ok(await transition('mandates',m.id,'confirm',oc));ok(await post('/api/onboarding/activate',mc))
 return {yard,mc,oc,point,h,m}
}
async function source(c=mc,p=point){
 const d=ok(await post('/api/observation-drafts',c,{pointId:p.id,source:'manual'})).draft
 const a=ok(await post('/api/attachments',c,{pointId:p.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
 const o=ok(await post('/api/observations',c,{pointId:p.id,draftId:d.id,result:'abnormal',note:'QA 实际合成问题',observedAt:now(),attachmentIds:[a.id]}))
 return {issue:o.issue,photo:a}
}
async function make(i,c=mc){return ok(await post('/api/issues/'+i.id+'/to-work-order',c,{responsibleId:manager.identity.id,scope})).receipt.order}
async function evidence(kind,id=order.id,c=mc){
 const expectedVersion=(await getD(id,c)).order.version
 const d=ok(await post('/api/work-orders/'+id+'/evidence/drafts',c,{kind,title:'QA '+kind,expectedVersion})).draft
 const a=ok(await post('/api/work-orders/'+id+'/evidence-upload/'+d.id,c,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
 return ok(await post('/api/work-orders/'+id+'/evidence-finalize/'+d.id,c,{attachmentId:a.id,expectedVersion})).receipt.attachmentId
}
const quote=async(sc=scope,l=lines,expiresAt=new Date(Date.now()+86400000).toISOString(),id=order.id)=>{
 const q=ok(await act('quotes',{scope:sc,lines:l,expiresAt,reason:'QA 报价'},mc,id)).receipt
 ok(await act(qpath(q,'submit'),{revision:q.revision},mc,id));return q
}
const url='/api/mandate-lifecycle',impact=url+'/impact'
function snapshot(){
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
 return tables.map(({name})=>[name,sha(JSON.stringify(db.prepare('SELECT * FROM "'+name+'"').all()))])
}
const read=async(c,path=impact)=>ok(await get(path,c),200)
try{
 const x=await setup(),y=await setup('共2次',40000,true)
 ;({yard,mc,oc,point}=x)
 const draft=(await post('/api/onboarding',{s:manager,role:'manager'},{name:'合成空院',ownerId:owner.identity.id})).data.yard
 const empty=ctx(owner,draft.id,'owner')
 const createTask=async(c,p,dates)=>{
  const cfg=ok(await post('/api/configs',c,{pointId:p.id,serviceCode:'visit',frequency:'daily',photoRule:'none',problemOptions:[],assigneeId:manager.identity.id,enabled:true})).config
  const plan=ok(await post('/api/plans/preview',c,{configId:cfg.id,dates,time:'23:55'})).preview
  return ok(await post('/api/plans/'+plan.id+'/publish',c,{})).occurrences
 }
 await createTask(mc,point,[day()])
 await createTask(y.mc,y.point,[day(),day(1)])
 const request=ok(await post('/api/requests',oc,{title:'合成待回复',description:'独立事项'})).request
 await run('LC01','指定双方、无委托、跨院和预览日期',async()=>{
  const a=await read(mc,url),b=await read(oc,url)
  assert.deepEqual(a.version,b.version);assert.equal(a.version.id,x.m.id);assert.equal(b.status,'last-day')
  assert.equal(a.version.confirmedBy,owner.identity.id);assert.equal(a.version.items.length,2)
  assert.equal((await read(empty,url)).daysToEnd,null)
  const r=await read(y.oc,impact+'?date=2030-10-01')
  assert.equal(r.daysToEnd,1);assert.deepEqual(r.impact.occurrences.map(t=>t.group),['before-cutoff','future'])
  assert.equal(r.impact.requests.length,0);assert.ok(!JSON.stringify(r).includes(x.h.id))
  assert.equal((await read(oc)).impact.requests[0].id,request.id)
  for(const query of ['?date=2030-09-31','?date=2030-09-29','?date=2030-09-30&date=2030-10-01','?yardId='+y.yard])deny(await get(impact+query,mc),400)
  deny(await post(url,mc),405);deny(await post(impact,oc),405)
 })
 for(const role of ['manager','owner'])db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,yard,role)
 await run('LC02','同院非指定双角色、过期成员和未登录均不可读',async()=>{
  for(const role of ['manager','owner']){
   const unappointed=ctx(dual,yard,role)
   deny(await get(url,unappointed),403);deny(await get(impact,unappointed),403)
   assert.equal(ok(await get('/api/home',unappointed)).mandateSummary,null)
  }
  deny(await get(url,{}),401)
  db.prepare("UPDATE memberships SET expires_at=? WHERE identity_id=? AND yard_id=? AND role='owner'").run(now(),owner.identity.id,y.yard)
  deny(await get(impact,y.oc),403)
  assert.equal((await read(y.mc,url)).status,'check')
  assert.equal((await read(y.mc)).impact.occurrences[1].group,'check')
  db.prepare("UPDATE memberships SET expires_at=NULL WHERE identity_id=? AND yard_id=? AND role='owner'").run(owner.identity.id,y.yard)
 })
 async function work(contract=false){
  const w=await make((await source()).issue)
  if(contract){
   const [grant]= (await getD(w.id)).grants
   ok(await act('dispatch-contract',{grantId:grant.id,limitMinor:18000,scope},mc,w.id))
  }else{
   const q=await quote(scope,lines,undefined,w.id)
   ok(await act(qpath(q,'decide'),{revision:q.revision,decision:'approved'},oc,w.id))
  }
  ok(await act('start',{scope},mc,w.id))
  const expense=await evidence('expense',w.id),completion=await evidence('completion',w.id)
  return {id:w.id,expense,complete:()=>act('complete',{scope,summary:'合成完工',evidenceRefs:[completion],noFee:false},mc,w.id)}
 }
 const included=await work(true),extraWork=await work(),old=await work(),book=await work()
 instant+=60000
 const spend=(w,key,n)=>act('expenses',{expenseKey:key,category:'labor',scopeCode:'clean',amountMinor:n,evidenceRef:w.expense,incurredAt:now()},mc,w.id)
 for(const w of [book,old]){
  ok(await spend(w,'first',16000))
  const done=ok(await w.complete()).receipt
  ok(await act('review',{completionRevision:done.completionRevision,decision:'accepted'},oc,w.id))
  w.rec={actualTotalMinor:16000,evidenceRef:await evidence('reconciliation',w.id)}
 }
 const rec=ok(await act('reconcile',book.rec,mc,book.id)).receipt
 const pending=await make((await source()).issue)
 await quote(scope,extra,undefined,pending.id)
 await intentCases({run,mc,oc,y,dual,ctx,login,get,post,ok,deny,day,snapshot,db,advance:n=>{instant+=n}})

 await run('MI-NEW01','未提交最新修订不泄露摘要、事件、理由、版本或编号给对方',async()=>{
  const path='/api/mandate-intents',readIntent=async c=>ok(await get(path,c)),send=async(c,b)=>ok(await post(path,c,b))
  const base=(await readIntent(y.mc)).base,proposal={kind:'terminate',effectiveDate:day(1),endDate:null,reason:'QA 已提交原内容',items:[],handback:'QA 原交还事项',unresolved:'QA 原未结事项'}
  const make=(r,action,f={})=>({id:r.id,revision:r.revision,version:r.version,digest:r.digest,baseDigest:base.digest,action,...f})
  const draft=await send(y.mc,{action:'create',baseDigest:base.digest,proposal})
  assert.ok(!(await readIntent(y.oc)).intents.some(x=>x.id===draft.id))
  const sent=await send(y.mc,make(draft,'submit',{acknowledged:true}))
  const ret=await send(y.oc,make(sent,'return',{reason:'QA 重新核对'}))
  const old=(await readIntent(y.oc)).intents.find(x=>x.id===draft.id)
  const revised=await send(y.mc,make(ret,'revise',{proposal:{...proposal,reason:'QA 尚未提交的私有修订'}}))
  const visible=(await readIntent(y.oc)).intents.find(x=>x.id===draft.id)
  assert.deepEqual(visible,old);assert.ok(!JSON.stringify(visible).includes(revised.digest));assert.ok(!JSON.stringify(visible).includes('QA 尚未提交的私有修订'))
  deny(await post(path,y.oc,make(revised,'review',{acknowledged:true})),403)
  const next=await send(y.mc,make(revised,'submit',{acknowledged:true}));const seen=await send(y.oc,make(next,'review',{acknowledged:true}))
  assert.equal(seen.state,'reviewed')
  const reread=(await readIntent(y.oc)).intents.find(x=>x.id===draft.id)
  assert.equal(reread.revisions.length,2);assert.equal(reread.revisions[0].requiresSeparateSignature,true)
  assert.equal(reread.revisions[0].proposal.reason,'QA 尚未提交的私有修订')
 })

 await run('LC03','最后有效秒仍可执行，未结、待审报价与交接原件计数，所有表不变',async()=>{
  instant=RealDate.parse('2030-09-30T15:59:59Z')
  const before=snapshot()
  for(const w of [included,extraWork])assert.ok((await getD(w.id)).allowedActions.includes('complete'))
  assert.ok((await getD(old.id)).allowedActions.includes('reconcile'))
  const a=await read(mc),b=await read(oc)
  assert.equal(a.daysToEnd,0);assert.equal(a.authorizationEffective,true)
  assert.equal(a.impact.handovers[0].custody[0].amount,'2');assert.equal(a.impact.handovers[0].photos,1)
  assert.ok(a.impact.labels.length>0);assert.equal(b.impact.labels,null)
  assert.equal(a.impact.orders.find(x=>x.id===pending.id).quotes[0].totalMinor,23000)
  assert.equal(a.impact.orders.find(x=>x.id===included.id).usage[0].usedCount,1)
  assert.equal(a.impact.orders.find(x=>x.id===old.id).history[0].limitMinor,18000)
  assert.ok(!JSON.stringify(a).includes(digest))
  for(const {code} of db.prepare('SELECT code FROM scan_codes WHERE yard_id=?').all(yard))assert.ok(!JSON.stringify(a).includes(code))
  assert.deepEqual(snapshot(),before)
 })
 instant=RealDate.parse('2030-09-30T16:00:00Z')
 await run('LC04','北京零点届满，旧单可读，完工、核账和结清均按原许可拒绝',async()=>{
  const a=await read(mc)
  assert.equal(a.daysToEnd,-1);assert.equal(a.status,'expired');assert.equal(a.authorizationEffective,false)
  assert.equal(a.impact.occurrences[0].group,'review');assert.equal(a.impact.occurrences[0].state,'review-pending');assert.equal(a.impact.occurrences[0].linked,true)
  assert.equal(a.impact.requests[0].id,request.id)
  for(const w of [included,extraWork]){
   const d=await getD(w.id)
   assert.equal(d.order.state,'in-progress');assert.ok(!d.allowedActions.includes('complete'))
   deny(await w.complete(),404)
  }
  assert.ok(!(await getD(old.id)).allowedActions.includes('reconcile'))
  deny(await act('reconcile',old.rec,mc,old.id),404)
  assert.ok(!(await getD(book.id,oc)).allowedActions.includes('confirm-settlement'))
  deny(await act('settle',{reconciliationId:rec.reconciliationId},oc,book.id),404)
  const b=(await read(oc)).impact.orders.find(x=>x.id===book.id)
  assert.equal(b.authorization.reservedMinor,2000);assert.equal(b.actualMinor,16000)
  assert.equal(b.accounts[0].confirmedAt,null);assert.equal(b.financePending,true)
  assert.equal((await read(y.oc,url)).authorizationEffective,true)
 })
 await run('LC05','到期后未核准实支单列，重复读取不改变余额和凭据',async()=>{
  ok(await spend(included,'after',1000))
  const before=snapshot()
  const a=await read(oc),o=a.impact.orders.find(r=>r.id===included.id)
  assert.equal(o.expenses.length,1);assert.equal(o.actualMinor,1000);assert.equal(o.unapprovedMinor,1000)
  assert.equal(o.authorization.reservedMinor,18000)
  assert.deepEqual(a,await read(oc));assert.deepEqual(snapshot(),before)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 })

 await run('LC06','只读台账与原有任务、问题、工单、交接、请求查询实际可见范围及版本一致',async()=>{
  const before=snapshot()
  for(const c of [mc,oc,y.mc,y.oc]){
   const ledger=await read(c),i=ledger.impact
   const list=ok(await get('/api/work-orders',c)).orders
   assert.deepEqual(new Set(i.orders.map(o=>o.id)),new Set(list.map(o=>o.id)))
   for(const o of i.orders){
    const d=await getD(o.id,c);assert.equal(o.version,d.order.version);assert.equal(o.finance,d.order.finance);assert.deepEqual(o.authorization,d.order.authorization)
    assert.equal(o.expenses.length,d.expenses.length);assert.equal(o.quotes.length,d.quotes.length);assert.equal(o.actualMinor,o.expenses.length?d.order.actualMinor:null)
   }
   const tasks=ok(await get('/api/tasks',c)).occurrences;assert.deepEqual(new Set(i.occurrences.map(t=>t.id)),new Set(tasks.map(t=>t.id)))
   for(const t of i.occurrences){const old=tasks.find(x=>x.id===t.id);assert.equal(t.version,old.version);assert.equal(t.state,old.state);assert.equal(t.slot,old.slot)}
   const plans=ok(await get('/api/plans',c));assert.deepEqual(new Set(plans.occurrences.map(x=>x.id)),new Set(i.occurrences.map(x=>x.id)))
   const p=c.yard===yard?point:y.point
   const issues=ok(await get('/api/issues?pointId='+p.id,c)).issues;assert.deepEqual(new Set(i.issues.map(x=>x.id)),new Set(issues.filter(x=>x.status!=='resolved').map(x=>x.id)))
   const handovers=ok(await get('/api/handover',c)).versions
   assert.deepEqual(new Set(i.handovers.map(x=>x.id)),new Set(handovers.map(x=>x.id)))
   for(const h of i.handovers)assert.equal(h.photos,handovers.find(z=>z.id===h.id).evidence.length)
   assert.deepEqual(new Set(i.requests.map(x=>x.id)),new Set(ok(await get('/api/requests',c)).requests.filter(x=>['awaiting-reply','accepted','reschedule-proposed'].includes(x.status)).map(x=>x.id)))
  }
  assert.deepEqual(snapshot(),before)
 })
 await run('LC08','未完工及取消无需结算均不推定零费用',async()=>{
  const w=await make((await source(y.mc,y.point)).issue,y.mc)
  const current=async()=> (await read(y.oc)).impact.orders.find(o=>o.id===w.id)
  const pending=await current()
  assert.equal(pending.actualMinor,null);assert.equal(pending.unapprovedMinor,null)
  ok(await act('cancel',{reason:'QA 尚未开工取消'},y.mc,w.id))
  const cancelled=await current()
  assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.finance,'not-required')
  assert.equal(cancelled.actualMinor,null);assert.equal(cancelled.unapprovedMinor,null)
 })
 await run('LC07','明确免费完工及业主验收关闭时实支零口径（不等同未知）',async()=>{
  const xmc=mc,xoc=oc,xpoint=point;mc=y.mc;oc=y.oc;point=y.point
  try{
   const w=await make((await source()).issue),q=await quote(scope,[{category:'labor',description:'QA 明确零费',amountMinor:0}],undefined,w.id)
   ok(await act(qpath(q,'decide'),{revision:q.revision,decision:'approved'},oc,w.id));ok(await act('start',{scope},mc,w.id))
   const completion=await evidence('completion',w.id)
   const co=ok(await act('complete',{scope,summary:'QA 零费用已核',evidenceRefs:[completion],noFee:true},mc,w.id)).receipt
   const pending=(await read(oc)).impact.orders.find(o=>o.id===w.id)
   assert.equal(pending.actualMinor,null);assert.equal(pending.unapprovedMinor,null)
   ok(await act('review',{completionRevision:co.completionRevision,decision:'accepted'},oc,w.id))
   const accepted=(await read(mc)).impact.orders.find(o=>o.id===w.id)
   assert.equal(accepted.actualMinor,0);assert.equal(accepted.unapprovedMinor,0)
   ok(await act('close',{},mc,w.id))
   const old=(await getD(w.id,oc)).order,ledger=(await read(oc)).impact.orders.find(o=>o.id===w.id)
   assert.equal(old.actualMinor,0);assert.equal(old.finance,'not-required');assert.equal(ledger.group,'history')
   assert.equal(ledger.unapprovedMinor,0)
   assert.equal(ledger.actualMinor,0,'explicit zero confirmed by real noFee closed order must not look unknown')
  }finally{mc=xmc;oc=xoc;point=xpoint}
 })
}finally{globalThis.Date=RealDate;await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length}}))
process.exitCode=failed?1:0
