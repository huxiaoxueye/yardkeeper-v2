import {supported,enabled} from './private-preview.mjs'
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
 const h=ok(await post('/api/handover',mc,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:point.id,kind:'normal',note:''}]})).version
 ok(await transition('handover',h.id,'submit',mc));ok(await transition('handover',h.id,'confirm',oc))
 const draft=async(options={})=>ok(await post('/api/mandates',mc,{...options,effectiveFrom:day(-1),effectiveTo:day(180),items:[{pointId:point.id,serviceCode:'clean',scopeDescription:scope[0].description,pricingKind:'included',frequency,feeLimitMinor,acceptanceMode:'owner'}]})).version
 if(review)return review({mc,oc,point,draft})
 const m=await draft()
 ok(await transition('mandates',m.id,'submit',mc));ok(await transition('mandates',m.id,'confirm',oc));ok(await post('/api/onboarding/activate',mc))
 return {yard,mc,oc,point}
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
try{
 for(const [n,label] of [...'日一二三四五六'].entries()){
  const frequency='每周'+label
  await run('WD-'+n,frequency+' 同版签认、并发发布、暂停恢复、严格改期',()=>setup(frequency,40000,async({mc,oc,point,draft})=>{
   const legacy=await draft()
   deny(await transition('mandates',legacy.id,'submit',mc,{weekdayDigest:'x',archiveUnrecognized:true}),409)
   const options={weekdayPolicy:'shanghai-weekday-v1'}
   await draft(options)
   const read=()=>get('/api/mandates',mc).then(x=>ok(x).frequencyReviews[0])
   const old=await read(),v=await draft(options),r=await read()
   assert.equal(r.items[0].weekday,n||7);assert.equal(r.items[0].countLimit,null)
   const ack={weekdayDigest:r.weekdayDigest},submit=body=>transition('mandates',v.id,'submit',mc,body)
   deny(await submit({}),409);deny(await submit({weekdayDigest:old.weekdayDigest}),409)
   const receipt={...ack,clientRequestId:randomUUID()}
   ok(await submit(receipt));assert.equal(ok(await submit(receipt)).replayed,true)
   deny(await submit({...receipt,weekdayDigest:'stale'}),409)
   deny(await transition('mandates',v.id,'confirm',oc,{weekdayDigest:'stale'}),409)
   deny(await transition('mandates',v.id,'confirm',oc,{archiveUnrecognized:true}),409)
   if(!n){
    db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,'owner')").run(manager.identity.id,mc.yard)
    deny(await transition('mandates',v.id,'confirm',ctx(manager,mc.yard,'owner'),ack),403)
   }
   const confirm=()=>transition('mandates',v.id,'confirm',oc,receipt)
   ok(await confirm());assert.equal(ok(await confirm()).replayed,true)
   assert.deepEqual(ok(await get('/api/configs',mc)).eligibleServices,[])
   ok(await post('/api/onboarding/activate',mc))
   assert.equal(ok(await get('/api/configs',mc)).eligibleServices[0].planningEligible,true)
   deny(await post('/api/mandates',mc,{...options,items:v.items,effectiveFrom:v.effectiveFrom,effectiveTo:v.effectiveTo}),409)
   const body={pointId:point.id,serviceCode:'clean',photoRule:'required-on-abnormal',problemOptions:['异常'],assigneeId:manager.identity.id,enabled:true}
   deny(await post('/api/configs',mc,{...body,frequency:'daily'}),409)
   const configId=ok(await post('/api/configs',mc,body)).config.id
   let k=8
   while(new Date(day(k)+'T00:00:00Z').getUTCDay()!==n||day(k).slice(0,7)===day(k+7).slice(0,7))k++
   const preview=i=>post('/api/plans/preview',mc,{configId,dates:[day(i)],time:'00:01'})
   deny(await preview(k+1),409);deny(await preview(k+182),409)
   const path='/api/plans/'+ok(await preview(k)).preview.id+'/'
   const results=await Promise.all([post(path+'publish',mc),post(path+'publish',mc)])
   assert.deepEqual(results.map(x=>x.status).sort(),[201,409])
   const task=ok(results.find(x=>x.status===201)).occurrences[0]
   for(const op of ['pause','resume']){
    const {previewToken}=ok(await get(path+op+'-preview',mc))
    ok(await post(path+op,mc,{reason:'QA 核对',previewToken}))
   }
   const move=i=>post('/api/tasks/'+task.id+'/reschedule',mc,{reason:'QA 调整',date:day(i),time:'10:00',expectedVersion:task.version+2})
   deny(await move(k+1),409);deny(await move(k+182),409)
   assert.equal(ok(await move(k+7)).occurrence.originSlot,task.slot)
   assert.deepEqual((await getD((await make((await source(mc,point)).issue,mc)).id,mc)).grants,[])
   db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND role='owner' AND identity_id=?").run(mc.yard,owner.identity.id)
   deny(await confirm(),403);deny(await preview(k+14),409)
   assert.equal(db.prepare("SELECT count(*) AS n FROM v02_events WHERE object_id=? AND reason=?").get(v.id,r.weekdayDigest).n,3)
  }))
 }
 for(const [i,frequency] of ['每周三','每周一次','共2次'].entries()){
  await run('F-0'+(i+1),frequency+' 委托双方读回、排期及合同次数',()=>setup(frequency,40000,async({mc,oc,point,draft})=>{
   const read=async(c,id)=>{
    const data=ok(await get('/api/mandates',c))
    const v=data.versions.find(x=>x.id===id),r=data.frequencyReviews.find(x=>x.versionId===id)
    assert.equal(r.yardId,mc.yard);assert.equal(v.items[0].frequency,frequency)
    assert.equal(r.items[0].planningEligible,i===1);assert.equal(r.items[0].countLimit,i===2?2:null)
    assert.equal(r.items[0].archiveOnly,i===0);assert.ok(r.items[0].reason)
    return v
   }
   const ack=i===0?{archiveUnrecognized:true}:{}
   let v=await draft(),returned
   assert.deepEqual(await read(mc,v.id),v)
   if(i===0){
    deny(await transition('mandates',v.id,'submit',mc),409)
    ok(await transition('mandates',v.id,'submit',mc,ack))
    assert.equal((await read(oc,v.id)).state,'submitted')
    deny(await transition('mandates',v.id,'confirm',oc),409)
    returned=ok(await transition('mandates',v.id,'return',oc,{reason:'请澄清固定星期'})).version
    deny(await post('/api/onboarding/activate',mc),409)
    assert.equal(ok(await get('/api/onboarding',mc)).onboarding.authorizationEffective,false)
    assert.deepEqual(ok(await get('/api/configs',mc)).eligibleServices,[])
    v=await draft()
   }
   ok(await transition('mandates',v.id,'submit',mc,ack))
   assert.equal((await read(oc,v.id)).state,'submitted')
   const signed=ok(await transition('mandates',v.id,'confirm',oc,ack)).version
   ok(await post('/api/onboarding/activate',mc))
   const config=ok(await get('/api/configs',mc)).eligibleServices[0]
   assert.equal(config.planningEligible,i===1);assert.equal(config.cadence,i===1?'weekly':null)
   const res=await post('/api/configs',mc,{pointId:point.id,serviceCode:'clean',photoRule:'required-on-abnormal',problemOptions:['异常'],assigneeId:manager.identity.id,enabled:true})
   if(i===1)ok(res,201);else deny(res,409)
   let grantId='missing'
   for(let n=0;n<(i===2?3:1);n++){
    const w=await make((await source(mc,point)).issue,mc),d=await getD(w.id,mc)
    const valid=i===2&&n<2
    assert.equal(d.allowedActions.includes('dispatch-contract'),valid)
    assert.equal(d.grants.length,valid?1:0)
    if(valid){
     assert.equal(d.grants[0].remainingCount,2-n)
     grantId=d.grants[0].id
    }
    const result=await act('dispatch-contract',{grantId,limitMinor:100,scope},mc,w.id)
    if(valid)ok(result);else deny(result,i===2?409:404)
    assert.equal(!!(await getD(w.id,mc)).order.authorization,valid)
   }
   assert.deepEqual(await read(oc,v.id),signed)
   if(returned)assert.deepEqual(await read(oc,returned.id),returned)
  }))
 }
 await run('W-QA01','真实问题及私有字节，单问题只转单一次',async()=>{
  ;({yard,mc,oc,point}=await setup());({issue,photo:proof}=await source());order=await make(issue)
  assert.equal((await getD()).issue.id,issue.id)
  deny(await post('/api/issues/'+issue.id+'/to-work-order',mc,{responsibleId:manager.identity.id,scope}),409)
  const img=await get('/api/work-orders/'+order.id+'/evidence/'+proof.id+'/original',oc,{binary:true})
  assert.deepEqual(ok(img),bytes);assert.match(img.headers.get('cache-control'),/no-store/)
  deny(await get('/api/work-orders/'+order.id,ctx(other,'yard-b','owner')))
 })
 await run('W-QA02','未授权/询问与查看不能启动；非指定业主及自身角色不能代批',async()=>{
  q1=await quote();deny(await act('start',{scope}))
  const before=await getD()
  const asked=ok(await act(qpath(q1,'ask'),{question:'QA 请解释报价'},oc)).receipt
  assert.equal(asked.authorization,false);assert.equal((await getD()).order.authorization,null)
  ok(await act(qpath(q1,'reply'),{questionId:asked.questionId,answer:'QA 说明'}))
  assert.equal((await getD()).order.authorization,null)
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(owner2.identity.id,yard,'owner')
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(manager.identity.id,yard,'owner')
  for(const c of [ctx(owner2,yard,'owner'),ctx(manager,yard,'owner')]){
    assert.ok(!(await getD(order.id,c)).allowedActions.includes('decide-quote'))
    deny(await act(qpath(q1,'decide'),{revision:q1.revision,decision:'approved'},c))
  }
 })
 await run('W-QA03','同一业主两设备并行审批新提交号只一生效，历史原键不重写',async()=>{
  const device2=ctx(await login(owner.identity.id),yard,'owner')
  const v=(await getD(order.id,oc)).order.version,key=randomUUID(),key2=randomUUID(),p='/api/work-orders/'+order.id+'/'+qpath(q1,'decide'),payload={revision:q1.revision,decision:'approved',expectedVersion:v}
  const [a,b]=await Promise.all([post(p,oc,{...payload,clientRequestId:key}),post(p,device2,{...payload,clientRequestId:key2})])
  assert.equal([a,b].filter(r=>r.status<300).length,1);assert.equal([a,b].filter(r=>r.status===409).length,1)
  const d=await getD();assert.equal(d.order.authorization.limitMinor,18000)
  assert.equal(db.prepare('SELECT count(*) n FROM wo_decisions').get().n,1)
  const winner=a.status<300?a:b;assert.equal(winner.data.receipt.payment,false)
  const replay=ok(await post(p,device2,{...payload,clientRequestId:a.status<300?key:key2}));assert.equal(replay.replayed,true);assert.deepEqual(replay.receipt,winner.data.receipt)
  ok(await act('start',{scope}));q2=await quote(expanded,extra)
  deny(await act('start',{scope:expanded}))
  ok(await act(qpath(q2,'decide'),{revision:q2.revision,decision:'approved'},oc))
  assert.equal((await getD()).order.authorization.limitMinor,23000)
  deny(await act(qpath(q1,'decide'),{revision:q1.revision,decision:'approved'},oc))
  ok(await act('start',{scope:expanded}))
 })
 await run('W-QA04','真实21000实支同一唯一编号重试不重复；未核账2000占额保留',async()=>{
  for(const [code,category,minor,sc] of [['e1','labor',18000,'clean'],['e2','material',3000,'replace']]){
    const evidenceRef=await evidence('expense')
    const v=(await getD()).order.version,p='/api/work-orders/'+order.id+'/expenses'
    const body={expectedVersion:v,clientRequestId:randomUUID(),expenseKey:code,category,scopeCode:sc,amountMinor:minor,evidenceRef,incurredAt:now()}
    ok(await post(p,mc,body));assert.equal(ok(await post(p,mc,body)).replayed,true)
  }
  const d=await getD();assert.equal(d.order.actualMinor,21000);assert.equal(d.order.expenseCount,2);assert.equal(d.order.authorization.reservedMinor,2000)
 })
 await run('LC06','台账逐项保留改价和实支，不重复累计，不生成应付金额',async()=>{
  const snapshot=ok(await get('/api/mandate-lifecycle/impact',oc)).impact.orders.find(o=>o.id===order.id)
  assert.deepEqual(snapshot.quotes.map(q=>q.totalMinor),[18000,23000])
  assert.equal(snapshot.actualMinor,21000);assert.equal(snapshot.expenses.length,2)
  assert.equal(snapshot.authorization.reservedMinor,2000)
  assert.equal(snapshot.unapprovedMinor,0);assert.equal(snapshot.payableMinor,undefined)
 })
 await run('W-QA05','同点另一工单的证据不能代用；错误用途不能完工',async()=>{
  const src=await source(),w=await make(src.issue)
  const ref=src.photo.id
  deny(await act('complete',{scope:expanded,summary:'QA 错单',evidenceRefs:[ref],noFee:false}))
  deny(await get('/api/work-orders/'+order.id+'/evidence/'+ref+'/original',oc,{binary:false}))
  const ref2=await evidence('completion')
  const result=ok(await act('complete',{scope:expanded,summary:'QA 完工',evidenceRefs:[ref2],noFee:false})).receipt
  assert.notEqual((await getD()).order.quality,'accepted')
  ok(await act('review',{completionRevision:result.completionRevision,decision:'accepted'},oc))
  assert.equal((await getD()).order.quality,'accepted')
  deny(await act('close',{}))
 })
 await run('W-QA06','质量已确认仍可费用异议；双方分开核账核对才释放20',async()=>{
  ok(await act('dispute',{reason:'QA 费用核对'},oc));let d=await getD()
  assert.equal(d.order.quality,'accepted');assert.equal(d.order.finance,'disputed')
  const contested=ok(await get('/api/mandate-lifecycle/impact',mc)).impact.orders.find(o=>o.id===order.id)
  assert.equal(contested.disputes.length,1);assert.equal(contested.financePending,true)
  assert.equal(contested.finance,'disputed');assert.equal(contested.quality,'accepted')
  const ref=await evidence('reconciliation'),resolutionRef=await evidence('dispute-resolution')
  const rec=ok(await act('reconcile',{actualTotalMinor:21000,evidenceRef:ref,resolutionRef})).receipt
  assert.equal((await getD()).order.authorization.reservedMinor,2000)
  deny(await act('settle',{reconciliationId:rec.reconciliationId},mc))
  const result=ok(await act('settle',{reconciliationId:rec.reconciliationId},oc)).receipt
  assert.equal(result.payment,false);d=await getD();assert.equal(d.order.finance,'settled');assert.equal(d.order.authorization.releasedMinor,2000)
  ok(await act('close'));assert.equal((await getD()).order.state,'closed')
 })

 await run('LC07','旧工单结清记录、释放额与问题未结分别读取',async()=>{
  const impact=ok(await get('/api/mandate-lifecycle/impact',oc)).impact
  const closed=impact.orders.find(o=>o.id===order.id)
  assert.equal(closed.authorization.releasedMinor,2000);assert.equal(closed.authorization.reservedMinor,0)
  assert.equal(closed.group,'history');assert.equal(closed.financePending,false)
  assert.ok(closed.accounts.some(a=>a.totalMinor===21000&&a.confirmedAt))
  assert.ok(impact.issues.some(i=>i.id===closed.issueId))
 })
 await run('W-QA08','过期报价不可批准；过期草稿须主动放弃保留原件',async()=>{
  const src=await source(),w=await make(src.issue)
  const q=await quote(scope,lines,new Date(Date.now()+2500).toISOString(),w.id)
  await new Promise(r=>setTimeout(r,2700))
  let d=await getD(w.id,oc),offer=d.quotes.find(x=>x.id===q.quoteId)
  assert.equal(offer.decidable,false);deny(await act(qpath(q,'decide'),{revision:q.revision,decision:'approved'},oc,w.id))
  ok(await act(qpath(q,'expire'),{reason:'QA 已到期'},mc,w.id))
  const qNext=await quote(scope,lines,new Date(Date.now()+86400000).toISOString(),w.id)
  ok(await act(qpath(qNext,'decide'),{revision:qNext.revision,decision:'approved'},oc,w.id));ok(await act('start',{scope},mc,w.id))
  const v=(await getD(w.id)).order.version,p='/api/work-orders/'+w.id
  const draft=(ok(await post(p+'/evidence/drafts',mc,{kind:'progress',title:'QA stale',expectedVersion:v}))).draft
  const uploadBody={mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown',clientRequestId:randomUUID()}
  const upload=ok(await post(p+'/evidence-upload/'+draft.id,mc,uploadBody)).receipt
  await evidence('progress',w.id)
  const stale=ok(await get(p+'/evidence-drafts/'+draft.id,mc));assert.equal(stale.draft.canWrite,false);assert.deepEqual(stale.attachments,[])
  deny(await post(p+'/evidence-finalize/'+draft.id,mc,{attachmentId:upload.id,expectedVersion:v}))
  const abandoned=ok(await act('evidence-abandon/'+draft.id,{},mc,w.id));assert.equal(abandoned.receipt.originalsRetained,true)
  deny(await get(p+'/evidence/'+upload.id+'/original',oc))
 })
 if(supported)await run('PV04','工单证据只按本单核权，错单、通用入口、非本人和撤权拒绝',async()=>{
  const src=await source(),w=await make(src.issue),aid=await evidence('before',w.id)
  const path='/api/work-orders/'+w.id+'/evidence/'+aid
  deny(await get(path+'/preview',oc),404)
  await enabled(async()=>{
   const r=await get(path+'/preview',oc,{binary:true});assert.equal(sha(ok(r)),r.headers.get('x-preview-sha256'))
   assert.deepEqual(ok(await get(path+'/original',oc,{binary:true})),bytes)
   deny(await get('/api/attachments/'+aid+'/preview',mc))
   deny(await get('/api/work-orders/'+order.id+'/evidence/'+aid+'/preview',oc))
   deny(await get(path+'/preview',ctx(dual,yard,'manager')))
   const member=db.prepare("UPDATE memberships SET active=? WHERE yard_id=? AND identity_id=? AND role='owner'")
   member.run(0,yard,owner.identity.id)
   try{deny(await get(path+'/preview',oc),403)}finally{member.run(1,yard,owner.identity.id)}
  })
 })
 await run('W-QA07','授权未明确次数时禁止合同派工；停权后不能读取原图或新写',async()=>{
  const x=await setup('每日');const src=await source(x.mc,x.point),w=await make(src.issue,x.mc)
  const d=await getD(w.id,x.mc);assert.deepEqual(d.grants,[]);assert.ok(!d.allowedActions.includes('dispatch-contract'))
  deny(await act('dispatch-contract',{grantId:'QA nonexistent',limitMinor:0,scope},x.mc,w.id))
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(yard,manager.identity.id)
  deny(await get('/api/work-orders/'+order.id,mc))
  deny(await get('/api/work-orders/'+order.id+'/evidence/'+proof.id+'/original',mc))
 })
}finally{await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual loopback isolated synthetic orders and attachments'}))
process.exitCode=failed?1:0
