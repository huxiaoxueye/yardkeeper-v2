import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Worker} from 'node:worker_threads'
import {createWorkOrderStore,workorderSql,WorkError} from '../workorder.mjs'
const BASE='2027-01-02T00:00:00.000Z',EXPIRES='2027-01-03T00:00:00.000Z'
const S1=[{code:'clean',description:'合成清除与试水'}]
const S2=[...S1,{code:'replace',description:'合成更换格栅'}]
const mgr={yardId:'a',actorId:'manager',role:'manager'},owner={yardId:'a',actorId:'owner',role:'owner'},other={yardId:'a',actorId:'other',role:'owner'},dual={yardId:'a',actorId:'manager',role:'owner'},out={yardId:'b',actorId:'manager',role:'manager'}
const row=(db,table)=>db.prepare('SELECT * FROM '+table).all()
function setup(dbPath=':memory:'){
 const db=new DatabaseSync(dbPath);db.exec(`PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;
 CREATE TABLE yards(id TEXT PRIMARY KEY);CREATE TABLE identities(id TEXT PRIMARY KEY);CREATE TABLE points(yard_id TEXT,id TEXT,PRIMARY KEY(yard_id,id));
 INSERT INTO yards VALUES('a'),('b');INSERT INTO identities VALUES('manager'),('owner'),('other');INSERT INTO points VALUES('a','p'),('a','p2'),('b','p2');${workorderSql}`);return db
}
const lines1=[{category:'labor',description:'人工（合成）',amountMinor:15000},{category:'travel',description:'交通（合成）',amountMinor:3000}]
const lines2=[...lines1,{category:'material',description:'材料（合成）',amountMinor:5000}]
const managers=new Set(['create','dispatch-contract','grant-use','create-quote','submit-quote','reply-quote','withdraw-quote','expire-quote','start','record-expense','complete','reconcile','close','cancel','review-quality'])
const owners=new Set(['decide-quote','ask-quote','review-quality','dispute-fee','confirm-settlement'])
function env(db,opts={}){
 let timestamp=Date.parse(BASE),pol={yardId:'a',approverId:'owner',approverRole:'owner',reviewerId:'owner',reviewRole:'owner',ref:'policy1'}
 const grant={id:'g',yardId:'a',pointId:'p',pricingKind:'included',version:1,startsAt:'2026-12-01T00:00:00.000Z',expiresAt:EXPIRES,scope:S1,countLimit:1,feeLimitMinor:10000}
 const active=new Set(['a/manager/manager','a/manager/owner','a/owner/owner','a/other/owner','b/manager/manager'])
 const configure={db,clock:()=>new Date(timestamp).toISOString(),
  authorize:(a,c)=>active.has([c.yardId,c.actorId,c.role].join('/'))&&(a==='scope'||a==='read'||(c.role==='manager'?managers:owners).has(a)),
  resolveIssue:(c,i)=>['issue1','issue2','issue3'].includes(i)?{id:i,yardId:'a',pointId:'p',originNumber:'synthetic-'+i}:i==='issueB'?{id:i,yardId:'b',pointId:'p2',originNumber:'synthetic-'+i}:null,
  resolvePolicy:()=>pol,resolveGrant:(c,g)=>g===grant.id?grant:null,verifyEvidence:(c,r)=>r.ref.startsWith('evidence-'),...opts}
 return {store:createWorkOrderStore(configure),active,grant,get policy(){return pol},set policy(p){pol=p},advance:(seconds=1)=>{timestamp+=seconds*1000;return new Date(timestamp).toISOString()},setTime:at=>{timestamp=Date.parse(at)}}
}
const withDb=fn=>{const db=setup();try{return fn(db,env(db))}finally{db.close()}}
const werr=(f,s=409)=>assert.throws(f,e=>e instanceof WorkError&&e.status===s)
let sequence=0
function cmd(store,c,w,fn,fields={},key='r'+(++sequence),version=null){return store[fn](c,w,{...fields,clientRequestId:key,expectedVersion:version??store.read(c,w).version}).receipt}
const create=(s,i='issue1',c=mgr)=>s.create(c,{clientRequestId:'create-'+i,issueId:i,responsibleId:'manager',scope:S1}).receipt.order.id
function draft(s,w,fullScope=S1,lines=lines1){const q=cmd(s,mgr,w,'createQuote',{scope:fullScope,lines,expiresAt:EXPIRES,reason:'合成报价缘由'});cmd(s,mgr,w,'submitQuote',{quoteId:q.quoteId,revision:q.revision});return q}
const approve=(s,w,q,c=owner)=>cmd(s,c,w,'decideQuote',{quoteId:q.quoteId,revision:q.revision,decision:'approved'})
const start=(s,w,ss=S1)=>cmd(s,mgr,w,'start',{scope:ss})
const expense=(s,w,key,amountMinor,category,scopeCode,incurredAt)=>cmd(s,mgr,w,'recordExpense',{expenseKey:key,amountMinor,category,scopeCode,evidenceRef:'evidence-'+key,incurredAt})
const complete=(s,w,ss=S1,noFee=false)=>cmd(s,mgr,w,'complete',{scope:ss,summary:'合成完工',evidenceRefs:['evidence-completion'],noFee})
const review=(s,w,rev,decision='accepted',c=owner)=>cmd(s,c,w,'reviewQuality',{completionRevision:rev,decision,reason:decision==='rework'?'合成复查':null})
const reconcile=(s,w,total,resolutionRef=null)=>cmd(s,mgr,w,'reconcile',{actualTotalMinor:total,evidenceRef:'evidence-account',resolutionRef})

test('W01 same issue yields exactly one order, replay before new write; wrong yard denied',()=>withDb((db,{store:s})=>{
 const w=create(s);assert.equal(create(s),w)
 werr(()=>s.create(mgr,{clientRequestId:'different',issueId:'issue1',responsibleId:'manager',scope:S1}))
 werr(()=>s.read(out,w),404);werr(()=>create(s,'issueB'),404)
 assert.equal(row(db,'wo_orders').length,1);assert.equal(row(db,'wo_audit').length,1)
}))
test('W02 contract reservation & dispatch atomic; wrong scope, count and amount fail without extra allocation',()=>withDb((db,{store:s})=>{
 const w=create(s),w2=create(s,'issue2')
 werr(()=>cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:10001,scope:S1}))
 werr(()=>cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:1000,scope:S2}))
 const a=cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:6000,scope:S1})
 assert.equal(a.order.state,'ready');assert.equal(a.order.authorization.reservedMinor,6000)
 werr(()=>cmd(s,mgr,w2,'dispatchContract',{grantId:'g',limitMinor:100,scope:S1}))
 assert.equal(row(db,'wo_grant_usage').length,1);assert.equal(row(db,'wo_authorizations').length,1)
}))
test('W03 contract expiration, grant change and write failure rollback; retry only one reservation',()=>withDb((db,e)=>{
 const s=e.store,w=create(s)
 e.grant.expiresAt=BASE
 werr(()=>cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:100,scope:S1}))
 e.grant.expiresAt=EXPIRES
 db.exec("CREATE TRIGGER synthetic_break BEFORE INSERT ON wo_grant_usage BEGIN SELECT RAISE(ABORT,'synthetic fail'); END;")
 assert.throws(()=>cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:100,scope:S1},'stable'),/synthetic fail/)
 assert.equal(row(db,'wo_authorizations').length,0)
 db.exec('DROP TRIGGER synthetic_break')
 cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:100,scope:S1},'stable')
 e.grant.version=2;werr(()=>start(s,w));assert.equal(s.read(mgr,w).state,'ready')
}))
test('W04 versioned quote with integers and correct owner; reading/invalid decision never grants',()=>withDb((db,{store:s})=>{
 const w=create(s)
 werr(()=>cmd(s,mgr,w,'createQuote',{scope:S1,lines:[{category:'labor',description:'bad',amountMinor:1.1}],expiresAt:EXPIRES,reason:'x'}),400)
 const q=draft(s,w);assert.equal(q.newTotalMinor,18000)
 assert.equal(s.readQuote(owner,w,q.quoteId).decidable,true)
 assert.equal(s.readQuote(other,w,q.quoteId).decidable,false)
 assert.equal(row(db,'wo_authorizations').length,0)
 werr(()=>approve(s,w,q,other),404);werr(()=>approve(s,w,q,dual),404)
 const a=approve(s,w,q);assert.equal(a.payment,false);assert.equal(a.order.authorization.limitMinor,18000)
 assert.equal(row(db,'wo_decisions').length,1)
}))
test('W05 same model account cannot self-approve quote even via role switch',()=>withDb((db,e)=>{
 const s=e.store,w=create(s)
 e.policy={...e.policy,approverId:'manager'}
 werr(()=>draft(s,w));assert.equal(row(db,'wo_quotes').length,0)
}))
test('W06 expired, withdrawn or updated policy pending quote cannot approve',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w)
 e.setTime(EXPIRES);assert.equal(s.readQuote(owner,w,q.quoteId).decidable,false);werr(()=>approve(s,w,q))
 cmd(s,mgr,w,'expireQuote',{quoteId:q.quoteId,reason:'合成到期'})
 e.setTime(BASE)
 const q2=draft(s,w);cmd(s,mgr,w,'withdrawQuote',{quoteId:q2.quoteId,reason:'合成撤回'});werr(()=>approve(s,w,q2))
 const q3=draft(s,w);e.policy={...e.policy,ref:'policy2'};werr(()=>approve(s,w,q3),404)
 assert.equal(row(db,'wo_decisions').length,0);assert.equal(row(db,'wo_authorizations').length,0)
}))
test('W07 same approval receipt replay, different key cannot apply again, revoke before replay denies',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w),p={quoteId:q.quoteId,revision:q.revision,decision:'approved',clientRequestId:'approval',expectedVersion:s.read(owner,w).version}
 const a=s.decideQuote(owner,w,p);assert.equal(a.replayed,false)
 assert.deepEqual(s.decideQuote(owner,w,p).receipt,a.receipt)
 werr(()=>s.decideQuote(owner,w,{...p,clientRequestId:'new'}))
 e.active.delete('a/owner/owner');werr(()=>s.decideQuote(owner,w,p),404)
 assert.equal(row(db,'wo_decisions').length,1);assert.equal(row(db,'wo_authorization_events').length,1)
}))
test('W08 exact 180→230 new total, 210 actual once, 20 released only on bilateral settlement',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q1=draft(s,w);approve(s,w,q1);e.advance(10);start(s,w)
 const t1=e.advance(5);expense(s,w,'e1',15000,'labor','clean',t1)
 const q2=draft(s,w,S2,lines2)
 assert.equal(q2.oldLimitMinor,18000);assert.equal(q2.changeMinor,5000);assert.equal(q2.newTotalMinor,23000)
 assert.equal(s.read(mgr,w).state,'progress-paused');werr(()=>start(s,w,S2))
 assert.equal(s.read(mgr,w).authorization.limitMinor,18000)
 e.advance(10);const a2=approve(s,w,q2);assert.equal(a2.order.authorization.limitMinor,23000);assert.equal(a2.order.authorization.reservedMinor,8000)
 assert.equal(s.readQuote(owner,w,q1.quoteId).state,'superseded');werr(()=>approve(s,w,q1))
 e.advance(1);start(s,w,S2);const t2=e.advance(1)
 expense(s,w,'e2',3000,'travel','clean',t2);expense(s,w,'e3',3000,'material','replace',t2)
 werr(()=>expense(s,w,'e3',3000,'material','replace',t2))
 const co=complete(s,w,S2);review(s,w,co.completionRevision)
 assert.equal(s.read(owner,w).actualMinor,21000);assert.equal(s.read(owner,w).authorization.reservedMinor,2000)
 werr(()=>cmd(s,mgr,w,'close'))
 const rec=reconcile(s,w,21000);assert.equal(s.read(owner,w).authorization.releasedMinor,0)
 cmd(s,owner,w,'settle',{reconciliationId:rec.reconciliationId})
 const order=s.read(owner,w);assert.equal(order.authorization.limitMinor,23000);assert.equal(order.authorization.consumedMinor,21000)
 assert.equal(order.authorization.releasedMinor,2000);assert.equal(order.authorization.reservedMinor,0)
 cmd(s,mgr,w,'close');assert.equal(s.read(mgr,w).state,'closed');assert.equal(row(db,'wo_expenses').length,3)
 assert.equal(row(db,'wo_decisions').length,2);assert.equal(row(db,'wo_reconciliations').length,1)
}))
test('W09 rejected added scope preserves old authorization; cannot expand, old scope resumes',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 const q2=draft(s,w,S2,lines2);cmd(s,owner,w,'decideQuote',{quoteId:q2.quoteId,revision:q2.revision,decision:'rejected'})
 const old=s.read(mgr,w);assert.equal(old.authorization.limitMinor,18000);assert.equal(old.state,'progress-paused')
 werr(()=>start(s,w,S2));start(s,w,S1);assert.equal(s.read(mgr,w).state,'in-progress')
}))
test('W10 unapproved excess actual is recorded as fact, never authorized or settled',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 const a=expense(s,w,'excess',18001,'labor','clean',e.advance())
 assert.equal(a.authorized,false);assert.equal(a.order.actualMinor,18001);assert.equal(a.order.unapprovedMinor,18001)
 assert.equal(a.order.authorization.consumedMinor,0)
 const co=complete(s,w);review(s,w,co.completionRevision);werr(()=>reconcile(s,w,18001));werr(()=>cmd(s,mgr,w,'close'))
 assert.equal(row(db,'wo_expenses').length,1)
}))
test('W11 expense incurred before new scope authorization remains unapproved',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 const before=e.advance(4),q2=draft(s,w,S2,lines2);e.advance(10);approve(s,w,q2);start(s,w,S2)
 const r=expense(s,w,'before',1000,'material','replace',before);assert.equal(r.authorized,false);assert.equal(r.order.unapprovedMinor,1000)
}))
test('W12 quality accepted while fee disputed; two parties with resolution evidence, repeat settlement fails',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w);expense(s,w,'e',100,'labor','clean',e.advance())
 const co=complete(s,w);review(s,w,co.completionRevision)
 cmd(s,owner,w,'dispute',{reason:'合成费用异议'})
 assert.equal(s.read(owner,w).quality,'accepted');assert.equal(s.read(owner,w).finance,'disputed')
 werr(()=>reconcile(s,w,100))
 const r=reconcile(s,w,100,'evidence-resolution');werr(()=>cmd(s,other,w,'settle',{reconciliationId:r.reconciliationId}),404)
 cmd(s,owner,w,'settle',{reconciliationId:r.reconciliationId});werr(()=>cmd(s,owner,w,'settle',{reconciliationId:r.reconciliationId}))
 assert.equal(row(db,'wo_disputes')[0].settlement_id,r.reconciliationId);cmd(s,mgr,w,'close')
}))
test('W13 quality rework preserves completion and prior review, cannot close; new version required',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 const co=complete(s,w);review(s,w,co.completionRevision,'rework');assert.equal(s.read(mgr,w).quality,'rework')
 werr(()=>cmd(s,mgr,w,'close'));start(s,w);const co2=complete(s,w);assert.equal(co2.completionRevision,2)
 werr(()=>review(s,w,1));review(s,w,2);assert.equal(row(db,'wo_completions').length,2);assert.equal(row(db,'wo_reviews').length,2)
}))
test('W14 genuine free contract manager review distinguished from owner acceptance, no payment needed',()=>withDb((db,e)=>{
 const s=e.store,w=create(s)
 e.policy={...e.policy,reviewRole:'manager',reviewerId:'manager'};cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:0,scope:S1});start(s,w)
 const co=complete(s,w,S1,true);const r=review(s,w,co.completionRevision,'accepted',mgr)
 assert.equal(r.qualityKind,'manager');assert.equal(r.order.finance,'not-required');cmd(s,mgr,w,'close');assert.equal(s.read(mgr,w).state,'closed')
}))
test('W15 cancellation before start releases contract allocation and retains audit history',()=>withDb((db,e)=>{
 const s=e.store,w=create(s);cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:5000,scope:S1})
 cmd(s,mgr,w,'cancel',{reason:'合成取消'});const o=s.read(mgr,w);assert.equal(o.state,'cancelled');assert.equal(o.authorization.releasedMinor,5000)
 const w2=create(s,'issue2');cmd(s,mgr,w2,'dispatchContract',{grantId:'g',limitMinor:10000,scope:S1})
 assert.equal(row(db,'wo_orders').length,2);assert.equal(row(db,'wo_grant_usage')[0].used_count,0)
}))
test('W16 canceled executed contract preserves count and actual expenses independently',()=>withDb((db,e)=>{
 const s=e.store,w=create(s);cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:5000,scope:S1});start(s,w)
 expense(s,w,'e',100,'labor','clean',e.advance());cmd(s,mgr,w,'cancel',{reason:'合成取消'})
 assert.equal(s.read(mgr,w).actualMinor,100);assert.equal(s.read(mgr,w).finance,'pending')
 const w2=create(s,'issue2');werr(()=>cmd(s,mgr,w2,'dispatchContract',{grantId:'g',limitMinor:0,scope:S1}))
 assert.equal(row(db,'wo_grant_usage')[0].used_count,1)
 const r=reconcile(s,w,100);cmd(s,owner,w,'settle',{reconciliationId:r.reconciliationId});assert.equal(s.read(mgr,w).state,'cancelled')
}))
test('W17 no fake evidence or unapproved actual scope; mixed contract quote blocks explicitly',()=>withDb((db,e)=>{
 const s=e.store,w=create(s);cmd(s,mgr,w,'dispatchContract',{grantId:'g',limitMinor:100,scope:S1});start(s,w)
 werr(()=>draft(s,w,S2,lines2));werr(()=>complete(s,w,S2))
 werr(()=>cmd(s,mgr,w,'complete',{scope:S1,summary:'合成完工',evidenceRefs:['nonexistent'],noFee:false}),404)
 assert.equal(row(db,'wo_completions').length,0)
}))

test('W18 quote question and reply record only dialogue; no authorization or expiry extension',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w)
 const ask=cmd(s,owner,w,'askQuote',{quoteId:q.quoteId,question:'合成询问明细'})
 assert.equal(ask.authorization,false)
 cmd(s,mgr,w,'replyQuote',{quoteId:q.quoteId,questionId:ask.questionId,answer:'合成答复'})
 assert.equal(row(db,'wo_authorizations').length,0);assert.equal(row(db,'wo_decisions').length,0)
 assert.equal(s.readQuote(owner,w,q.quoteId).expiresAt,EXPIRES)
 assert.equal(row(db,'wo_quote_questions')[0].answer,'合成答复')
}))
test('W19 actual two concurrent SQLite connections cannot approve twice',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'yk-wo-race-'));const path=join(dir,'race.sqlite')
 const db=setup(path),s=env(db).store,w=create(s),q=draft(s,w),v=s.read(owner,w).version
 const moduleUrl=new URL('../workorder.mjs',import.meta.url).href
 const workerCode=`
 const {parentPort,workerData}=require('node:worker_threads');
 (async()=>{const {DatabaseSync}=require('node:sqlite'); const {createWorkOrderStore}=await import(workerData.moduleUrl);
 const db=new DatabaseSync(workerData.path);db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000');
 const s=createWorkOrderStore({db,authorize:()=>true,resolveIssue:()=>null,resolveGrant:()=>null,verifyEvidence:()=>false,resolvePolicy:()=>({yardId:'a',approverId:'owner',approverRole:'owner',reviewerId:'owner',reviewRole:'owner',ref:'policy1'}),clock:()=>workerData.at});
 parentPort.postMessage('ready');parentPort.once('message',()=>{try{const t=s.decideQuote(workerData.owner,workerData.w,workerData.p);parentPort.postMessage({status:200,replayed:t.replayed})}catch(e){parentPort.postMessage({status:e.status??500,error:e.message})}finally{db.close()}})})()
 `
 const workers=[]
 try{
   const tasks=[1,2].map(n=>{const worker=new Worker(workerCode,{eval:true,workerData:{path,moduleUrl,owner,w,at:BASE,p:{quoteId:q.quoteId,revision:q.revision,decision:'approved',clientRequestId:'race'+n,expectedVersion:v}}});workers.push(worker)
     let ready,finish,fail;const r=new Promise((resolve,reject)=>{ready=resolve;worker.once('error',reject)});const f=new Promise((resolve,reject)=>{finish=resolve;fail=reject})
     worker.on('message',msg=>msg==='ready'?ready():finish(msg));worker.once('error',fail);return {worker,r,f}})
   await Promise.all(tasks.map(x=>x.r));for(const t of tasks)t.worker.postMessage('go')
   const results=await Promise.all(tasks.map(x=>x.f));assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);assert.equal(row(db,'wo_decisions').length,1);assert.equal(row(db,'wo_authorization_events').length,1);assert.equal(s.read(owner,w).authorization.limitMinor,18000)
 } finally{await Promise.all(workers.map(x=>x.terminate()));db.close();rmSync(dir,{force:true,recursive:true})}
})
test('W20 fee confirmation policy changes do not authorize stale reconciliation; no release on conflict',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w);expense(s,w,'e',100,'labor','clean',e.advance());complete(s,w)
 const r=reconcile(s,w,100);e.policy={...e.policy,approverId:'other',ref:'policy2'}
 werr(()=>cmd(s,other,w,'settle',{reconciliationId:r.reconciliationId}),404)
 assert.equal(s.read(mgr,w).authorization.releasedMinor,0)
}))

test('W21 cumulative late-recorded actuals under old quote cannot borrow new increased limit',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 const oldAt=e.advance(2);expense(s,w,'old1',10000,'labor','clean',oldAt)
 const q2=draft(s,w,S2,lines2);e.advance(3);approve(s,w,q2);start(s,w,S2)
 const late=expense(s,w,'old2',10000,'labor','clean',oldAt)
 assert.equal(late.authorized,false);assert.equal(late.order.authorization.consumedMinor,10000);assert.equal(late.order.unapprovedMinor,10000)
}))
test('W22 unquoted category is factual only even if scope and total otherwise pass',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 const r=expense(s,w,'excluded-category',100,'outsourcing','clean',e.advance());assert.equal(r.authorized,false)
}))
test('W23 only agreed contract self-review, not self-review of quoted work',()=>withDb((db,e)=>{
 const s=e.store,w=create(s),q=draft(s,w);approve(s,w,q);start(s,w)
 e.policy={...e.policy,reviewRole:'manager',reviewerId:'manager'};const co=complete(s,w)
 werr(()=>review(s,w,co.completionRevision,'accepted',mgr),404)
 assert.equal(s.read(mgr,w).quality,'review-required')
}))
test('W24 concurrent contract dispatch cannot reserve the one agreed visit twice',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'yk-wo-grant-race-')),path=join(dir,'grant.sqlite')
 const db=setup(path),s=env(db).store,w1=create(s),w2=create(s,'issue2')
 const moduleUrl=new URL('../workorder.mjs',import.meta.url).href
 const workers=[]
 try{
  const code=`
  const {parentPort,workerData}=require('node:worker_threads');
  (async()=>{const {DatabaseSync}=require('node:sqlite');const {createWorkOrderStore}=await import(workerData.moduleUrl);
  const db=new DatabaseSync(workerData.path);db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  const s=createWorkOrderStore({db,authorize:()=>true,resolveIssue:()=>null,resolvePolicy:()=>null,verifyEvidence:()=>false,resolveGrant:()=>workerData.grant,clock:()=>workerData.at});
  parentPort.postMessage('ready');parentPort.once('message',()=>{try{s.dispatchContract(workerData.mgr,workerData.w,workerData.p);parentPort.postMessage({status:200})}catch(e){parentPort.postMessage({status:e.status??500})}finally{db.close()}})})()
  `
  const grant={id:'g',yardId:'a',pointId:'p',pricingKind:'included',version:1,startsAt:'2026-12-01T00:00:00.000Z',expiresAt:EXPIRES,scope:S1,countLimit:1,feeLimitMinor:10000}
  const tasks=[w1,w2].map((w,n)=>{const worker=new Worker(code,{eval:true,workerData:{path,moduleUrl,mgr,w,grant,at:BASE,p:{scope:S1,grantId:'g',limitMinor:6000,clientRequestId:'grant-race-'+n,expectedVersion:s.read(mgr,w).version}}});workers.push(worker)
   let ready,finish,fail;const r=new Promise((resolve,reject)=>{ready=resolve;worker.once('error',reject)});const f=new Promise((resolve,reject)=>{finish=resolve;fail=reject});worker.on('message',msg=>msg==='ready'?ready():finish(msg));worker.once('error',fail);return {worker,r,f}})
  await Promise.all(tasks.map(x=>x.r));tasks.forEach(t=>t.worker.postMessage('go'))
  const results=await Promise.all(tasks.map(x=>x.f));assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);assert.equal(row(db,'wo_grant_usage').length,1);assert.equal(row(db,'wo_authorizations').length,1);assert.equal(row(db,'wo_orders').filter(x=>x.state==='ready').length,1)
 } finally{await Promise.all(workers.map(x=>x.terminate()));db.close();rmSync(dir,{force:true,recursive:true})}
})
