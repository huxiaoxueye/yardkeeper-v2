import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../server.mjs'
import {crc32,checkAttachmentIntegrity} from '../attachments.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
const S1=[{code:'clean',description:'合成清除与试水'}],S2=[...S1,{code:'replace',description:'合成更换格栅'}]
const lines1=[{category:'labor',description:'合成人工',amountMinor:15000},{category:'travel',description:'合成交通',amountMinor:3000}],lines2=[...lines1,{category:'material',description:'合成材料',amountMinor:5000}]
const RealDate=globalThis.Date
let clock=RealDate.parse('2026-11-29T02:00:00.000Z')
class TestDate extends RealDate{constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}}
const setTime=s=>{clock=RealDate.parse(s)}
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const future=n=>new Date(Date.parse(today()+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const sha=b=>createHash('sha256').update(b).digest('hex')
const chunk=(type,body)=>{const t=Buffer.from(type),b=Buffer.concat([t,body]),l=Buffer.alloc(4),crc=Buffer.alloc(4);l.writeUInt32BE(body.length);crc.writeUInt32BE(crc32(b));return Buffer.concat([l,b,crc])}
const hdr=Buffer.alloc(13);hdr.writeUInt32BE(1);hdr.writeUInt32BE(1,4);hdr[8]=8;hdr[9]=6
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))])
const ok=(x,s=200)=>{assert.equal(x.s,s,JSON.stringify(x.b));return x.b}
async function launch(path=':memory:',factory=createApp){
 const app=factory({demo:true,dbPath:path});await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
 const root='http://127.0.0.1:'+app.server.address().port
 let seq=0
 const http=async(path,token=null,yard=null,role=null,body=undefined,binary=false)=>{
  const h={};if(token)h.Authorization='Bearer '+token;if(yard)h['X-Yard-Id']=yard;if(role)h['X-Role']=role;if(body!==undefined)h['Content-Type']='application/json'
  const r=await fetch(root+path,{headers:h,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)})
  return {s:r.status,b:binary?Buffer.from(await r.arrayBuffer()):r.headers.get('content-type')?.includes('csv')?await r.text():await r.json(),cache:r.headers.get('cache-control')}
 }
 const login=async(i)=>ok(await http('/api/demo/session',null,null,null,{identityId:i}),201).token
 const x={app,db:app.db,http,login,key:()=> 'report-actual-'+(++seq),close:()=>app.close()}
 x.relogin=async function(){this.manager=await login('demo-manager');this.owner=await login('demo-owner');this.dual=await login('demo-dual');this.other=await login('demo-owner-other')}
 x.post=(p,token,y,role,b={})=>{clock+=1000;return http(p,token,y,role,{clientRequestId:x.key(),...b})}
 await x.relogin();return x
}
async function setup(x,{legacy=false}={}){
 const y=ok(await x.post('/api/onboarding',x.manager,null,'manager',{name:'合成真实月报院',ownerId:'demo-owner'}),201).yard.id
 const m=(p,b={})=>x.post(p,x.manager,y,'manager',b),o=(p,b={})=>x.post(p,x.owner,y,'owner',b),get=(p,actor=x.manager,role='manager')=>x.http(p,actor,y,role)
 const zone=ok(await m('/api/zones',{name:'合成分区'}),201).zone.id
 const point=ok(await m('/api/points',{zoneId:zone,name:'合成点位',type:'garden',shortNo:'P01'}),201).point.id
 const hand=ok(await m('/api/handover',{...(legacy?{}:{custodyDeclaration:'none',custodyReason:'',custody:[]}),items:[{pointId:point,kind:'normal',note:''}]}),201).version
 ok(await m('/api/handover/'+hand.id+'/submit',legacy?{}:{expectedContentRevision:1}),201);ok(await o('/api/handover/'+hand.id+'/confirm',legacy?{}:{expectedContentRevision:1}),201)
 const mandate=ok(await m('/api/mandates',{effectiveFrom:today(),effectiveTo:future(18),items:[{pointId:point,serviceCode:'clean',scopeDescription:S1[0].description,frequency:'共2次',pricingKind:'included',feeLimitMinor:40000,acceptanceMode:'owner'},{pointId:point,serviceCode:'inspect',scopeDescription:'合成每日巡查',frequency:'每日',pricingKind:'included',feeLimitMinor:0,acceptanceMode:'manager'}]}),201).version
 ok(await m('/api/mandates/'+mandate.id+'/submit'),201);ok(await o('/api/mandates/'+mandate.id+'/confirm'),201);ok(await m('/api/onboarding/activate'),201)
 const cfg=ok(await m('/api/configs',{pointId:point,serviceCode:'inspect',assigneeId:'demo-manager',enabled:true,photoRule:'required-on-abnormal',problemOptions:['其他']}),201).config
 const p=ok(await m('/api/plans/preview',{configId:cfg.id,dates:['2026-11-30'],time:'10:00'}),201).preview
 const task=ok(await m('/api/plans/'+p.id+'/publish'),201).occurrences[0]
 const observation=async()=>{
  const d=ok(await m('/api/observation-drafts',{pointId:point,source:'manual'}),201).draft
  const a=ok(await m('/api/attachments',{pointId:point,draftId:d.id,mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'}),201).receipt
  const obs=ok(await m('/api/observations',{pointId:point,draftId:d.id,result:'abnormal',serviceCode:'inspect',problemOption:'其他',note:'合成异常实际观察',observedAt:new Date().toISOString(),attachmentIds:[a.id]}),201)
  return {observation:obs.observation,issue:obs.issue,attachment:a}
 }
 const detail=async(w,actor=x.manager,role='manager')=>ok(await get('/api/work-orders/'+w,actor,role))
 const command=async(w,p,body={},actor=x.manager,role='manager')=>x.post('/api/work-orders/'+w+'/'+p,actor,y,role,{expectedVersion:(await detail(w,actor,role)).order.version,...body})
 const addEvidence=async(w,kind)=>{
  const ver=(await detail(w)).order.version
  const d=ok(await m('/api/work-orders/'+w+'/evidence/drafts',{kind,title:'合成实际证据 '+kind,expectedVersion:ver})).draft
  const a=ok(await m('/api/work-orders/'+w+'/evidence-upload/'+d.id,{mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'})).receipt
  return ok(await m('/api/work-orders/'+w+'/evidence-finalize/'+d.id,{attachmentId:a.id,expectedVersion:ver})).receipt.attachmentId
 }
 const quote=async(w,scope,lines)=>{const q=ok(await command(w,'quotes',{scope,lines,expiresAt:new Date(Date.now()+86400000).toISOString(),reason:'合成报价'})).receipt;ok(await command(w,'quotes/'+q.quoteId+'/submit',{revision:q.revision}));return q}
 const approve=(w,q)=>command(w,'quotes/'+q.quoteId+'/decide',{revision:q.revision,decision:'approved'},x.owner,'owner')
 return {y,point,task,m,o,get,observation,detail,command,addEvidence,quote,approve}
}
test('actual V0.4 HTTP lifecycle across Shanghai month boundary, report version/attachments/backup',async t=>{
 globalThis.Date=TestDate
 const dir=mkdtempSync(join(tmpdir(),'actual-report-v04-')),file=join(dir,'source.sqlite')
 let x
 try{
  x=await launch(file);const s=await setup(x)
  const {y,m,o,get}=s
  let observation,order,nov,oldDraft,settlement
  const expenses=[]
  await t.test('01 all business records created via actual API before month end',async()=>{
   setTime('2026-11-30T02:05:00.000Z');await x.relogin()
   const z=await s.observation();observation=z
   assert.equal(z.observation.matching,'auto-linked')
   const task=ok(await get('/api/tasks')).occurrences.find(x=>x.id===s.task.id)
   assert.equal(task.state,'review-pending')
   ok(await m('/api/tasks/'+task.id+'/review',{expectedVersion:task.version,decision:'review'}),201)
   const missing=ok(await m('/api/observation-drafts',{pointId:s.point,source:'manual'}),201).draft
   ok(await m('/api/observations',{pointId:s.point,draftId:missing.id,result:'not-inspected',note:'权限或天气原因尚不能查看',observedAt:null,recheckDate:future(1),attachmentIds:[]}),201)
   order=ok(await m('/api/issues/'+z.issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:S1}),201).receipt.order
   assert.equal((await m('/api/issues/'+z.issue.id+'/resolve',{orderId:order.id,expectedIssueVersion:z.issue.version,expectedOrderVersion:order.version,reason:'未完工',confirm:true})).s,409)
   const q1=await s.quote(order.id,S1,lines1);assert.equal(q1.newTotalMinor,18000)
   ok(await s.approve(order.id,q1));ok(await s.command(order.id,'start',{scope:S1}))
   for(const [k,amount,cat,scope] of [['e1',15000,'labor','clean'],['e2',3000,'travel','clean']]){
    const eid=await s.addEvidence(order.id,'expense');expenses.push(eid)
    ok(await s.command(order.id,'expenses',{expenseKey:k,category:cat,scopeCode:scope,amountMinor:amount,evidenceRef:eid,incurredAt:new Date().toISOString()}))
   }
   const q2=await s.quote(order.id,S2,lines2);assert.equal(q2.changeMinor,5000)
   ok(await s.approve(order.id,q2));ok(await s.command(order.id,'start',{scope:S2}))
   const e3=await s.addEvidence(order.id,'expense');expenses.push(e3)
   ok(await s.command(order.id,'expenses',{expenseKey:'e3',category:'material',scopeCode:'replace',amountMinor:3000,evidenceRef:e3,incurredAt:new Date().toISOString()}))
   const completePhoto=await s.addEvidence(order.id,'completion')
   const c=ok(await s.command(order.id,'complete',{scope:S2,summary:'合成实际完工',evidenceRefs:[completePhoto],noFee:false})).receipt
   ok(await s.command(order.id,'review',{completionRevision:c.completionRevision,decision:'accepted'},x.owner,'owner'))
   const proof=await s.addEvidence(order.id,'reconciliation')
   settlement=ok(await s.command(order.id,'reconcile',{actualTotalMinor:21000,evidenceRef:proof})).receipt
   assert.equal((await s.detail(order.id)).order.finance,'reconciled')
   assert.equal((await s.detail(order.id)).order.actualMinor,21000)
   assert.equal(x.db.prepare('SELECT count(*) n FROM wo_expenses WHERE yard_id=?').get(y).n,3)
  })
  await t.test('02 November private report built from actual source/expense rows and original photo scope',async()=>{
   const p=ok(await m('/api/reports/preview',{month:'2026-11'}),201).report
   assert.equal(p.yardId,y);assert.equal(p.content.money.actualMinor,21000);assert.equal(p.content.money.settlementConfirmedMinor,0)
   assert.equal(p.content.money.extraActualMinor,21000);assert.equal(p.content.money.expenseCount,3)
   assert.equal(p.content.counts.actuallyInspected,1);assert.equal(p.content.counts.notInspected,1);assert.equal(p.content.counts.unknownTime,1);assert.equal(p.content.counts.reviewedTasks,1)
   assert.equal(p.content.counts.openIssuesSnapshot,1)
   const wo=p.content.sources.find(r=>r.type==='work-order')
   assert.equal(wo.entityId,order.id);assert.ok(wo.photos.available.includes(observation.attachment.id));assert.ok(expenses.every(id=>wo.photos.available.includes(id)))
   const item=p.content.sources.find(r=>r.type==='expense'&&r.entryId==='e1');assert.deepEqual(item.photos.available,[expenses[0]])
   assert.equal((await get('/api/reports/'+p.id,x.owner,'owner')).s,404)
   nov=ok(await m('/api/reports/'+p.id+'/publish',{expectedDigest:p.contentDigest,confirm:true}),201).report
   assert.equal(nov.state,'published')
   const a1=await x.http('/api/attachments/'+observation.attachment.id+'/original',x.owner,y,'owner',undefined,true)
   assert.equal(a1.s,200);assert.deepEqual(a1.b,png);assert.match(a1.cache,/no-store/)
   const wrong=await x.http('/api/attachments/'+expenses[0]+'/original',x.owner,y,'owner',undefined,true)
   assert.equal(wrong.s,404)
   const correct=await x.http('/api/work-orders/'+order.id+'/evidence/'+expenses[0]+'/original',x.owner,y,'owner',undefined,true)
   assert.equal(correct.s,200);assert.deepEqual(correct.b,png);assert.match(correct.cache,/no-store/)
   const meta=ok(await get('/api/work-orders/'+order.id+'/evidence/'+expenses[0]+'/meta',x.owner,'owner'))
   assert.equal(meta.orderId,order.id);assert.equal(meta.attachment.id,expenses[0]);assert.equal(meta.attachment.sha256,sha(png))
  })
  await t.test('03 December settlement via actual API; cross-month actual not counted twice',async()=>{
   setTime('2026-12-01T02:05:00.000Z');await x.relogin()
   ok(await s.command(order.id,'settle',{reconciliationId:settlement.reconciliationId},x.owner,'owner'))
   ok(await s.command(order.id,'close',{}))
   const dec=ok(await m('/api/reports/preview',{month:'2026-12'}),201).report
   assert.equal(dec.content.money.actualMinor,0);assert.equal(dec.content.money.settlementConfirmedMinor,21000);assert.equal(dec.content.money.priorMonthExpenseSettlementMinor,21000)
   const se=dec.content.sources.find(r=>r.type==='settlement');assert.equal(se.entityId,order.id);assert.equal(se.entryId,settlement.reconciliationId);assert.equal(se.expenseRefs.length,3);assert.equal(se.photos.available.length,1)
   assert.equal(dec.content.counts.openIssuesSnapshot,1);assert.equal(dec.content.counts.openWorkOrdersSnapshot,0)
   const prev=ok(await get('/api/reports/'+nov.id,x.owner,'owner')).report
   assert.equal(prev.contentDigest,nov.contentDigest);assert.deepEqual(prev.content,nov.content)
   ok(await m('/api/reports/'+dec.id+'/publish',{expectedDigest:dec.contentDigest,confirm:true}),201)
   const exported=ok(await get('/api/reports/'+dec.id+'/export?format=csv',x.owner,'owner'))
   assert.match(exported,/"report","contentDigest","[a-f0-9]{64}"/)
   assert.match(exported,/"money","actualMinor","0"/)
   assert.match(exported,/"money","settlementConfirmedMinor","21000"/)
   assert(!exported.includes(order.id))
  })
  await t.test('04 closed order does not auto-resolve; explicit designated manager, original evidence and version guard',async()=>{
   const issue=ok(await get('/api/issues/'+observation.issue.id)).issue
   assert.equal(issue.status,'open');assert(issue.allowedActions.includes('resolve'))
   const w=(await s.detail(order.id)).order
   const payload={orderId:order.id,expectedIssueVersion:issue.version,expectedOrderVersion:w.version,reason:'实际核实问题已解决',confirm:true}
   assert.equal((await o('/api/issues/'+issue.id+'/resolve',payload)).s,403)
   assert.equal((await m('/api/issues/'+issue.id+'/resolve',{...payload,orderId:'made-up'})).s,409)
   assert.equal((await x.post('/api/issues/'+issue.id+'/resolve',x.manager,'yard-b','manager',payload)).s,403)
   assert.equal((await m('/api/issues/'+issue.id+'/resolve',{...payload,expectedIssueVersion:issue.version+1})).s,409)
   const row=x.db.prepare('SELECT storage_key FROM attachments WHERE yard_id=? AND id=?').get(s.y,expenses[0])
   const data=x.db.prepare('SELECT data FROM attachment_originals WHERE storage_key=?').get(row.storage_key).data
   x.db.prepare("UPDATE attachment_originals SET data=x'00' WHERE storage_key=?").run(row.storage_key)
   assert.equal((await m('/api/issues/'+issue.id+'/resolve',payload)).s,409)
   x.db.prepare('UPDATE attachment_originals SET data=? WHERE storage_key=?').run(data,row.storage_key)
   const original=x.db.prepare('SELECT * FROM issues WHERE yard_id=? AND id=?').get(s.y,issue.id)
   const path='/api/issues/'+issue.id+'/resolve',b={...payload,clientRequestId:'resolution-once'}
   const yes=ok(await x.http(path,x.manager,s.y,'manager',b),201)
   const old=ok(await x.http(path,x.manager,s.y,'manager',b));assert.equal(old.replayed,true);assert.equal(old.resolution.id,yes.resolution.id)
   assert.equal((await m(path,payload)).s,409)
   assert.deepEqual(x.db.prepare('SELECT * FROM issues WHERE yard_id=? AND id=?').get(s.y,issue.id),original)
   const resolved=ok(await get('/api/issues/'+issue.id,x.owner,'owner')).issue
   assert.equal(resolved.status,'resolved');assert.deepEqual(resolved.allowedActions,[])
   assert.equal((await get('/api/home',x.owner,'owner')).b.risks.some(r=>r.id===issue.id),false)
   assert.equal((await s.detail(order.id)).issue.status,'resolved')
   assert.equal((await m('/api/observations/'+observation.observation.id+'/correct',{expectedVersion:observation.observation.version,reason:'不可覆盖'})).s,409)
   const locked=ok(await m('/api/observation-drafts',{pointId:s.point,source:'manual'}),201).draft
   assert.equal((await m('/api/issues/'+issue.id+'/progress',{expectedVersion:issue.version,draftId:locked.id,text:'不可覆写',attachmentIds:[]})).s,409)
   x.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(s.y)
   assert.equal((await get('/api/issues/'+issue.id+'/resolution',x.dual,'manager')).s,404)
   const restricted=ok(await get('/api/issues/'+issue.id,x.dual,'manager')).issue
   assert.equal(restricted.status,'resolved');assert.equal(restricted.orderId,null)
   x.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(s.y)
   assert.equal((await x.http(path,x.manager,s.y,'manager',b)).s,403)
   x.db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(s.y)

   assert.equal(ok(await get('/api/issues/'+issue.id+'/resolution',x.owner,'owner')).resolution.id,yes.resolution.id)
   const dec=ok(await m('/api/reports/preview',{month:'2026-12'}),201).report
   assert.equal(dec.content.counts.openIssuesSnapshot,0)
   assert.deepEqual(ok(await get('/api/reports/'+nov.id,x.owner,'owner')).report.content,nov.content)
  })
 }finally{if(x)await x.close();globalThis.Date=RealDate;rmSync(dir,{recursive:true,force:true})}
})

test('exact v0.5.1 schema7 cold migration preserves prior issues, cancelled work and published reports; no false resolution',async t=>{
 globalThis.Date=TestDate;setTime('2026-11-29T02:00:00.000Z')
 const dir=mkdtempSync(join(tmpdir(),'resolution-old-v051-')),file=join(dir,'source.sqlite')
 let x
 try{
  const repo=fileURLToPath(new URL('../..',import.meta.url));let prior
  try{prior=execFileSync('git',['rev-parse','v0.5.1^{commit}'],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}catch{t.skip('Exact prior tag unavailable; run migration against archived prior source.');return}
  assert.equal(prior,'9e1f361ea757b1888d558cbbca9c5ba7e0f0bfa5')
  const tar=execFileSync('git',['archive',prior,'backend'],{cwd:repo,maxBuffer:16*1024*1024});execFileSync('tar',['-xf','-','-C',dir],{input:tar})
  const {createApp:oldFactory}=await import(pathToFileURL(join(dir,'backend','server.mjs')).href)
  x=await launch(file,oldFactory);const s=await setup(x,{legacy:true});const z=await s.observation()
  const w=ok(await s.m('/api/issues/'+z.issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:S1}),201).receipt.order
  ok(await s.command(w.id,'cancel',{reason:'取消不等于解决'}))
  const d=ok(await s.m('/api/reports/preview',{month:'2026-11'}),201).report
  const report=ok(await s.m('/api/reports/'+d.id+'/publish',{expectedDigest:d.contentDigest,confirm:true}),201).report
  const tables=['schema_migrations','issues','inspection_observations','issue_sources','wo_orders','attachments','attachment_originals','attachment_links']
  const old=Object.fromEntries(tables.map(n=>[n,x.db.prepare('SELECT * FROM '+n+' ORDER BY rowid').all()]))
  assert.equal(old.schema_migrations.length,7);await x.close();x=null
  x=await launch(file)
  for(const name of tables){const rows=x.db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all();assert.deepEqual(name==='schema_migrations'?rows.slice(0,7):rows,old[name],name)}
  assert.equal(x.db.prepare('SELECT max(version) n FROM schema_migrations').get().n,9)
  assert.equal(x.db.prepare('SELECT count(*) n FROM issue_resolutions').get().n,0)
  assert.equal(x.db.prepare('PRAGMA foreign_key_check').all().length,0)
  const read=ok(await x.http('/api/reports/'+report.id,x.owner,s.y,'owner')).report;assert.deepEqual(read.content,report.content)
  const order=ok(await x.http('/api/work-orders/'+w.id,x.manager,s.y,'manager')).order
  assert.equal(order.state,'cancelled')
  const issue=ok(await x.http('/api/issues/'+z.issue.id,x.manager,s.y,'manager')).issue;assert.equal(issue.status,'open');assert(!issue.allowedActions.includes('resolve'))
  assert.equal((await x.post('/api/issues/'+issue.id+'/resolve',x.manager,s.y,'manager',{orderId:w.id,expectedIssueVersion:issue.version,expectedOrderVersion:order.version,confirm:true,reason:'取消不能结案'})).s,409)
  assert.throws(()=>oldFactory({demo:true,dbPath:file}),/Unsupported or inconsistent schema migration/)
 }finally{if(x)await x.close();globalThis.Date=RealDate;rmSync(dir,{recursive:true,force:true})}
})
