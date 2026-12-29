import {mandateRow,serviceAuthorization} from './onboarding.mjs'
import {custodyRead} from './custody.mjs'
import {readableOrders} from './workorder-http.mjs'
import {issueStatus} from './issue-resolution.mjs'
import {listRequests} from './lifecycle.mjs'

const clock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const local=at=>clock.format(new Date(at)).replace(' ','T')
const validDate=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d
function designated(db,c){
 const y=db.prepare('SELECT * FROM onboarding_yards WHERE yard_id=?').get(c.yard.id)
 return y&&(c.role==='owner'?y.owner_id:c.role==='manager'?y.manager_id:null)===c.i.id?y:null
}
function summary(db,y,at){
 const yardId=y.yard_id,today=local(at).slice(0,10)
 const latest=db.prepare('SELECT * FROM mandate_versions WHERE yard_id=? ORDER BY revision DESC LIMIT 1').get(yardId)
 const auth=serviceAuthorization(db,yardId,at)
 const version=latest?mandateRow(db,latest):null
 const signed=version?.state==='confirmed'&&version.confirmedBy===y.owner_id
 const dated=signed&&validDate(version.effectiveFrom)&&validDate(version.effectiveTo)
 const daysToEnd=dated?(Date.parse(version.effectiveTo)-Date.parse(today))/86400000:null
 const status=!version?'missing':!signed?'unconfirmed':!dated?'unknown':today<version.effectiveFrom?'future':
  daysToEnd<0?'expired':!y.activated_at?'inactive':!auth.effective?'check':daysToEnd===0?'last-day':'effective'
 return {yardId,asOf:at,today,version,status,daysToEnd,activatedAt:y.activated_at,
  authorizationEffective:auth.effective,authorizationReason:auth.reason,ownerId:y.owner_id,managerId:y.manager_id}
}
export function homeMandate(db,c){
 const y=designated(db,c)
 return y?summary(db,y,new Date().toISOString()):null
}
function tasks(db,s,cutoff,active){
 const slot=local(s.asOf)
 return db.prepare(`SELECT t.id,t.version,t.plan_id planId,t.point_id pointId,t.service_code serviceCode,t.current_slot slot,
 t.state,t.assignee_id assigneeId,t.backup_id backupId,c.mandate_id mandateId,c.revision configRevision,
 c.enabled,p.state planState,EXISTS(SELECT 1 FROM inspection_links l WHERE l.yard_id=t.yard_id AND l.occurrence_id=t.id) linked,
 c.revision=(SELECT max(v.revision) FROM service_configs v WHERE v.yard_id=t.yard_id AND v.point_id=t.point_id AND v.service_code=t.service_code) latest
 FROM task_occurrences t LEFT JOIN service_configs c ON c.yard_id=t.yard_id AND c.id=t.config_id
 LEFT JOIN plan_previews p ON p.yard_id=t.yard_id AND p.id=t.plan_id
 WHERE t.yard_id=? ORDER BY t.current_slot,t.id`).all(s.yardId).map(t=>{
  const date=t.slot.slice(0,10)
  const group=['reviewed','cancelled'].includes(t.state)?'history':
   t.state==='in-progress'?'ongoing':t.state==='paused'?'paused':
   t.state!=='scheduled'?'review':t.linked?'linked':t.slot<=slot?'due':
   date<cutoff?'before-cutoff':!s.authorizationEffective||t.mandateId!==s.version?.id||date>s.version.effectiveTo||
   !t.enabled||!t.latest||t.planState!=='published'||!active(t.assigneeId)||t.backupId&&!active(t.backupId)?'check':'future'
  return {...t,group,linked:!!t.linked,overdue:t.state==='scheduled'&&t.slot<slot,
   assigneeActive:active(t.assigneeId),backupActive:t.backupId?active(t.backupId):null}
 })
}
function financial(db,c,deps){
 const yard=c.yard.id
 return readableOrders(db,c,deps).map(order=>{
  const rows=sql=>db.prepare(sql).all(yard,order.id)
  const expenses=rows(`SELECT expense_key expenseKey,amount_minor amountMinor,category,scope_code scopeCode,
   authorized,incurred_at incurredAt,recorded_at recordedAt FROM wo_expenses WHERE yard_id=? AND order_id=? ORDER BY incurred_at,expense_key`)
  const quotes=rows(`SELECT q.id,q.revision,q.total_minor totalMinor,q.expires_at expiresAt,q.state,q.created_at createdAt,
   d.decision,d.at decidedAt FROM wo_quotes q LEFT JOIN wo_decisions d ON d.yard_id=q.yard_id AND d.quote_id=q.id
   WHERE q.yard_id=? AND q.order_id=? ORDER BY q.revision`)
  const accounts=rows('SELECT id,total_minor totalMinor,at,confirmed_at confirmedAt FROM wo_reconciliations WHERE yard_id=? AND order_id=? ORDER BY rowid')
  const disputes=rows('SELECT id,raised_at raisedAt,settlement_id settlementId FROM wo_disputes WHERE yard_id=? AND order_id=? ORDER BY raised_at,id')
  const usage=rows('SELECT grant_version grantVersion,used_count usedCount FROM wo_grant_usage WHERE yard_id=? AND order_id=?')
  const history=rows('SELECT kind,source_type sourceType,source_id sourceId,source_version sourceVersion,at,state_json FROM wo_authorization_events WHERE yard_id=? AND order_id=? ORDER BY rowid')
   .map(({state_json,...event})=>{
    const a=JSON.parse(state_json)
    return {...event,limitMinor:a.limit_minor??null,reservedMinor:a.reserved_minor??null,consumedMinor:a.consumed_minor??null,releasedMinor:a.released_minor??null}
   })
  const settled=['settled','not-required'].includes(order.finance)
  const group=['closed','cancelled'].includes(order.state)&&settled&&!order.authorization?.reservedMinor?'history':
   ['in-progress','rework'].includes(order.state)?'ongoing':'review'
  // A cancellation can also be not-required. Match acceptance to the latest completion.
  const known=expenses.length>0||(
   order.finance==='not-required'&&order.quality==='accepted'&&['quality-confirmed','closed'].includes(order.state)&&
   rows(`SELECT c.no_fee,r.decision FROM wo_completions c LEFT JOIN wo_reviews r
    ON r.yard_id=c.yard_id AND r.order_id=c.order_id AND r.completion_revision=c.revision
    WHERE c.yard_id=? AND c.order_id=? ORDER BY c.revision DESC LIMIT 1`)
    .some(r=>r.no_fee===1&&r.decision==='accepted'))
  return {...order,group,expenses,quotes,accounts,disputes,usage,history,financePending:!settled,
   actualMinor:known?order.actualMinor:null,unapprovedMinor:known?order.unapprovedMinor:null}
 })
}
function impact(db,c,s,cutoff,deps){
 const yard=s.yardId,manager=c.role==='manager'
 const members=db.prepare(`SELECT identity_id id,role,active,expires_at expiresAt FROM memberships
  WHERE yard_id=? AND ((role='manager' AND identity_id=?) OR (role='owner' AND identity_id=?))`).all(yard,s.managerId,s.ownerId)
  .map(m=>({...m,valid:!!m.active&&(!m.expiresAt||m.expiresAt>s.asOf)}))
 const activeIds=new Set(db.prepare("SELECT identity_id id FROM memberships WHERE yard_id=? AND role='manager' AND active=1 AND (expires_at IS NULL OR expires_at>?)").all(yard,s.asOf).map(m=>m.id))
 const occurrences=tasks(db,s,cutoff,id=>activeIds.has(id))
 const handovers=db.prepare(`SELECT * FROM handover_versions WHERE yard_id=? AND (?=1 OR state NOT IN ('draft','superseded')) ORDER BY revision DESC`)
  .all(yard,manager?1:0).map(r=>{
   const {contentRevision,custodyDeclaration,custodyReason,custody}=custodyRead(db,r)
   const photos=db.prepare('SELECT count(*) n FROM handover_evidence WHERE yard_id=? AND handover_id=?').get(yard,r.id).n
   return {id:r.id,revision:r.revision,state:r.state,confirmedAt:r.confirmed_at,contentRevision,custodyDeclaration,custodyReason,custody,photos}
  })
 const labels=manager?db.prepare(`SELECT s.point_id pointId,s.active,coalesce(l.state,CASE WHEN s.active THEN 'pending-check' ELSE 'disabled' END) state
  FROM scan_codes s LEFT JOIN label_records l ON l.yard_id=s.yard_id AND l.code=s.code WHERE s.yard_id=? ORDER BY s.point_id,s.rowid`).all(yard):null
 const requests=listRequests(db,c).filter(r=>['awaiting-reply','accepted','reschedule-proposed'].includes(r.status))
  .map(({id,title,version,status,assignedManagerId,needsAssignment,pendingHandoff,replyDueAt,overdue})=>({id,title,version,status,assignedManagerId,needsAssignment,pendingHandoff,replyDueAt,overdue}))
 const issues=db.prepare('SELECT yard_id,id,point_id pointId,assigned_id assignedId,status,version,priority FROM issues WHERE yard_id=? ORDER BY created_at,id').all(yard)
  .filter(r=>issueStatus(db,r)!=='resolved')
 const reports=db.prepare("SELECT count(*) n FROM report_versions WHERE yard_id=? AND state='published'").get(yard).n
 return {cutoff,occurrences,requests,issues,orders:financial(db,c,deps),members,labels,handovers,reports}
}
export function readLedger(db,req,{context,fail,deps},preview){
 db.exec('BEGIN')
 try{
  const c=context(db,req),y=designated(db,c)
  if(!y)fail(403,'FORBIDDEN','仅本院当前指定双方可查看台账。')
  const s=summary(db,y,new Date().toISOString())
  const params=new URL(req.url,'http://localhost').searchParams
  if([...params.keys()].some(k=>!preview||k!=='date')||params.getAll('date').length>1)
   fail(400,'INVALID_INPUT','仅影响预览可指定一个核对日期。')
  const date=params.get('date')??s.today
  if(!validDate(date)||date<s.today)fail(400,'INVALID_INPUT','请选择今天或之后的有效日期。')
  const data={...(preview?{impact:impact(db,c,s,date,deps)}:{}),versions:db.prepare('SELECT * FROM mandate_versions WHERE yard_id=? ORDER BY revision DESC').all(c.yard.id).map(r=>mandateRow(db,r))}
  context(db,req)
  db.exec('COMMIT')
  return {...s,role:c.role,...data}
 }catch(e){db.exec('ROLLBACK');throw e}
}
