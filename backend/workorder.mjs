import {randomUUID,createHash} from 'node:crypto'
export const workorderSql=`
CREATE TABLE wo_orders(
 yard_id TEXT NOT NULL REFERENCES yards(id),id TEXT NOT NULL,point_id TEXT NOT NULL,issue_id TEXT NOT NULL,origin_number TEXT NOT NULL,
 created_by TEXT NOT NULL REFERENCES identities(id),responsible_id TEXT NOT NULL REFERENCES identities(id),scope_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('triage','waiting-authorization','ready','in-progress','progress-paused','completion-pending','rework','quality-confirmed','closed','cancelled')),quality_state TEXT NOT NULL CHECK(quality_state IN ('unreviewed','review-required','accepted','rework')),finance_state TEXT NOT NULL CHECK(finance_state IN ('pending','disputed','reconciled','settled','not-required')),version INTEGER NOT NULL CHECK(version>=1),
 started_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(yard_id,id),UNIQUE(yard_id,issue_id),
 FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE wo_quotes(
 yard_id TEXT NOT NULL,id TEXT NOT NULL,order_id TEXT NOT NULL,revision INTEGER NOT NULL,previous_id TEXT,author_id TEXT NOT NULL REFERENCES identities(id),
 approver_id TEXT NOT NULL REFERENCES identities(id),policy_ref TEXT NOT NULL,scope_json TEXT NOT NULL,lines_json TEXT NOT NULL,total_minor INTEGER NOT NULL CHECK(total_minor>=0),
 expires_at TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('draft','pending','approved','rejected','withdrawn','expired','superseded')),reason TEXT NOT NULL,created_at TEXT NOT NULL,
 PRIMARY KEY(yard_id,id), UNIQUE(yard_id,order_id,revision),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id),
 FOREIGN KEY(yard_id,previous_id) REFERENCES wo_quotes(yard_id,id)
);
CREATE UNIQUE INDEX wo_one_pending_quote ON wo_quotes(yard_id,order_id) WHERE state IN ('draft','pending');
CREATE TABLE wo_decisions(
 yard_id TEXT NOT NULL,quote_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),decision TEXT NOT NULL,at TEXT NOT NULL,reason TEXT,
 PRIMARY KEY(yard_id,quote_id),FOREIGN KEY(yard_id,quote_id) REFERENCES wo_quotes(yard_id,id)
);
CREATE TABLE wo_quote_questions(
 yard_id TEXT NOT NULL,quote_id TEXT NOT NULL,id TEXT NOT NULL,asker_id TEXT NOT NULL REFERENCES identities(id),question TEXT NOT NULL,asked_at TEXT NOT NULL,
 answer TEXT,answered_by TEXT REFERENCES identities(id),answered_at TEXT,PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,quote_id) REFERENCES wo_quotes(yard_id,id)
);
CREATE TABLE wo_authorizations(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,source_type TEXT NOT NULL CHECK(source_type IN ('contract','quote')),source_id TEXT NOT NULL,source_version INTEGER NOT NULL,
 scope_json TEXT NOT NULL,limit_minor INTEGER NOT NULL CHECK(limit_minor>=0),reserved_minor INTEGER NOT NULL CHECK(reserved_minor>=0),
 consumed_minor INTEGER NOT NULL CHECK(consumed_minor>=0),released_minor INTEGER NOT NULL CHECK(released_minor>=0),
 PRIMARY KEY(yard_id,order_id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id),
 CHECK(limit_minor=reserved_minor+consumed_minor+released_minor)
);
CREATE TABLE wo_grant_usage(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,grant_id TEXT NOT NULL,grant_version INTEGER NOT NULL,
 used_count INTEGER NOT NULL CHECK(used_count IN (0,1)),PRIMARY KEY(yard_id,order_id),
 FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE INDEX wo_grant_usage_idx ON wo_grant_usage(yard_id,grant_id);
CREATE TABLE wo_authorization_events(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,
 source_type TEXT NOT NULL,source_id TEXT NOT NULL,source_version INTEGER NOT NULL,state_json TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,
 PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE TABLE wo_expenses(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,expense_key TEXT NOT NULL,category TEXT NOT NULL,scope_code TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),authorized INTEGER NOT NULL CHECK(authorized IN (0,1)),evidence_ref TEXT NOT NULL,
 incurred_at TEXT NOT NULL,recorded_at TEXT NOT NULL,recorded_by TEXT NOT NULL REFERENCES identities(id),
 PRIMARY KEY(yard_id,order_id,expense_key),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE TABLE wo_completions(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,revision INTEGER NOT NULL,scope_json TEXT NOT NULL,summary TEXT NOT NULL,evidence_json TEXT NOT NULL,
 no_fee INTEGER NOT NULL CHECK(no_fee IN (0,1)),actor_id TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,
 reviewer_id TEXT NOT NULL REFERENCES identities(id),review_role TEXT NOT NULL,policy_ref TEXT NOT NULL,
 PRIMARY KEY(yard_id,order_id,revision),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE TABLE wo_reviews(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,completion_revision INTEGER NOT NULL,kind TEXT NOT NULL,decision TEXT NOT NULL,reviewer_id TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,reason TEXT,
 PRIMARY KEY(yard_id,order_id,completion_revision),FOREIGN KEY(yard_id,order_id,completion_revision) REFERENCES wo_completions(yard_id,order_id,revision)
);
CREATE TABLE wo_disputes(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,id TEXT NOT NULL,reason TEXT NOT NULL,raised_by TEXT NOT NULL REFERENCES identities(id),raised_at TEXT NOT NULL,settlement_id TEXT,
 PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE TABLE wo_reconciliations(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,id TEXT NOT NULL,total_minor INTEGER NOT NULL CHECK(total_minor>=0),
 evidence_ref TEXT NOT NULL,resolution_ref TEXT,proposed_by TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,approver_id TEXT NOT NULL REFERENCES identities(id),policy_ref TEXT NOT NULL,confirmed_by TEXT REFERENCES identities(id),confirmed_at TEXT,
 PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE TABLE wo_audit(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,kind TEXT NOT NULL,
 before_json TEXT,after_json TEXT NOT NULL,detail_json TEXT,at TEXT NOT NULL,
 PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
CREATE TABLE wo_receipts(
 yard_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,command TEXT NOT NULL,key TEXT NOT NULL,request_digest TEXT NOT NULL,
 order_id TEXT NOT NULL,response_json TEXT NOT NULL,at TEXT NOT NULL,
 PRIMARY KEY(yard_id,actor_id,role,command,key),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
`
export class WorkError extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code}}
const fail=(s,c,m)=>{throw new WorkError(s,c,m)}
const bad=m=>fail(400,'INVALID_WORK_INPUT',m)
const absent=()=>fail(404,'WORK_NOT_AVAILABLE','工单或关联对象不可用')
const conflict=m=>fail(409,'WORK_CONFLICT',m)
const roles=new Set(['owner','manager','contractor','viewer'])
const cats=new Set(['labor','material','travel','outsourcing'])
const MAX=100_000_000_000 // 10^9 currency units; explicit integration limit, safe sum under this.
const token=v=>typeof v==='string'&&v.length<=120&&/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(v)
const id=(v,l='编号')=>{if(!token(v))bad(l+'无效');return v}
const text=(v,max=500,opt=false)=>{if(opt&&(v===undefined||v===null||v===''))return null;if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u001f\u007f]/.test(v))bad('说明无效');return v.trim()}
const amount=(v,positive=false)=>{if(!Number.isSafeInteger(v)||v<0||v>MAX||(positive&&v===0))bad('金额须为范围内整数分');return v}
const stamp=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)||isNaN(Date.parse(v))||new Date(v).toISOString()!==v)bad('时刻无效');return v}
const json=JSON.stringify
const parse=JSON.parse
const sha=v=>createHash('sha256').update(json(v)).digest('hex')
const scope=input=>{
 if(!Array.isArray(input)||!input.length||input.length>50)bad('工作范围无效')
 const out=input.map(x=>{if(!x||typeof x!=='object')bad('范围内容无效');return {code:id(x.code,'范围编码'),description:text(x.description,250)}})
 out.sort((a,b)=>a.code<b.code?-1:a.code>b.code?1:0)
 if(new Set(out.map(x=>x.code)).size!==out.length)bad('范围重复')
 return out
}
const covers=(full,part)=>part.every(x=>full.some(y=>y.code===x.code&&y.description===x.description))
const lines=input=>{
 if(!Array.isArray(input)||!input.length||input.length>100)bad('报价明细无效')
 let total=0
 const values=input.map(x=>{if(!x||!cats.has(x.category))bad('费用类别无效');const minor=amount(x.amountMinor);total=amount(total+minor);return {category:x.category,description:text(x.description,200),amountMinor:minor}})
 return {values,total}
}
function actualTotals(db,o){const r=db.prepare('SELECT COALESCE(sum(amount_minor),0) actual,COALESCE(sum(CASE WHEN authorized=0 THEN amount_minor ELSE 0 END),0) unapproved,count(*) n FROM wo_expenses WHERE yard_id=? AND order_id=?').get(o.yard_id,o.id);return {actualMinor:r.actual,unapprovedMinor:r.unapproved,expenseCount:r.n}}
export function createWorkOrderStore({db,authorize,resolveIssue,resolvePolicy,resolveGrant,verifyEvidence,clock=()=>new Date().toISOString()}){
 if(!db||db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1||[authorize,resolveIssue,resolvePolicy,resolveGrant,verifyEvidence].some(x=>typeof x!=='function'))throw Error('Verified integration functions and SQLite foreign keys required')
 const now=()=>stamp(clock())
 const ctxOf=c=>{if(!c||!token(c.yardId)||!token(c.actorId)||!roles.has(c.role))absent();return {yardId:c.yardId,actorId:c.actorId,role:c.role}}
 const permit=(a,c,r)=>{if(authorize(a,Object.freeze({...c}),Object.freeze({...r}))!==true)absent()}
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
 const get=(c,orderId)=>{const o=db.prepare('SELECT * FROM wo_orders WHERE yard_id=? AND id=?').get(c.yardId,id(orderId));if(!o)absent();return o}
 const auth=o=>db.prepare('SELECT * FROM wo_authorizations WHERE yard_id=? AND order_id=?').get(o.yard_id,o.id)
 const quote=(o,qid)=>{const q=db.prepare('SELECT * FROM wo_quotes WHERE yard_id=? AND order_id=? AND id=?').get(o.yard_id,o.id,id(qid));if(!q)absent();return q}
 const pending=o=>db.prepare("SELECT * FROM wo_quotes WHERE yard_id=? AND order_id=? AND state IN ('draft','pending')").get(o.yard_id,o.id)
 const policy=(c,o)=>{
  const p=resolvePolicy(c,{yardId:o.yard_id,orderId:o.id,pointId:o.point_id,issueId:o.issue_id})
  if(!p||p.yardId!==c.yardId||!token(p.approverId)||!token(p.reviewerId)||!token(p.ref)||!['manager','owner'].includes(p.reviewRole)||p.approverRole!=='owner')absent()
  return p
 }
 const proof=(c,o,ref,kind)=>{id(ref,'证据编号');if(verifyEvidence(c,{yardId:o.yard_id,pointId:o.point_id,orderId:o.id,ref,kind})!==true)absent();return ref}
 const current=o=>{const a=auth(o);return {id:o.id,yardId:o.yard_id,pointId:o.point_id,issueId:o.issue_id,originNumber:o.origin_number,
  responsibleId:o.responsible_id,scope:parse(o.scope_json),state:o.state,quality:o.quality_state,finance:o.finance_state,
  version:o.version,updatedAt:o.updated_at,startedAt:o.started_at,authorization:a?{sourceType:a.source_type,sourceId:a.source_id,sourceVersion:a.source_version,
    scope:parse(a.scope_json),limitMinor:a.limit_minor,reservedMinor:a.reserved_minor,consumedMinor:a.consumed_minor,releasedMinor:a.released_minor}:null,...actualTotals(db,o)}}
 const bump=(o,c,patch,at)=>{const allowed=new Set(['state','quality_state','finance_state','scope_json','started_at'])
  for(const k of Object.keys(patch))if(!allowed.has(k))throw Error('invalid internal patch')
  const keys=Object.keys(patch);const n=db.prepare('UPDATE wo_orders SET '+[...keys.map(k=>k+'=?'),'version=version+1','updated_at=?'].join(',')+' WHERE yard_id=? AND id=? AND version=?').run(...Object.values(patch),at,c.yardId,o.id,o.version)
  if(n.changes!==1)conflict('版本变化，请重新核对');return get(c,o.id)}
 const receipts=(c,command,key,digest,orderId)=>{const r=db.prepare('SELECT * FROM wo_receipts WHERE yard_id=? AND actor_id=? AND role=? AND command=? AND key=?').get(c.yardId,c.actorId,c.role,command,key)
  if(!r)return null;if(r.request_digest!==digest||orderId&&r.order_id!==orderId)conflict('提交编号已用于不同内容')
  const found=get(c,r.order_id);permit(command,c,current(found));
  if(['decide-quote','ask-quote','confirm-settlement','dispute-fee'].includes(command)&&(c.role!=='owner'||policy(c,found).approverId!==c.actorId))absent()
  if(command==='review-quality'){const pol=policy(c,found);if(pol.reviewRole!==c.role||pol.reviewerId!==c.actorId)absent()}
  return {receipt:parse(r.response_json),replayed:true}}
 const save=(c,command,key,digest,o,res,before,detail,at)=>{
  const response={order:current(o),...res}
  db.prepare('INSERT INTO wo_audit VALUES(?,?,?,?,?,?,?,?,?,?)').run(c.yardId,o.id,randomUUID(),c.actorId,c.role,command,before?json(before):null,json(response.order),detail?json(detail):null,at)
  db.prepare('INSERT INTO wo_receipts VALUES(?,?,?,?,?,?,?,?,?)').run(c.yardId,c.actorId,c.role,command,key,digest,o.id,json(response),at)
  return {receipt:response,replayed:false}}
 function execute(c0,orderId,command,p,canonical,handler){
  const c=ctxOf(c0);if(!p||typeof p!=='object')bad('指令无效');const key=id(p.clientRequestId,'提交编号')
  if(!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<1)bad('版本无效')
  const digest=sha([orderId,p.expectedVersion,canonical])
  return tx(()=>{
   permit('scope',c,{});const o=get(c,orderId);const before=current(o);permit(command,c,before)
   const r=receipts(c,command,key,digest,orderId);if(r)return r
   if(o.version!==p.expectedVersion)conflict('版本变化，请重新核对')
   const at=now();const out=handler(c,o,at);const updated=bump(o,c,out.patch??{},at)
   return save(c,command,key,digest,updated,out.result??{},before,out.detail,at)
  })
 }
 const state=(o,allowed)=>{if(!allowed.includes(o.state))conflict('当前工单状态不能执行此操作')}
 const activeAuth=o=>{const a=auth(o);if(!a)conflict('未取得授权');return a}
 const noPending=o=>{if(pending(o))conflict('仍有待决定报价，暂停执行')}
 const authEvent=(c,o,a,kind,at)=>db.prepare('INSERT INTO wo_authorization_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(c.yardId,o.id,randomUUID(),kind,a.source_type,a.source_id,a.source_version,json(a),c.actorId,at)
 const replaceAuth=(c,o,{sourceType,sourceId,sourceVersion,fullScope,total},at)=>{
  const old=auth(o),consumed=old?.consumed_minor??0;if(old&&old.source_type!==sourceType)conflict('不得隐式转换合同与报价授权')
  if(total<consumed)conflict('新上限低于已批准实支')
  // Replacement arithmetic is a new TOTAL, not a second additive reservation.
  db.prepare(`INSERT INTO wo_authorizations VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(yard_id,order_id) DO UPDATE SET source_type=excluded.source_type,source_id=excluded.source_id,source_version=excluded.source_version,scope_json=excluded.scope_json,limit_minor=excluded.limit_minor,reserved_minor=excluded.reserved_minor,consumed_minor=excluded.consumed_minor,released_minor=excluded.released_minor`)
    .run(c.yardId,o.id,sourceType,sourceId,sourceVersion,json(fullScope),total,total-consumed,consumed,0)
  const a=auth(o);authEvent(c,o,a,old?'replace':'reserve',at);return a
 }
 const release=(c,o,at)=>{
  const a=activeAuth(o);if(!a.reserved_minor)return
  db.prepare('UPDATE wo_authorizations SET released_minor=released_minor+reserved_minor,reserved_minor=0 WHERE yard_id=? AND order_id=?').run(c.yardId,o.id)
  authEvent(c,o,auth(o),'release',at)
 }
 function create(c0,p){
  const c=ctxOf(c0);if(c.role!=='manager')absent();if(!p||typeof p!=='object')bad('指令无效')
  const issueId=id(p.issueId),responsibleId=id(p.responsibleId),key=id(p.clientRequestId),workScope=scope(p.scope)
  const digest=sha([issueId,responsibleId,workScope])
  return tx(()=>{permit('scope',c,{});const i=resolveIssue(c,issueId)
    if(!i||i.id!==issueId||i.yardId!==c.yardId||!token(i.pointId)||!token(i.originNumber))absent()
    permit('create',c,{yardId:c.yardId,pointId:i.pointId,issueId,responsibleId,scope:workScope})
    const r=receipts(c,'create',key,digest);if(r)return r
    if(db.prepare('SELECT id FROM wo_orders WHERE yard_id=? AND issue_id=?').get(c.yardId,issueId))conflict('此来源已有工单')
    const at=now(),wid=randomUUID()
    db.prepare("INSERT INTO wo_orders VALUES(?,?,?,?,?,?,?,?, 'triage','unreviewed','pending',1,NULL,?,?)").run(c.yardId,wid,i.pointId,issueId,i.originNumber,c.actorId,responsibleId,json(workScope),at,at)
    return save(c,'create',key,digest,get(c,wid),{},null,{issueId},at)
  })
 }
 function dispatchContract(c,w,p){
  const grantId=id(p.grantId),requested=amount(p.limitMinor),fullScope=scope(p.scope)
  return execute(c,w,'dispatch-contract',p,[grantId,requested,fullScope],(c,o,at)=>{
   if(c.role!=='manager')absent();state(o,['triage','waiting-authorization']);noPending(o);if(auth(o))conflict('已授权')
   const g=resolveGrant(c,grantId)
   if(!g||g.id!==grantId||g.yardId!==c.yardId||g.pointId!==o.point_id||g.pricingKind!=='included'||!Number.isSafeInteger(g.version)||g.version<1)absent()
   if(stamp(g.startsAt)>at||stamp(g.expiresAt)<=at)conflict('委托授权期间无效')
   permit('grant-use',c,{...g,orderId:o.id})
   const granted=scope(g.scope);if(!covers(granted,fullScope)||!covers(fullScope,parse(o.scope_json)))conflict('合同范围不足')
   const feeLimit=amount(g.feeLimitMinor);if(!Number.isSafeInteger(g.countLimit)||g.countLimit<1||g.countLimit>100000)conflict('合同次数配置无效')
   const totals=db.prepare(`SELECT COALESCE(sum(u.used_count),0) used,COALESCE(sum(a.reserved_minor+a.consumed_minor),0) locked FROM wo_grant_usage u
      JOIN wo_authorizations a ON a.yard_id=u.yard_id AND a.order_id=u.order_id WHERE u.yard_id=? AND u.grant_id=?`).get(c.yardId,grantId)
   if(totals.used+1>g.countLimit||totals.locked+requested>feeLimit)conflict('合同次数或额度不足')
   replaceAuth(c,o,{sourceType:'contract',sourceId:grantId,sourceVersion:g.version,fullScope,total:requested},at)
   db.prepare('INSERT INTO wo_grant_usage VALUES(?,?,?,?,1)').run(c.yardId,o.id,grantId,g.version)
   return {patch:{state:'ready',scope_json:json(fullScope)},detail:{grantId,grantVersion:g.version,dispatch: true}}
  })
 }
 function createQuote(c,w,p){
  const fullScope=scope(p.scope),line=lines(p.lines),expiresAt=stamp(p.expiresAt),reason=text(p.reason)
  return execute(c,w,'create-quote',p,[fullScope,line,expiresAt,reason],(c,o,at)=>{
   if(c.role!=='manager')absent();state(o,['triage','waiting-authorization','ready','in-progress','progress-paused','rework']);if(pending(o))conflict('已有未决报价')
   if(expiresAt<=at)conflict('报价须有未来有效期')
   const a=auth(o);if(a?.source_type==='contract')conflict('混合合同增项需另行明确授权，当前候选不自动转换')
   if(a&&(!covers(fullScope,parse(a.scope_json))||line.total<a.consumed_minor))conflict('新增版本必须保持原范围，且不低于已批准实支')
   if(!covers(fullScope,parse(o.scope_json)))conflict('报价未覆盖原工作范围')
   const pol=policy(c,o);if(pol.approverId===c.actorId)conflict('发起人不得代批')
   const last=db.prepare('SELECT id,revision FROM wo_quotes WHERE yard_id=? AND order_id=? ORDER BY revision DESC LIMIT 1').get(c.yardId,o.id)
   const qid=randomUUID(),revision=(last?.revision??0)+1
   db.prepare("INSERT INTO wo_quotes VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(c.yardId,qid,o.id,revision,last?.id??null,c.actorId,pol.approverId,pol.ref,json(fullScope),json(line.values),line.total,expiresAt,'draft',reason,at)
   return {patch:{state:a?'progress-paused':'waiting-authorization'},result:{quoteId:qid,revision,oldLimitMinor:a?.limit_minor??0,newTotalMinor:line.total,changeMinor:line.total-(a?.limit_minor??0)},detail:{scope:fullScope,reason}}
  })
 }
 function submitQuote(c,w,p){
  const qid=id(p.quoteId),revision=p.revision
  return execute(c,w,'submit-quote',p,[qid,revision],(c,o,at)=>{
   if(c.role!=='manager')absent();const q=quote(o,qid);if(q.revision!==revision||q.state!=='draft'||q.author_id!==c.actorId||q.expires_at<=at)conflict('报价不再可提交')
   const pol=policy(c,o);if(pol.approverId!==q.approver_id||pol.ref!==q.policy_ref)conflict('审批授权已变化')
   db.prepare("UPDATE wo_quotes SET state='pending' WHERE yard_id=? AND id=?").run(c.yardId,qid)
   return {result:{quoteId:qid,revision,state:'pending',authorization:false}}
  })
 }
 function decideQuote(c,w,p){
  const qid=id(p.quoteId),rev=p.revision,decision=p.decision,reason=text(p.reason,500,true)
  if(!['approved','rejected'].includes(decision))bad('决定无效')
  return execute(c,w,'decide-quote',p,[qid,rev,decision,reason],(c,o,at)=>{
   const q=quote(o,qid),pol=policy(c,o)
   if(q.revision!==rev||q.state!=='pending'||q.expires_at<=at)conflict('报价已变化、超期或不再待决定')
   if(c.role!=='owner'||c.actorId!==q.approver_id||c.actorId!==pol.approverId||q.policy_ref!==pol.ref||c.actorId===q.author_id)absent()
   const prior=auth(o)
   db.prepare("INSERT INTO wo_decisions VALUES(?,?,?,?,?,?)").run(c.yardId,qid,c.actorId,decision,at,reason)
   db.prepare('UPDATE wo_quotes SET state=? WHERE yard_id=? AND id=?').run(decision,c.yardId,qid)
   if(decision==='rejected')return {patch:{state:prior?'progress-paused':'waiting-authorization'},result:{quoteId:qid,revision:rev,authorized:false,oldAuthorizationPreserved:!!prior}}
   if(prior?.source_type==='quote')db.prepare("UPDATE wo_quotes SET state='superseded' WHERE yard_id=? AND id=? AND state='approved'").run(c.yardId,prior.source_id)
   const fullScope=parse(q.scope_json)
   replaceAuth(c,o,{sourceType:'quote',sourceId:qid,sourceVersion:rev,fullScope,total:q.total_minor},at)
   return {patch:{state:'ready',scope_json:q.scope_json},result:{quoteId:qid,revision:rev,authorized:true,limitMinor:q.total_minor,approvedBy:c.actorId,approvedAt:at,payment:false}}
  })
 }
 function askQuote(c,w,p){
  const qid=id(p.quoteId),question=text(p.question)
  return execute(c,w,'ask-quote',p,[qid,question],(c,o,at)=>{
   const q=quote(o,qid),pol=policy(c,o)
   if(q.state!=='pending'||q.expires_at<=at||q.policy_ref!==pol.ref)conflict('该报价不再待确认')
   if(c.role!=='owner'||c.actorId!==q.approver_id||c.actorId!==pol.approverId||c.actorId===q.author_id)absent()
   const questionId=randomUUID()
   db.prepare('INSERT INTO wo_quote_questions VALUES(?,?,?,?,?,?,NULL,NULL,NULL)').run(c.yardId,qid,questionId,c.actorId,question,at)
   return {result:{questionId,quoteId:qid,authorization:false,payment:false}}
  })
 }
 function replyQuote(c,w,p){
  const qid=id(p.quoteId),questionId=id(p.questionId),answer=text(p.answer)
  return execute(c,w,'reply-quote',p,[qid,questionId,answer],(c,o,at)=>{
   const q=quote(o,qid)
   if(q.state!=='pending'||q.expires_at<=at)conflict('该报价不再待确认')
   if(c.role!=='manager'||c.actorId!==q.author_id)absent()
   const r=db.prepare('UPDATE wo_quote_questions SET answer=?,answered_by=?,answered_at=? WHERE yard_id=? AND quote_id=? AND id=? AND answer IS NULL').run(answer,c.actorId,at,c.yardId,qid,questionId)
   if(r.changes!==1)conflict('询问不存在或已回复')
   return {result:{questionId,quoteId:qid,authorization:false,payment:false}}
  })
 }
 function cancelQuote(c,w,p,mode){
  const qid=id(p.quoteId),reason=text(p.reason)
  return execute(c,w,mode+'-quote',p,[qid,reason],(c,o,at)=>{
   const q=quote(o,qid)
   if(!['pending','draft'].includes(q.state))conflict('报价不再可终止')
   if(mode==='withdraw'&&q.author_id!==c.actorId)absent()
   if(mode==='expire'&&q.expires_at>at)conflict('报价尚未到期')
   db.prepare('UPDATE wo_quotes SET state=? WHERE yard_id=? AND id=?').run(mode==='expire'?'expired':'withdrawn',c.yardId,qid)
   return {patch:{state:auth(o)?'progress-paused':'waiting-authorization'},detail:{quoteId:qid,reason}}
  })
 }
 function start(c,w,p){
  const executeScope=scope(p.scope)
  return execute(c,w,'start',p,executeScope,(c,o,at)=>{
   state(o,['ready','progress-paused','rework']);noPending(o);const a=activeAuth(o)
   if(!covers(parse(a.scope_json),executeScope))conflict('范围未经授权')
   if(c.actorId!==o.responsible_id)absent()
   if(a.source_type==='contract'){
    const g=resolveGrant(c,a.source_id)
    if(!g||g.id!==a.source_id||g.yardId!==c.yardId||g.pointId!==o.point_id||g.version!==a.source_version||g.pricingKind!=='included'||stamp(g.startsAt)>at||stamp(g.expiresAt)<=at||!covers(scope(g.scope),executeScope))conflict('委托授权已变化或失效')
   }
   return {patch:{state:'in-progress',started_at:o.started_at??at},detail:{executeScope}}
  })
 }
 function recordExpense(c,w,p){
  const key=id(p.expenseKey),category=p.category,code=id(p.scopeCode),minor=amount(p.amountMinor,true),evidence=id(p.evidenceRef),incurred=stamp(p.incurredAt)
  if(!cats.has(category))bad('费用类别无效')
  return execute(c,w,'record-expense',p,[key,category,code,minor,evidence,incurred],(c,o,at)=>{
   state(o,['triage','waiting-authorization','ready','in-progress','progress-paused','completion-pending','quality-confirmed','rework','cancelled'])
   if(['settled','not-required','reconciled'].includes(o.finance_state))conflict('既有核账需要另行更正，不能静默增费')
   if(incurred>at)bad('实支发生时刻不可晚于记录时刻')
   proof(c,o,evidence,'expense')
   const old=db.prepare('SELECT * FROM wo_expenses WHERE yard_id=? AND order_id=? AND expense_key=?').get(c.yardId,o.id,key)
   if(old)conflict('该实际费用编号已记录')
   amount(actualTotals(db,o).actualMinor+minor)
   const a=auth(o)
   let approved=!!a&&!!o.started_at&&incurred>=o.started_at&&['in-progress','progress-paused','completion-pending','quality-confirmed','rework'].includes(o.state)&&parse(a.scope_json).some(x=>x.code===code)&&minor<=a.reserved_minor
   // An added scope approved later must not silently authorize an earlier incurred expense.
   if(approved){const e=db.prepare("SELECT rowid AS sequence,at,state_json FROM wo_authorization_events WHERE yard_id=? AND order_id=? AND kind IN ('reserve','replace') AND at<=? ORDER BY at DESC,rowid DESC LIMIT 1").get(c.yardId,o.id,incurred);if(!e)approved=false;else{
      const historic=parse(e.state_json)
      const next=db.prepare("SELECT at FROM wo_authorization_events WHERE yard_id=? AND order_id=? AND kind IN ('reserve','replace') AND rowid>? ORDER BY rowid LIMIT 1").get(c.yardId,o.id,e.sequence)
      const priorTotal=db.prepare('SELECT COALESCE(sum(amount_minor),0) n FROM wo_expenses WHERE yard_id=? AND order_id=? AND authorized=1 AND (? IS NULL OR incurred_at<?)').get(c.yardId,o.id,next?.at??null,next?.at??null).n
      approved=parse(historic.scope_json).some(x=>x.code===code)&&priorTotal+minor<=historic.limit_minor
      if(approved&&historic.source_type==='quote'){const q=quote(o,historic.source_id);approved=parse(q.lines_json).some(x=>x.category===category)}
    }}
   if(approved&&a.source_type==='contract'){const g=resolveGrant(c,a.source_id);approved=!!g&&g.id===a.source_id&&g.yardId===c.yardId&&g.pointId===o.point_id&&g.version===a.source_version&&stamp(g.startsAt)<=incurred&&incurred<stamp(g.expiresAt)}
   // Only facts are stored for unauthorized or over-limit actuals. No automatic retrospective approval.
   db.prepare('INSERT INTO wo_expenses VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(c.yardId,o.id,key,category,code,minor,approved?1:0,evidence,incurred,at,c.actorId)
   if(approved){
    db.prepare('UPDATE wo_authorizations SET reserved_minor=reserved_minor-?,consumed_minor=consumed_minor+? WHERE yard_id=? AND order_id=?').run(minor,minor,c.yardId,o.id)
    authEvent(c,o,auth(o),'consume',at)
   }
   return {result:{expenseKey:key,authorized:approved,actualAmountMinor:minor},detail:{scopeCode:code,category}}
  })
 }
 function complete(c,w,p){
  const done=scope(p.scope),summary=text(p.summary),refs=p.evidenceRefs,noFee=p.noFee
  if(!Array.isArray(refs)||!refs.length||refs.length>30||new Set(refs).size!==refs.length||typeof noFee!=='boolean')bad('完工证据或无费用声明无效')
  refs.forEach(r=>id(r,'完工证据'))
  return execute(c,w,'complete',p,[done,summary,refs,noFee],(c,o,at)=>{
   state(o,['in-progress']);noPending(o);const a=activeAuth(o)
   if(c.actorId!==o.responsible_id)absent()
   if(!covers(parse(a.scope_json),done)||!covers(done,parse(o.scope_json)))conflict('完工范围与授权工单不匹配')
   refs.forEach(r=>proof(c,o,r,'completion'))
   if(noFee&&(a.limit_minor!==0||actualTotals(db,o).actualMinor!==0||o.finance_state==='disputed'))conflict('不能把授权额或实际费用非零标作无费用')
   const pol=policy(c,o)
   const rev=db.prepare('SELECT COALESCE(max(revision),0) n FROM wo_completions WHERE yard_id=? AND order_id=?').get(c.yardId,o.id).n+1
   db.prepare('INSERT INTO wo_completions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(c.yardId,o.id,rev,json(done),summary,json(refs),noFee?1:0,c.actorId,at,pol.reviewerId,pol.reviewRole,pol.ref)
   return {patch:{state:'completion-pending',quality_state:'review-required',...(noFee&&o.finance_state!=='settled'?{finance_state:'not-required'}:{})},result:{completionRevision:rev}}
  })
 }
 function reviewQuality(c,w,p){
  const rev=p.completionRevision,decision=p.decision,reason=text(p.reason,500,decision==='accepted')
  if(!Number.isSafeInteger(rev)||rev<1||!['accepted','rework'].includes(decision))bad('质量决定无效')
  return execute(c,w,'review-quality',p,[rev,decision,reason],(c,o,at)=>{
   state(o,['completion-pending'])
   const d=db.prepare('SELECT * FROM wo_completions WHERE yard_id=? AND order_id=? ORDER BY revision DESC LIMIT 1').get(c.yardId,o.id),pol=policy(c,o)
   if(!d||d.revision!==rev||d.policy_ref!==pol.ref||d.reviewer_id!==pol.reviewerId||d.review_role!==pol.reviewRole)conflict('完工或验收规则已变化')
   if(c.actorId!==d.reviewer_id||c.role!==d.review_role||c.actorId===d.actor_id&&(c.role==='owner'||auth(o)?.source_type!=='contract'))absent()
   db.prepare('INSERT INTO wo_reviews VALUES(?,?,?,?,?,?,?,?)').run(c.yardId,o.id,rev,c.role,decision,c.actorId,at,reason)
   return {patch:{quality_state:decision,state:decision==='accepted'?'quality-confirmed':'rework'},result:{qualityKind:c.role,completionRevision:rev}}
  })
 }
 function dispute(c,w,p){
  const reason=text(p.reason)
  return execute(c,w,'dispute-fee',p,reason,(c,o,at)=>{
   if(o.finance_state==='settled'||o.state==='closed'||o.finance_state==='not-required')conflict('当前费用状态不能提出此项异议')
   if(c.role!=='owner'||policy(c,o).approverId!==c.actorId)absent()
   const disputeId=randomUUID();db.prepare('INSERT INTO wo_disputes VALUES(?,?,?,?,?,?,NULL)').run(c.yardId,o.id,disputeId,reason,c.actorId,at)
   return {patch:{finance_state:'disputed'},result:{disputeId}}
  })
 }
 function reconcile(c,w,p){
  const total=amount(p.actualTotalMinor),evidence=id(p.evidenceRef),resolution=p.resolutionRef===undefined||p.resolutionRef===null?null:id(p.resolutionRef)
  return execute(c,w,'reconcile',p,[total,evidence,resolution],(c,o,at)=>{
   state(o,['completion-pending','quality-confirmed','rework','cancelled'])
   if(!['pending','disputed'].includes(o.finance_state))conflict('当前账务不可发起核对')
   if(c.actorId!==o.responsible_id||c.role!=='manager')absent()
   const actual=actualTotals(db,o),a=activeAuth(o)
   if(actual.actualMinor!==total||actual.unapprovedMinor||a.consumed_minor!==total)conflict('尚有未授权实支或核对金额不符')
   proof(c,o,evidence,'reconciliation')
   const open=db.prepare('SELECT count(*) n FROM wo_disputes WHERE yard_id=? AND order_id=? AND settlement_id IS NULL').get(c.yardId,o.id).n
   if(open&&!resolution)conflict('费用异议尚缺双方核对依据')
   if(resolution)proof(c,o,resolution,'dispute-resolution')
   const rid=randomUUID(),pol=policy(c,o)
   if(pol.approverId===c.actorId)conflict('核账发起人不得代替确认方')
   db.prepare('INSERT INTO wo_reconciliations VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL)').run(c.yardId,o.id,rid,total,evidence,resolution,c.actorId,at,pol.approverId,pol.ref)
   return {patch:{finance_state:'reconciled'},result:{reconciliationId:rid,actualTotalMinor:total}}
  })
 }
 function settle(c,w,p){
  const rid=id(p.reconciliationId)
  return execute(c,w,'confirm-settlement',p,rid,(c,o,at)=>{
   if(o.finance_state!=='reconciled')conflict('账务未完成核对')
   const r=db.prepare('SELECT * FROM wo_reconciliations WHERE yard_id=? AND order_id=? AND id=?').get(c.yardId,o.id,rid)
   const latest=db.prepare('SELECT id FROM wo_reconciliations WHERE yard_id=? AND order_id=? ORDER BY rowid DESC LIMIT 1').get(c.yardId,o.id)
   if(!r||latest?.id!==rid||r.confirmed_by)conflict('核账版本无效')
   const pol=policy(c,o);if(c.role!=='owner'||c.actorId!==pol.approverId||c.actorId!==r.approver_id||pol.ref!==r.policy_ref||c.actorId===r.proposed_by)absent()
   const actual=actualTotals(db,o);if(actual.actualMinor!==r.total_minor||actual.unapprovedMinor||activeAuth(o).consumed_minor!==r.total_minor)conflict('实际费用已变化')
   db.prepare('UPDATE wo_reconciliations SET confirmed_by=?,confirmed_at=? WHERE yard_id=? AND id=?').run(c.actorId,at,c.yardId,rid)
   db.prepare('UPDATE wo_disputes SET settlement_id=? WHERE yard_id=? AND order_id=? AND settlement_id IS NULL').run(rid,c.yardId,o.id)
   release(c,o,at)
   return {patch:{finance_state:'settled'},result:{reconciliationId:rid,actualTotalMinor:r.total_minor,payment:false}}
  })
 }
 function close(c,w,p){
  return execute(c,w,'close',p,null,(c,o,at)=>{
   state(o,['quality-confirmed']);if(o.quality_state!=='accepted'||!['not-required','settled'].includes(o.finance_state))conflict('质量或账务尚未完成')
   const a=auth(o);if(a?.reserved_minor)conflict('额度尚未释放')
   return {patch:{state:'closed'}}
  })
 }
 function cancel(c,w,p){
  const reason=text(p.reason)
  return execute(c,w,'cancel',p,reason,(c,o,at)=>{
   state(o,['triage','waiting-authorization','ready','in-progress','progress-paused','rework','completion-pending'])
   db.prepare("UPDATE wo_quotes SET state='withdrawn' WHERE yard_id=? AND order_id=? AND state IN ('draft','pending')").run(c.yardId,o.id)
   if(auth(o))release(c,o,at)
   const a=actualTotals(db,o)
   if(!o.started_at&&!a.expenseCount)db.prepare('UPDATE wo_grant_usage SET used_count=0 WHERE yard_id=? AND order_id=?').run(c.yardId,o.id)
   // Cancellation does not delete actual records or claim quality/finance completion.
   return {patch:{state:'cancelled',...(!a.expenseCount&&o.finance_state!=='disputed'?{finance_state:'not-required'}:{})},detail:{reason}}
  })
 }
 function read(c0,w){const c=ctxOf(c0);permit('scope',c,{});const o=get(c,w);const out=current(o);permit('read',c,out);return out}
 function readQuote(c0,w,qid){const c=ctxOf(c0);permit('scope',c,{});const o=get(c,w);permit('read',c,current(o));const q=quote(o,qid)
  return {id:q.id,revision:q.revision,authorId:q.author_id,approverId:q.approver_id,scope:parse(q.scope_json),lines:parse(q.lines_json),totalMinor:q.total_minor,expiresAt:q.expires_at,state:q.state,reason:q.reason,decidable:q.state==='pending'&&q.expires_at>now()&&c.role==='owner'&&c.actorId===q.approver_id&&c.actorId!==q.author_id&&policy(c,o).ref===q.policy_ref&&policy(c,o).approverId===q.approver_id}
 }
 return {create,dispatchContract,createQuote,submitQuote,decideQuote,askQuote,replyQuote,withdrawQuote:(c,w,p)=>cancelQuote(c,w,p,'withdraw'),expireQuote:(c,w,p)=>cancelQuote(c,w,p,'expire'),start,recordExpense,complete,reviewQuality,dispute,reconcile,settle,close,cancel,read,readQuote}
}
