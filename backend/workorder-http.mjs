import {sendPreview} from './private-preview.mjs'
import {frequencyReview,validWorkCode as idOk} from './frequency.mjs'
import {issueStatus} from './issue-resolution.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {createWorkOrderStore,workorderSql,WorkError} from './workorder.mjs'
const extraSql=`
CREATE TABLE v04_workorder_migrations(name TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL);
CREATE TABLE wo_evidence_drafts(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,id TEXT NOT NULL,point_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),
 kind TEXT NOT NULL CHECK(kind IN ('expense','completion','reconciliation','dispute-resolution','before','progress','after')),
 title TEXT NOT NULL,order_version INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('open','submitted','abandoned')),created_at TEXT NOT NULL,
 PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE wo_evidence(
 yard_id TEXT NOT NULL,order_id TEXT NOT NULL,attachment_id TEXT NOT NULL,point_id TEXT NOT NULL,draft_id TEXT NOT NULL,
 kind TEXT NOT NULL,title TEXT NOT NULL,recorded_by TEXT NOT NULL REFERENCES identities(id),recorded_at TEXT NOT NULL,
 PRIMARY KEY(yard_id,attachment_id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id),
 FOREIGN KEY(yard_id,attachment_id,point_id) REFERENCES attachments(yard_id,id,point_id),
 FOREIGN KEY(yard_id,draft_id) REFERENCES wo_evidence_drafts(yard_id,id)
);
CREATE TRIGGER wo_source_point_before_insert BEFORE INSERT ON wo_orders
 WHEN NOT EXISTS(SELECT 1 FROM issues i WHERE i.yard_id=NEW.yard_id AND i.id=NEW.issue_id AND i.point_id=NEW.point_id)
 BEGIN SELECT RAISE(ABORT,'work source must match issue point');END;
CREATE TRIGGER wo_source_immutable BEFORE UPDATE OF yard_id,issue_id,point_id ON wo_orders
 WHEN OLD.yard_id<>NEW.yard_id OR OLD.issue_id<>NEW.issue_id OR OLD.point_id<>NEW.point_id
 BEGIN SELECT RAISE(ABORT,'work source immutable');END;
CREATE TRIGGER wo_issue_keep_history BEFORE DELETE ON issues
 WHEN EXISTS(SELECT 1 FROM wo_orders o WHERE o.yard_id=OLD.yard_id AND o.issue_id=OLD.id)
 BEGIN SELECT RAISE(ABORT,'retain referenced issue facts');END;
CREATE TRIGGER wo_issue_location_immutable BEFORE UPDATE OF yard_id,id,point_id ON issues
 WHEN EXISTS(SELECT 1 FROM wo_orders o WHERE o.yard_id=OLD.yard_id AND o.issue_id=OLD.id) AND
 (OLD.yard_id<>NEW.yard_id OR OLD.id<>NEW.id OR OLD.point_id<>NEW.point_id)
 BEGIN SELECT RAISE(ABORT,'retain work source location');END;
CREATE TRIGGER wo_evidence_matches_order BEFORE INSERT ON wo_evidence
 WHEN NOT EXISTS(SELECT 1 FROM wo_orders o JOIN wo_evidence_drafts d ON d.yard_id=o.yard_id AND d.order_id=o.id
   WHERE o.yard_id=NEW.yard_id AND o.id=NEW.order_id AND o.point_id=NEW.point_id AND d.id=NEW.draft_id AND d.point_id=NEW.point_id AND d.kind=NEW.kind)
 BEGIN SELECT RAISE(ABORT,'work evidence must match order and draft');END;
CREATE TABLE wo_evidence_receipts(
 yard_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),operation TEXT NOT NULL,client_id TEXT NOT NULL,
 body_digest TEXT NOT NULL,order_id TEXT NOT NULL,response_json TEXT NOT NULL,at TEXT NOT NULL,
 PRIMARY KEY(yard_id,actor_id,operation,client_id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id)
);
`
const digest=x=>createHash('sha256').update(x).digest('hex'),canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x
export const WORKORDER_SCHEMA_CHECKSUM=digest(workorderSql+'\n'+extraSql+'\npolicy:v04-single-entitlement-evidence-2026-12-29-1')
export function applyWorkorderMigration(db){
 if(!db.isTransaction)throw Error('Workorder migration must run in core transaction')
 db.exec(workorderSql);db.exec(extraSql)
 db.prepare('INSERT INTO v04_workorder_migrations VALUES(?,?,?)').run('workorder-v04-1',WORKORDER_SCHEMA_CHECKSUM,new Date().toISOString())
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Workorder migration foreign key check failed')
}
export function verifyWorkorderMigration(db){
 const a=db.prepare('SELECT name,checksum FROM v04_workorder_migrations').all()
 if(a.length!==1||a[0].name!=='workorder-v04-1'||a[0].checksum!==WORKORDER_SCHEMA_CHECKSUM)throw Error('Unsupported workorder migration')
}
const now=()=>new Date().toISOString()

const miss=()=>{throw new WorkError(404,'WORK_NOT_AVAILABLE','当前院落工单或证据不可用')}
const bad=m=>{throw new WorkError(400,'INVALID_WORK_INPUT',m)}
const con=m=>{throw new WorkError(409,'WORK_CONFLICT',m)}
const shape=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))bad('提交内容字段无效');return v}
const safeId=x=>{if(!idOk(x))bad('编号无效');return x}
const text=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u001f\u007f]/.test(v))bad('说明无效');return v.trim()}
const tx=(db,f)=>{db.exec('BEGIN IMMEDIATE');try{const r=f();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
const roles=new Set(['manager','owner'])
const stages={expense:'observation',completion:'after',reconciliation:'observation','dispute-resolution':'observation',before:'before',progress:'during',after:'after'}
const parse=JSON.parse
const startDate=v=>new Date(v+'T00:00:00+08:00').toISOString()
const endDate=v=>new Date(Date.parse(v+'T00:00:00+08:00')+86400000).toISOString()
const covers=(full,part)=>part.every(x=>full.some(y=>y.code===x.code&&y.description===x.description))
const orderPattern=/^\/api\/work-orders\/([A-Za-z0-9_.:-]{1,120})(?:\/([A-Za-z-]+)(?:\/([A-Za-z0-9_.:-]{1,120})(?:\/([A-Za-z-]+))?)?)?$/
const issuePattern=/^\/api\/issues\/([A-Za-z0-9_.:-]{1,120})\/to-work-order$/
const cmdMap={
 'dispatch-contract':['dispatchContract',['grantId','limitMinor','scope']],
 start:['start',['scope']],expenses:['recordExpense',['expenseKey','category','scopeCode','amountMinor','evidenceRef','incurredAt']],
 complete:['complete',['scope','summary','evidenceRefs','noFee']],review:['reviewQuality',['completionRevision','decision','reason']],
 dispute:['dispute',['reason']],reconcile:['reconcile',['actualTotalMinor','evidenceRef','resolutionRef']],
 settle:['settle',['reconciliationId']],close:['close',[]],cancel:['cancel',['reason']]
}
const quoteMap={submit:['submitQuote',['revision']],decide:['decideQuote',['revision','decision','reason']],ask:['askQuote',['question']],reply:['replyQuote',['questionId','answer']],withdraw:['withdrawQuote',['reason']],expire:['expireQuote',['reason']]}

// Called only with core verified context. Dependencies are imported by the integrating server,
// not derived from request. The v0.3 observation service remains authoritative for source links.
function createService(db,c,{serviceAuthorization,serviceScope,createAttachmentStore,decodeAttachmentBase64,validators,requestBody=null}){
 if([serviceAuthorization,serviceScope,createAttachmentStore,decodeAttachmentBase64].some(x=>typeof x!=='function'))throw Error('Workorder integration dependencies required')
 const ctx={yardId:c.yard.id,actorId:c.i.id,role:c.role}
 const member=(yard,actor,role)=>!!db.prepare('SELECT 1 FROM memberships WHERE yard_id=? AND identity_id=? AND role=? AND active=1 AND (expires_at IS NULL OR expires_at>?)').get(yard,actor,role,now())
 const sessionValid=()=>typeof c.i.tokenHash==='string'&&!!db.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND identity_id=? AND expires_at>?').get(c.i.tokenHash,c.i.id,now())
 const scoped=x=>x.yardId===ctx.yardId&&x.actorId===ctx.actorId&&x.role===ctx.role&&roles.has(x.role)&&sessionValid()&&member(x.yardId,x.actorId,x.role)
 const designated=()=>db.prepare('SELECT * FROM onboarding_yards WHERE yard_id=?').get(ctx.yardId)
 const appointedManager=()=>{const y=designated();return y&&y.manager_id===ctx.actorId&&ctx.role==='manager'&&member(ctx.yardId,ctx.actorId,'manager')}
 const orderRow=wid=>db.prepare('SELECT * FROM wo_orders WHERE yard_id=? AND id=?').get(ctx.yardId,wid)
 const getOrder=wid=>{const o=orderRow(wid);if(!o||!mayRead(o))miss();return o}
 const mayRead=o=>scoped(ctx)&&o.yard_id===ctx.yardId&&(ctx.role==='owner'||ctx.actorId===o.responsible_id||appointedManager())
 const managerFor=o=>scoped(ctx)&&ctx.role==='manager'&&ctx.actorId===o.responsible_id&&appointedManager()
 const issueRow=iid=>db.prepare('SELECT * FROM issues WHERE yard_id=? AND id=?').get(ctx.yardId,iid)
 const issueFacts=(iid,activeOnly=true)=>{
  const issue=issueRow(iid);if(!issue)return []
  return db.prepare(`SELECT s.id,s.observation_id FROM issue_sources s JOIN inspection_observations o ON o.yard_id=s.yard_id AND o.id=s.observation_id
   WHERE s.yard_id=? AND s.issue_id=? AND o.point_id=? AND o.result IN('attention','abnormal','urgent','site-treated') ${activeOnly?"AND o.status='active'":''}`).all(ctx.yardId,iid,issue.point_id)
 }
 const progressFacts=iid=>{
   const i=issueRow(iid);if(!i)return []
   return db.prepare(`SELECT p.id,p.draft_id FROM issue_progress p JOIN observation_drafts d ON d.yard_id=p.yard_id AND d.id=p.draft_id
    WHERE p.yard_id=? AND p.issue_id=? AND d.point_id=? AND d.actor_id=p.actor_id AND d.state='submitted' AND length(trim(p.text))>0
    AND EXISTS(SELECT 1 FROM issue_sources src WHERE src.yard_id=p.yard_id AND src.issue_id=p.issue_id AND src.kind='progress' AND src.actor_id=p.actor_id AND src.at=p.at AND src.note=p.text)`).all(ctx.yardId,iid,i.point_id)
 }
 const hasCurrentFact=iid=>issueFacts(iid).length>0||progressFacts(iid).length>0
 const issueAllowed=r=>!!(r&&r.yard_id===ctx.yardId&&['open','monitoring'].includes(r.status)&&hasCurrentFact(r.id)&&(!r.assigned_id||r.assigned_id===ctx.actorId))
 const linkedOrder=iid=>db.prepare('SELECT * FROM wo_orders WHERE yard_id=? AND issue_id=?').get(ctx.yardId,iid)
 const existingSourceAllowed=iid=>{const o=linkedOrder(iid);return !!(o&&managerFor(o))}
 const resolveIssue=(_c,iid)=>{const i=issueRow(iid);return i&&(issueAllowed(i)||existingSourceAllowed(iid))?{id:i.id,yardId:i.yard_id,pointId:i.point_id,originNumber:i.id}:null}
 function authority(){
  const a=serviceAuthorization(db,ctx.yardId),y=designated()
  if(!a?.effective||!y||!member(ctx.yardId,y.owner_id,'owner')||!member(ctx.yardId,y.manager_id,'manager')||y.owner_id===y.manager_id)return null
  const m=db.prepare("SELECT * FROM mandate_versions WHERE yard_id=? AND id=? AND state='confirmed'").get(ctx.yardId,a.mandateVersionId)
  if(!m||m.confirmed_by!==y.owner_id)return null
  return {a,y,m}
 }
 const grantId=(p,s)=>'grant-'+digest(ctx.yardId+'|'+p+'|'+s).slice(0,40)
 function confirmedGrants(pointId,includeExhausted=false){
  const a=authority();if(!a)return []
  return db.prepare("SELECT * FROM mandate_items WHERE yard_id=? AND mandate_id=? AND point_id=? AND pricing_kind='included'").all(ctx.yardId,a.m.id,pointId).flatMap(row=>{
   const s=serviceScope(db,ctx.yardId,row.point_id,row.service_code)
   // Only an explicitly confirmed TOTAL number, not '每周/按需/一次巡查' or per-period inference.
   const {countLimit}=frequencyReview({serviceCode:row.service_code,scopeDescription:row.scope_description,pricingKind:row.pricing_kind,frequency:row.frequency})
   if(!countLimit||!s.allowed||s.mandateVersionId!==a.m.id||!Number.isSafeInteger(row.fee_limit_minor)||row.fee_limit_minor<0)return []
   const gid=grantId(row.point_id,row.service_code)
   const used=db.prepare(`SELECT COALESCE(sum(u.used_count),0) count,COALESCE(sum(w.reserved_minor+w.consumed_minor),0) fee
    FROM wo_grant_usage u JOIN wo_authorizations w ON w.yard_id=u.yard_id AND w.order_id=u.order_id WHERE u.yard_id=? AND u.grant_id=?`).get(ctx.yardId,gid)
   const remainingCount=countLimit-used.count,remainingMinor=row.fee_limit_minor-used.fee
   if(!includeExhausted&&(remainingCount<=0||remainingMinor<0))return []
   return [{id:gid,yardId:ctx.yardId,pointId:row.point_id,pricingKind:'included',version:a.m.revision,
     startsAt:startDate(a.m.effective_from),expiresAt:endDate(a.m.effective_to),
     scope:[{code:row.service_code,description:row.scope_description}],countLimit,feeLimitMinor:row.fee_limit_minor,remainingCount,remainingMinor,
     acceptanceMode:row.acceptance_mode,mandateVersionId:a.m.id,label:row.scope_description}]
  })
 }
 function resolveGrant(_c,gid){
  const rows=db.prepare('SELECT id FROM points WHERE yard_id=?').all(ctx.yardId)
  for(const p of rows){const g=confirmedGrants(p.id,true).find(x=>x.id===gid);if(g)return g}return null
 }
 function resolvePolicy(_c,r){
  const a=authority();if(!a)return null
  const o=orderRow(r.orderId)
  if(!o||o.point_id!==r.pointId)return null
  const w=db.prepare('SELECT * FROM wo_authorizations WHERE yard_id=? AND order_id=?').get(ctx.yardId,o.id)
  const g=w?.source_type==='contract'?resolveGrant(ctx,w.source_id):null
  // Included service manager review only where explicitly recorded; all extra-charge quotes use designated owner acceptance.
  const reviewRole=g?.acceptanceMode==='manager'?'manager':'owner'
  const reviewerId=reviewRole==='manager'?a.y.manager_id:a.y.owner_id
  const ref='policy-'+digest(JSON.stringify([a.m.id,a.m.revision,a.y.owner_id,a.y.manager_id,reviewRole,reviewerId])).slice(0,40)
  return {yardId:ctx.yardId,ref,approverId:a.y.owner_id,approverRole:'owner',reviewerId,reviewRole}
 }
 const draftRow=did=>db.prepare('SELECT * FROM wo_evidence_drafts WHERE yard_id=? AND id=?').get(ctx.yardId,did)
 function evidenceKindAllowed(o,kind){
  if(!Object.hasOwn(stages,kind)||['closed'].includes(o.state))return false
  if(kind==='completion'||kind==='after'||kind==='progress')return o.state==='in-progress'
  if(kind==='before')return ['triage','waiting-authorization','ready','in-progress','progress-paused'].includes(o.state)
  if(kind==='expense')return ['pending','disputed'].includes(o.finance_state)
  if(kind==='reconciliation'||kind==='dispute-resolution')return ['completion-pending','quality-confirmed','rework','cancelled'].includes(o.state)&&['pending','disputed'].includes(o.finance_state)
  return false
 }
 function validDraft(d){
  const o=d&&orderRow(d.order_id)
  return !!(d&&o&&managerFor(o)&&d.actor_id===ctx.actorId&&d.state==='open'&&d.order_version===o.version&&o.point_id===d.point_id&&evidenceKindAllowed(o,d.kind))
 }
 function sourceRefs(o,activeOnly=true){
  const obs=new Set(issueFacts(o.issue_id,activeOnly).map(r=>r.observation_id))
  const progress=new Set(progressFacts(o.issue_id).map(r=>r.draft_id))
  const raw=db.prepare("SELECT a.id,a.draft_id,l.object_type,l.object_id,l.stage FROM attachments a JOIN attachment_links l ON l.yard_id=a.yard_id AND l.attachment_id=a.id WHERE a.yard_id=? AND a.point_id=? AND (l.object_type='issue' AND l.object_id=? OR l.object_type='observation')").all(ctx.yardId,o.point_id,o.issue_id)
  return [...new Set(raw.filter(r=>r.object_type==='observation'&&obs.has(r.object_id)||r.object_type==='issue'&&r.object_id===o.issue_id&&r.stage==='during'&&progress.has(r.draft_id)).map(r=>r.id))]
 }
 function workLink(wid,aid,kind=null){
  const r=db.prepare('SELECT * FROM wo_evidence WHERE yard_id=? AND order_id=? AND attachment_id=?').get(ctx.yardId,wid,aid)
  if(!r||kind&&r.kind!==kind)return null
  if(!db.prepare("SELECT 1 FROM attachment_links WHERE yard_id=? AND attachment_id=? AND object_type='work_order' AND object_id=? AND stage=? AND point_id=?").get(ctx.yardId,aid,wid,stages[r.kind],r.point_id))return null
  return r
 }
 // Actual shared attachment implementation: private BLOB, MIME/SHA validation and atomically linked.
 const attachments=createAttachmentStore({db,validators,authorize:(act,x,r)=>{
  if(!scoped(x))return false
  if(act==='scope')return true
  if(act==='upload'&&r.replay===true){
   const d=draftRow(r.draftId),o=d&&orderRow(d.order_id)
   return !!(d&&o&&managerFor(o)&&d.actor_id===ctx.actorId&&d.point_id===r.pointId)
  }
  if(['upload','attach'].includes(act))return validDraft(draftRow(r.draftId))
  if(act==='link-target'){const o=orderRow(r.id);return !!(o&&managerFor(o)&&r.type==='work_order'&&r.pointId===o.point_id)}
  if(act==='read'){
   if(r.state==='upload-draft')return validDraft(draftRow(r.draftId))&&r.uploadedBy===ctx.actorId
   const candidates=db.prepare("SELECT DISTINCT order_id FROM wo_evidence WHERE yard_id=? AND attachment_id=?").all(ctx.yardId,r.id)
   if(candidates.some(x=>{const o=orderRow(x.order_id);return o&&mayRead(o)&&!!workLink(o.id,r.id)}))return true
   return db.prepare('SELECT * FROM wo_orders WHERE yard_id=? AND point_id=?').all(ctx.yardId,r.pointId).some(o=>mayRead(o)&&sourceRefs(o,false).includes(r.id))
  }
  return false
 },resolveDraft:(_c,did)=>{const d=draftRow(did);return validDraft(d)?{id:d.id,yardId:d.yard_id,pointId:d.point_id,actorId:d.actor_id,role:'manager'}:null},
 resolveObject:(_c,type,wid)=>{const o=orderRow(wid);return type==='work_order'&&o&&managerFor(o)?{id:o.id,type,yardId:o.yard_id,pointId:o.point_id}:null}})
 const verified=(aid,pointId)=>{try{const a=attachments.readOriginal(ctx,aid).metadata;return a.pointId===pointId&&a.state!=='rejected'&&a.state!=='upload-draft'?a:null}catch{return null}}
 const sourceVerified=o=>sourceRefs(o).filter(aid=>verified(aid,o.point_id))
 const startProof=o=>hasCurrentFact(o.issue_id)&&(sourceVerified(o).length>0||db.prepare("SELECT attachment_id FROM wo_evidence WHERE yard_id=? AND order_id=? AND kind='before'").all(ctx.yardId,o.id).some(r=>!!workLink(o.id,r.attachment_id,'before')&&!!verified(r.attachment_id,o.point_id)))
 function verifyEvidence(_c,r){
  const o=orderRow(r.orderId)
  if(!o||!mayRead(o)||o.point_id!==r.pointId||o.yard_id!==r.yardId)return false
  const e=workLink(o.id,r.ref,r.kind),a=e&&verified(r.ref,o.point_id)
  if(!a)return false
  if(r.kind==='completion'){
   const rework=db.prepare("SELECT at FROM wo_reviews WHERE yard_id=? AND order_id=? AND decision='rework' ORDER BY completion_revision DESC LIMIT 1").get(ctx.yardId,o.id)
   if(!o.started_at||a.receivedAt<o.started_at||rework&&a.receivedAt<=rework.at)return false
  }
  return true
 }
 function reviewEvidence(o){
  const co=db.prepare('SELECT * FROM wo_completions WHERE yard_id=? AND order_id=? ORDER BY revision DESC LIMIT 1').get(ctx.yardId,o.id)
  return !!(co&&parse(co.evidence_json).every(ref=>verifyEvidence(ctx,{yardId:ctx.yardId,pointId:o.point_id,orderId:o.id,ref,kind:'completion'})))
 }
 function reconciliationEvidence(o){
  const r=db.prepare('SELECT * FROM wo_reconciliations WHERE yard_id=? AND order_id=? ORDER BY rowid DESC LIMIT 1').get(ctx.yardId,o.id)
  return !!(r&&verifyEvidence(ctx,{yardId:ctx.yardId,pointId:o.point_id,orderId:o.id,ref:r.evidence_ref,kind:'reconciliation'})&&(!r.resolution_ref||verifyEvidence(ctx,{yardId:ctx.yardId,pointId:o.point_id,orderId:o.id,ref:r.resolution_ref,kind:'dispute-resolution'})))
 }
 function authorize(action,x,r){
  if(!scoped(x))return false
  if(action==='scope')return true
  if(action==='create'){const i=issueRow(r.issueId);return !!(appointedManager()&&i&&(issueAllowed(i)||existingSourceAllowed(i.id))&&r.responsibleId===ctx.actorId)}
  if(action==='grant-use')return !!(appointedManager()&&authority()&&r.yardId===ctx.yardId&&resolveGrant(ctx,r.id))
  const o=orderRow(r.id);if(!o||!mayRead(o))return false
  if(action==='read')return true
  const p=resolvePolicy(x,{orderId:o.id,pointId:o.point_id}),responsible=managerFor(o)
  if(['decide-quote','ask-quote','dispute-fee','confirm-settlement'].includes(action)){
   if(!p||ctx.role!=='owner'||p.approverId!==ctx.actorId)return false
   return action!=='confirm-settlement'||reconciliationEvidence(o)
  }
  if(action==='review-quality')return !!(p&&p.reviewRole===ctx.role&&p.reviewerId===ctx.actorId&&(requestBody?.decision!=='accepted'||reviewEvidence(o)))
  if(!responsible)return false
  if(['dispatch-contract','create-quote','submit-quote','start'].includes(action)&&!p)return false
  if(action==='start'){
   if(!startProof(o))return false
   const a=db.prepare('SELECT * FROM wo_authorizations WHERE yard_id=? AND order_id=?').get(ctx.yardId,o.id)
   if(a?.source_type==='quote'){const q=db.prepare("SELECT * FROM wo_quotes WHERE yard_id=? AND order_id=? AND id=? AND state='approved'").get(ctx.yardId,o.id,a.source_id);if(!q||!p||q.policy_ref!==p.ref||q.approver_id!==p.approverId)return false}
  }
  if(action==='create-quote'){
   const a=authority();if(!a||!db.prepare("SELECT 1 FROM mandate_items WHERE yard_id=? AND mandate_id=? AND point_id=? AND pricing_kind<>'excluded'").get(ctx.yardId,a.m.id,o.point_id))return false
   if(Array.isArray(requestBody?.scope)&&requestBody.scope.some(x=>x&&typeof x.code==='string'&&serviceScope(db,ctx.yardId,o.point_id,x.code).priceKind==='excluded'))return false
  }
  return ['dispatch-contract','create-quote','submit-quote','withdraw-quote','expire-quote','reply-quote','start','record-expense','complete','reconcile','close','cancel'].includes(action)
 }
 const store=createWorkOrderStore({db,authorize,resolveIssue,resolvePolicy,resolveGrant,verifyEvidence})
 const ord=wid=>store.read(ctx,wid)
 function quoteView(o,q){
  const p=resolvePolicy(ctx,{orderId:o.id,pointId:o.point_id}),decidable=!!(p&&q.state==='pending'&&q.expires_at>now()&&ctx.role==='owner'&&ctx.actorId===q.approver_id&&ctx.actorId===p.approverId&&ctx.actorId!==q.author_id&&p.ref===q.policy_ref)
  const receipt=db.prepare("SELECT response_json FROM wo_receipts WHERE yard_id=? AND order_id=? AND command='create-quote'").all(ctx.yardId,o.id).map(r=>parse(r.response_json)).find(r=>r.quoteId===q.id&&r.revision===q.revision&&r.newTotalMinor===q.total_minor&&Number.isSafeInteger(r.oldLimitMinor))
  return {id:q.id,yardId:q.yard_id,orderId:o.id,revision:q.revision,authorId:q.author_id,approverId:q.approver_id,scope:parse(q.scope_json),lines:parse(q.lines_json),totalMinor:q.total_minor,oldLimitMinor:receipt?.oldLimitMinor??null,newTotalMinor:q.total_minor,changeMinor:receipt?receipt.newTotalMinor-receipt.oldLimitMinor:null,expiresAt:q.expires_at,state:q.state,reason:q.reason,decidable}
 }
 function issueView(i){
  const p=db.prepare('SELECT name FROM points WHERE yard_id=? AND id=?').get(ctx.yardId,i.point_id)
  const a=authority()
  const contractScopes=a?db.prepare('SELECT service_code AS code,scope_description AS description,pricing_kind AS pricingKind,frequency,fee_limit_minor AS feeLimitMinor,acceptance_mode AS acceptanceMode FROM mandate_items WHERE yard_id=? AND mandate_id=? AND point_id=? ORDER BY service_code').all(ctx.yardId,a.m.id,i.point_id):[]
  return {id:i.id,yardId:i.yard_id,pointId:i.point_id,originNumber:i.id,title:i.description,pointName:p?.name??null,status:issueStatus(db,i),contractScopes,hasCurrentFact:hasCurrentFact(i.id)}
 }
 function list(){
  const orders=db.prepare('SELECT * FROM wo_orders WHERE yard_id=? ORDER BY created_at DESC,id').all(ctx.yardId).filter(mayRead).map(o=>ord(o.id))
  const eligible=appointedManager()?db.prepare('SELECT * FROM issues WHERE yard_id=? ORDER BY created_at DESC,id').all(ctx.yardId).filter(i=>issueAllowed(i)&&!db.prepare('SELECT 1 FROM wo_orders WHERE yard_id=? AND issue_id=?').get(ctx.yardId,i.id)).map(issueView):[]
  const managers=appointedManager()?db.prepare('SELECT id,name FROM identities WHERE id=?').all(ctx.actorId):[]
  return {yardId:ctx.yardId,orders,allowedActions:eligible.length&&managers.length?['create']:[],eligibleIssues:eligible,managers}
 }
 function options(o){
  const source=sourceVerified(o).map(id=>({...verified(id,o.point_id),id,kind:'source',title:'原问题证据',yardId:ctx.yardId,pointId:o.point_id,orderId:o.id}))
  const e=db.prepare('SELECT * FROM wo_evidence WHERE yard_id=? AND order_id=? ORDER BY recorded_at,attachment_id').all(ctx.yardId,o.id)
  return [...source,...e.filter(r=>verifyEvidence(ctx,{yardId:ctx.yardId,pointId:o.point_id,orderId:o.id,ref:r.attachment_id,kind:r.kind})).map(r=>({...verified(r.attachment_id,o.point_id),id:r.attachment_id,kind:r.kind,title:r.title,yardId:r.yard_id,pointId:r.point_id,orderId:o.id}))]
 }
 function actions(o,order,quotes,evidence,grants){
  const r=[],add=x=>{if(authorize(x,ctx,order))r.push(x)},p=resolvePolicy(ctx,{orderId:o.id,pointId:o.point_id})
  const pending=quotes.find(x=>['draft','pending'].includes(x.state)),live=pending&&pending.expiresAt>now()
  if(!pending&&!order.authorization&&['triage','waiting-authorization'].includes(o.state)&&grants.length)add('dispatch-contract')
  if(!pending&&order.authorization?.sourceType!=='contract'&&['triage','waiting-authorization','ready','in-progress','progress-paused','rework'].includes(o.state))add('create-quote')
  if(pending?.authorId===ctx.actorId&&ctx.role==='manager'){
   if(pending.state==='draft'&&live)add('submit-quote')
   if(pending.state==='pending'&&live)add('reply-quote')
   add('withdraw-quote');if(!live)add('expire-quote')
  }
  if(quotes.some(q=>q.decidable)){add('decide-quote');add('ask-quote')}
  if(!pending&&order.authorization&&['ready','progress-paused','rework'].includes(o.state)&&evidence.some(x=>x.kind==='source'||x.kind==='before'))add('start')
  if(evidence.some(x=>x.kind==='expense')&&['pending','disputed'].includes(o.finance_state)&&o.state!=='closed')add('record-expense')
  if(p&&!pending&&order.authorization&&o.state==='in-progress'&&evidence.some(x=>x.kind==='completion'))add('complete')
  if(o.state==='completion-pending'&&p)add('review-quality')
  if(!['settled','not-required'].includes(o.finance_state)&&o.state!=='closed')add('dispute-fee')
  if(p&&['completion-pending','quality-confirmed','rework','cancelled'].includes(o.state)&&['pending','disputed'].includes(o.finance_state)&&order.authorization&&order.unapprovedMinor===0&&order.actualMinor===order.authorization.consumedMinor&&evidence.some(x=>x.kind==='reconciliation')&&(o.finance_state!=='disputed'||evidence.some(x=>x.kind==='dispute-resolution')))add('reconcile')
  if(o.finance_state==='reconciled')add('confirm-settlement')
  if(o.state==='quality-confirmed'&&o.quality_state==='accepted'&&['settled','not-required'].includes(o.finance_state)&&order.authorization?.reservedMinor===0)add('close')
  if(['triage','waiting-authorization','ready','in-progress','progress-paused','rework','completion-pending'].includes(o.state))add('cancel')
  return r
 }
 function detail(wid){
  const o=getOrder(wid),order=ord(wid)
  const quotes=db.prepare('SELECT * FROM wo_quotes WHERE yard_id=? AND order_id=? ORDER BY revision').all(ctx.yardId,wid).map(q=>quoteView(o,q))
  const evidenceOptions=options(o)
  const grants=managerFor(o)?confirmedGrants(o.point_id).filter(g=>covers(g.scope,order.scope)).map(g=>({...g,totalFeeLimitMinor:g.feeLimitMinor,feeLimitMinor:g.remainingMinor})): []
  const expenses=db.prepare('SELECT expense_key AS expenseKey,category,scope_code AS scopeCode,amount_minor AS amountMinor,authorized,evidence_ref AS evidenceRef,incurred_at AS incurredAt,recorded_at AS recordedAt,recorded_by AS recordedBy FROM wo_expenses WHERE yard_id=? AND order_id=? ORDER BY incurred_at,expense_key').all(ctx.yardId,wid).map(r=>({...r,authorized:!!r.authorized}))
  const completions=db.prepare('SELECT * FROM wo_completions WHERE yard_id=? AND order_id=? ORDER BY revision').all(ctx.yardId,wid).map(r=>{
   const review=db.prepare('SELECT kind,decision,reviewer_id AS reviewerId,at,reason FROM wo_reviews WHERE yard_id=? AND order_id=? AND completion_revision=?').get(ctx.yardId,wid,r.revision)
   return {revision:r.revision,summary:r.summary,scope:parse(r.scope_json),evidenceRefs:parse(r.evidence_json),noFee:!!r.no_fee,actorId:r.actor_id,at:r.at,review:review??null}
  })
  const questions=db.prepare('SELECT q.id,q.quote_id AS quoteId,q.question,q.asker_id AS askerId,q.asked_at AS askedAt,q.answer,q.answered_by AS answeredBy,q.answered_at AS answeredAt FROM wo_quote_questions q JOIN wo_quotes v ON v.yard_id=q.yard_id AND v.id=q.quote_id WHERE q.yard_id=? AND v.order_id=? ORDER BY q.asked_at,q.id').all(ctx.yardId,wid)
  const disputes=db.prepare('SELECT id,reason,raised_by AS raisedBy,raised_at AS raisedAt,settlement_id AS settlementId FROM wo_disputes WHERE yard_id=? AND order_id=? ORDER BY raised_at,id').all(ctx.yardId,wid)
  const reconciliations=db.prepare('SELECT id,total_minor AS totalMinor,evidence_ref AS evidenceRef,resolution_ref AS resolutionRef,proposed_by AS proposedBy,at,confirmed_by AS confirmedBy,confirmed_at AS confirmedAt FROM wo_reconciliations WHERE yard_id=? AND order_id=? ORDER BY rowid').all(ctx.yardId,wid).map((r,i,a)=>({...r,current:i===a.length-1}))
  const i=issueRow(o.issue_id),issue=i?{...issueView(i),evidenceRefs:evidenceOptions.filter(x=>x.kind==='source').map(x=>x.id),historicalEvidenceRefs:sourceRefs(o,false).filter(id=>!sourceRefs(o).includes(id))}:null
  return {yardId:ctx.yardId,order,allowedActions:actions(o,order,quotes,evidenceOptions,grants),quotes,expenses,completions,questions,disputes,reconciliations,evidenceOptions,grants,issue,evidenceKinds:managerFor(o)?Object.keys(stages).filter(k=>evidenceKindAllowed(o,k)):[]}
 }
 function decisionSummaries(){
  if(!scoped(ctx))return []
  const candidates=db.prepare(`SELECT o.* FROM wo_orders o WHERE o.yard_id=? AND
    (o.state='completion-pending' OR o.finance_state='reconciled' OR EXISTS(
       SELECT 1 FROM wo_quotes q WHERE q.yard_id=o.yard_id AND q.order_id=o.id AND q.state='pending' AND q.expires_at>?))
    ORDER BY o.updated_at DESC,o.id LIMIT 100`).all(ctx.yardId,now())
  const pending=[]
  for(const o of candidates.filter(mayRead)){
   const p=resolvePolicy(ctx,{orderId:o.id,pointId:o.point_id})
   if(!p)continue
   const order=ord(o.id),i=issueRow(o.issue_id),point=db.prepare('SELECT name FROM points WHERE yard_id=? AND id=?').get(ctx.yardId,o.point_id)
   const title=point?.name??i?.description??'工单'
   const base=type=>({id:o.id+':'+type,kind:'work-order',yardId:ctx.yardId,orderId:o.id,decisionType:type,title,version:o.version})
   const q=db.prepare("SELECT * FROM wo_quotes WHERE yard_id=? AND order_id=? AND state='pending' ORDER BY revision DESC LIMIT 1").get(ctx.yardId,o.id)
   if(q&&quoteView(o,q).decidable&&authorize('decide-quote',ctx,order))pending.push({...base('quote'),status:'pending-quote',quoteId:q.id,revision:q.revision,amountMinor:q.total_minor,expiresAt:q.expires_at})
   if(o.state==='completion-pending'&&authorize('review-quality',ctx,order)){
     const co=db.prepare('SELECT * FROM wo_completions WHERE yard_id=? AND order_id=? ORDER BY revision DESC LIMIT 1').get(ctx.yardId,o.id)
     const selfForbidden=co?.actor_id===ctx.actorId&&(ctx.role==='owner'||order.authorization?.sourceType!=='contract')
     if(co&&co.policy_ref===p.ref&&co.reviewer_id===ctx.actorId&&co.review_role===ctx.role&&!selfForbidden&&
        !db.prepare('SELECT 1 FROM wo_reviews WHERE yard_id=? AND order_id=? AND completion_revision=?').get(ctx.yardId,o.id,co.revision)){
       pending.push({...base('quality'),status:'pending-quality-review',completionRevision:co.revision,canApprove:reviewEvidence(o)})
     }
   }
   if(o.finance_state==='reconciled'&&authorize('confirm-settlement',ctx,order)){
     const rec=db.prepare('SELECT * FROM wo_reconciliations WHERE yard_id=? AND order_id=? ORDER BY rowid DESC LIMIT 1').get(ctx.yardId,o.id)
     if(rec&&!rec.confirmed_by&&rec.policy_ref===p.ref&&rec.approver_id===ctx.actorId&&rec.proposed_by!==ctx.actorId&&ctx.role==='owner'&&
        order.actualMinor===rec.total_minor&&order.unapprovedMinor===0&&order.authorization?.consumedMinor===rec.total_minor){
       pending.push({...base('settlement'),status:'pending-settlement-confirmation',reconciliationId:rec.id,amountMinor:rec.total_minor})
     }
   }
  }
  return pending.sort((a,b)=>(a.expiresAt??'9999').localeCompare(b.expiresAt??'9999')).slice(0,20)
 }
 function evidenceReceipt(op,key,body,o){
  const r=db.prepare('SELECT * FROM wo_evidence_receipts WHERE yard_id=? AND actor_id=? AND operation=? AND client_id=?').get(ctx.yardId,ctx.actorId,op,key)
  if(!r)return null
  if(r.order_id!==o.id||r.body_digest!==digest(JSON.stringify(canonical(body))))con('同一证据提交编号已用于不同内容')
  return {...parse(r.response_json),replayed:true}
 }
 function evidenceSave(op,key,body,o,r){
  const response={yardId:ctx.yardId,...r}
  db.prepare('INSERT INTO wo_evidence_receipts VALUES(?,?,?,?,?,?,?,?)').run(ctx.yardId,ctx.actorId,op,key,digest(JSON.stringify(canonical(body))),o.id,JSON.stringify(response),now())
  return {...response,replayed:false}
 }
 function draftEvidence(wid,body){
  shape(body,['kind','title','clientRequestId','expectedVersion']);safeId(body.clientRequestId);const title=text(body.title,120)
  return tx(db,()=>{const o=getOrder(wid);if(!managerFor(o))miss()
   const replay=evidenceReceipt('draft',body.clientRequestId,body,o);if(replay){const d=draftRow(replay.draft?.id);return {...replay,historicalReceipt:!validDraft(d),draft:{...replay.draft,state:d?.state??'unavailable',canWrite:validDraft(d)}}}
   if(!evidenceKindAllowed(o,body.kind)||body.expectedVersion!==o.version)con('当前版本或证据阶段不符')
   const did=randomUUID()
   db.prepare("INSERT INTO wo_evidence_drafts VALUES(?,?,?,?,?,?,?,?, 'open',?)").run(ctx.yardId,o.id,did,o.point_id,ctx.actorId,body.kind,title,o.version,now())
   return evidenceSave('draft',body.clientRequestId,body,o,{draft:{id:did,yardId:ctx.yardId,kind:body.kind,title,orderId:o.id,pointId:o.point_id,orderVersion:o.version,state:'open',canWrite:true}})
  })
 }
 function uploadEvidence(wid,did,p){
  shape(p,['clientRequestId','mimeType','sha256','base64','capturedAt','captureSource','backfillReason'])
  const o=getOrder(wid),d=draftRow(did);safeId(p.clientRequestId)
  if(!d||d.order_id!==wid||!managerFor(o)||d.actor_id!==ctx.actorId)miss()
  const prior=db.prepare("SELECT 1 FROM attachment_receipts WHERE yard_id=? AND actor_id=? AND role=? AND command='upload' AND key=?").get(ctx.yardId,ctx.actorId,ctx.role,p.clientRequestId)
  if(!prior&&!validDraft(d))miss()
  const b={pointId:o.point_id,draftId:did,clientRequestId:p.clientRequestId,mimeType:p.mimeType,bytes:decodeAttachmentBase64(p.base64),sha256:p.sha256,captureSource:p.captureSource,capturedAt:p.capturedAt??null,backfillReason:p.backfillReason}
  const out=attachments.upload(ctx,b);return {yardId:ctx.yardId,...out,...(out.replayed&&!validDraft(d)?{historicalReceipt:true,canWrite:false}:{})}
 }
 function finalizeEvidence(wid,did,p){
  shape(p,['attachmentId','clientRequestId','expectedVersion']);safeId(p.attachmentId);safeId(p.clientRequestId)
  return tx(db,()=>{
   const o=getOrder(wid),d=draftRow(did)
   if(!managerFor(o)||!d||d.order_id!==wid||d.actor_id!==ctx.actorId)miss()
   const replay=evidenceReceipt('finalize',p.clientRequestId,{...p,did},o);if(replay)return replay
   if(!validDraft(d)||p.expectedVersion!==o.version)con('当前版本或证据阶段不符')
   const meta=attachments.readOriginal(ctx,p.attachmentId).metadata
   if(meta.draftId!==did||meta.pointId!==o.point_id||meta.state!=='upload-draft')miss()
   const link=attachments.attachWithin(ctx,p.attachmentId,{objectType:'work_order',objectId:wid,stage:stages[d.kind],clientRequestId:p.clientRequestId})
   const at=now()
   db.prepare('INSERT INTO wo_evidence VALUES(?,?,?,?,?,?,?,?,?)').run(ctx.yardId,wid,p.attachmentId,o.point_id,d.id,d.kind,d.title,ctx.actorId,at)
   db.prepare("UPDATE wo_evidence_drafts SET state='submitted' WHERE yard_id=? AND id=?").run(ctx.yardId,did)
   const before=ord(wid)
   if(db.prepare('UPDATE wo_orders SET version=version+1,updated_at=? WHERE yard_id=? AND id=? AND version=?').run(at,ctx.yardId,wid,o.version).changes!==1)con('工单版本已变化')
   const after=ord(wid)
   db.prepare('INSERT INTO wo_audit VALUES(?,?,?,?,?,?,?,?,?,?)').run(ctx.yardId,wid,randomUUID(),ctx.actorId,ctx.role,'attach-evidence',JSON.stringify(before),JSON.stringify(after),JSON.stringify({attachmentId:p.attachmentId,kind:d.kind}),at)
   return evidenceSave('finalize',p.clientRequestId,{...p,did},o,{receipt:{order:after,attachmentId:p.attachmentId,kind:d.kind,submittedAt:link.receipt.submittedAt}})
  })
 }
 function evidenceDraftRead(wid,did){
  const o=getOrder(wid),d=draftRow(did)
  if(!managerFor(o)||!d||d.order_id!==o.id||d.actor_id!==ctx.actorId)miss()
  const canWrite=validDraft(d)
  const items=canWrite?db.prepare('SELECT id FROM attachments WHERE yard_id=? AND draft_id=? AND uploaded_by=? AND uploader_role=? ORDER BY received_at,id').all(ctx.yardId,did,ctx.actorId,ctx.role).flatMap(x=>{try{return [attachments.readOriginal(ctx,x.id).metadata]}catch{return []}}):[]
  return {yardId:ctx.yardId,draft:{id:d.id,yardId:ctx.yardId,kind:d.kind,title:d.title,orderId:d.order_id,pointId:d.point_id,orderVersion:d.order_version,state:d.state,canWrite},attachments:items}
 }
 function abandonEvidence(wid,did,p){
  shape(p,['clientRequestId','expectedVersion']);safeId(p.clientRequestId)
  return tx(db,()=>{
    const o=getOrder(wid),d=draftRow(did)
    if(!managerFor(o)||!d||d.order_id!==wid||d.actor_id!==ctx.actorId)miss()
    const replay=evidenceReceipt('abandon',p.clientRequestId,{...p,did},o);if(replay)return replay
    if(d.state!=='open'||p.expectedVersion!==o.version)con('草稿已提交或当前工单版本变化')
    db.prepare("UPDATE wo_evidence_drafts SET state='abandoned' WHERE yard_id=? AND id=?").run(ctx.yardId,did)
    return evidenceSave('abandon',p.clientRequestId,{...p,did},o,{receipt:{draftId:did,state:'abandoned',originalsRetained:true}})
  })
 }
 function original(wid,aid){
  const o=getOrder(wid)
  if(!sourceRefs(o,false).includes(aid)&&!workLink(wid,aid))miss()
  return attachments.readOriginal(ctx,aid)
 }
 return {ctx,store,list,detail,decisionSummaries,draftEvidence,uploadEvidence,finalizeEvidence,evidenceDraftRead,abandonEvidence,original,getOrder,quoteView}
}
export function readableOrders(db,c,dependencies){
 const service=createService(db,c,dependencies)
 return db.prepare("SELECT id FROM wo_orders WHERE yard_id=? ORDER BY updated_at DESC,id").all(c.yard.id)
  .map(({id})=>service.store.read(service.ctx,id))
}
export function workorderHomeDecisions(db,c,dependencies){
 return createService(db,c,dependencies).decisionSummaries()
}
export async function dispatchWorkOrder(db,_demo,req,res,{context,json,send,fail,...dependencies}){
 const path=new URL(req.url,'http://localhost').pathname,m=path.match(orderPattern),i=path.match(issuePattern),method=req.method
 if(path!=='/api/work-orders'&&!m&&!i)return false
 if(!['GET','POST'].includes(method))return false
 const {1:wid,2:sub,3:ref,4:operation}=m??[]
 const post=method==='POST'
 if(!post&&i||!post&&m&&sub&&!((sub==='quotes'&&ref&&!operation)||(sub==='evidence'&&ref&&['original','meta','preview'].includes(operation))||(sub==='evidence-drafts'&&ref&&!operation)))return false
 if(post&&!i&&!(m&&((!ref&&sub==='quotes')||(sub==='quotes'&&ref&&Object.hasOwn(quoteMap,operation))||(!ref&&Object.hasOwn(cmdMap,sub))||(sub==='evidence'&&ref==='drafts'&&!operation)||(sub==='evidence-upload'&&ref&&!operation)||(sub==='evidence-finalize'&&ref&&!operation)||(sub==='evidence-abandon'&&ref&&!operation))))return false
 try{
  let c=context(db,req),body=null
  if(post){body=await json(req,sub==='evidence-upload'?12*1024*1024:16384);c=context(db,req)}
  const svc=createService(db,c,{...dependencies,requestBody:body}),ctx=svc.ctx
  let out,status=200
  if(!post&&path==='/api/work-orders')out=svc.list()
  else if(!post&&sub==='evidence'){
   if(operation==='preview')return sendPreview(res,()=>createService(db,context(db,req),dependencies).original(wid,ref))
   const r=svc.original(wid,ref);if(operation==='meta')out={yardId:ctx.yardId,orderId:wid,attachment:r.metadata};else{res.writeHead(200,r.headers);res.end(r.bytes);return true}
  }else if(!post&&sub==='evidence-drafts')out=svc.evidenceDraftRead(wid,ref)
  else if(!post&&sub==='quotes'){
   const d=svc.detail(wid);out=d.quotes.find(q=>q.id===ref);if(!out)miss();out={...out,yardId:ctx.yardId}
  }else if(!post)out=svc.detail(wid)
  else if(i){shape(body,['clientRequestId','responsibleId','scope']);out=svc.store.create(ctx,{...body,issueId:i[1]});status=out.replayed?200:201}
  else if(sub==='evidence')out=svc.draftEvidence(wid,body)
  else if(sub==='evidence-upload')out=svc.uploadEvidence(wid,ref,body)
  else if(sub==='evidence-finalize')out=svc.finalizeEvidence(wid,ref,body)
  else if(sub==='evidence-abandon')out=svc.abandonEvidence(wid,ref,body)
  else{
   const common=['clientRequestId','expectedVersion']
   if(sub==='quotes'&&!ref){shape(body,[...common,'scope','lines','expiresAt','reason']);out=svc.store.createQuote(ctx,wid,body)}
   else if(sub==='quotes'){const [fn,fields]=quoteMap[operation];shape(body,[...common,...fields]);out=svc.store[fn](ctx,wid,{...body,quoteId:ref})}
   else{const [fn,fields]=cmdMap[sub];shape(body,[...common,...fields]);out=svc.store[fn](ctx,wid,body)}
  }
  if(out?.replayed&&out.receipt?.order){
   const live=svc.getOrder(out.receipt.order.id)
   if(live.version!==out.receipt.order.version)out={...out,historicalReceipt:true,currentVersion:live.version}
  }
  send(res,status,{...out,yardId:ctx.yardId});return true
 }catch(e){
  if(e instanceof WorkError||e?.name==='AttachmentError')fail(e.status,e.code,e.message)
  throw e
 }
}
