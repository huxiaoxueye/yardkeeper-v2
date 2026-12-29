// A date selects scheduled occurrences, never an inferred visit.
const terminal=new Set(['paused','cancelled'])
function stateOf(t,o,ambiguous){
 if(terminal.has(t.state))return t.state
 if(t.observation_id&&!o)return 'uncertain'
 if(o){
  if(o.point_id!==t.point_id)return 'uncertain'
  if(t.state==='not-inspected'||o.result==='not-inspected'||o.safe_reason&&o.result==='urgent')return 'not-inspected'
  return ['review-pending','reviewed'].includes(t.state)?t.state:'uncertain'
 }
 if(ambiguous)return 'ambiguous'
 return ['scheduled','in-progress'].includes(t.state)?t.state:'uncertain'
}
const fact=o=>({id:o.id,result:o.result,businessDate:o.business_date,observedAt:o.observed_at,recheckDate:o.recheck_date})
export function progress(db,c,params,{fail,today,eligibleConfig,activeMember,taskAccess,evidenceValid}){
 const yard=c.yard.id,id=c.i.id,date=params.get('date')??today
 if([...params.keys()].some(k=>k!=='date')||params.getAll('date').length>1||
  !/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
  fail(400,'INVALID_INPUT','请选择有效的北京时间日期。')
 const manager=c.role==='manager'
 const designated=manager&&db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(yard)?.manager_id===id
 const all=c.role==='owner'||designated
 const tasks=db.prepare(`SELECT t.*,p.name AS point_name,l.observation_id
 FROM task_occurrences t JOIN points p ON p.yard_id=t.yard_id AND p.id=t.point_id
 LEFT JOIN inspection_links l ON l.yard_id=t.yard_id AND l.occurrence_id=t.id AND l.active=1
 WHERE t.yard_id=? AND substr(t.current_slot,1,10)=? AND (? OR t.assignee_id=? OR t.backup_id=?)
 ORDER BY t.current_slot,t.id`).all(yard,date,+all,id,id)
 const linked=db.prepare("SELECT * FROM inspection_observations WHERE yard_id=? AND id=? AND status='active'")
 // A returned observation keeps its history. Neither its old link nor a corrected record is a fresh completion.
 const loose=db.prepare(`SELECT o.*,p.name AS point_name,
 EXISTS(SELECT 1 FROM inspection_links old WHERE old.yard_id=o.yard_id AND old.observation_id=o.id) AS detached
 FROM inspection_observations o JOIN points p ON p.yard_id=o.yard_id AND p.id=o.point_id
 WHERE o.yard_id=? AND o.status='active' AND (? OR o.actor_id=?)
 AND NOT EXISTS(SELECT 1 FROM inspection_links l WHERE l.yard_id=o.yard_id AND l.observation_id=o.id AND l.active=1)
 AND (o.business_date=? OR (o.matching='needs-selection' AND o.business_date>?))
 ORDER BY o.submitted_at,o.id`).all(yard,+all,id,date,date)
 const ambiguous=new Set(),unlinked=[]
 for(const o of loose){
  const kind=o.detached?'returned':o.matching==='no-match'?'temporary':'ambiguous'
  if(kind==='ambiguous')for(const candidate of JSON.parse(o.candidate_ids_json))ambiguous.add(candidate)
  if(o.business_date===date)unlinked.push({...fact(o),yardId:yard,pointId:o.point_id,pointName:o.point_name,kind})
 }
 const items=tasks.map(t=>{
  const o=t.observation_id?linked.get(yard,t.observation_id):null
  const historical=stateOf(t,o,ambiguous.has(t.id))
  const status=historical==='reviewed'&&!evidenceValid(t,o)?'evidence-check':historical
  const assignment=!manager?'owner':t.assignee_id===id?'assignee':t.backup_id===id?'backup':'manager'
  const open=!terminal.has(status)&&!['reviewed','uncertain','evidence-check'].includes(status)
  const qualified=open&&!!eligibleConfig(db,yard,t.point_id,t.config_id)&&activeMember(db,yard,t.assignee_id,'manager')
  const review=qualified&&status==='review-pending'&&taskAccess(db,c,t).allowedActions.length>0
  const canOpen=manager&&qualified&&(review||assignment==='assignee'&&date<=today&&status!=='review-pending')
  return {id:t.id,yardId:yard,pointId:t.point_id,pointName:t.point_name,serviceCode:t.service_code,slot:t.current_slot,
   version:t.version,state:t.state,status,assignment,overdue:date<today&&open,qualificationCheck:open&&!qualified,canOpen,
   observation:o&&o.point_id===t.point_id?fact(o):null}
 })
 const counts={total:items.length,reviewedNormal:0,byStatus:{}}
 for(const t of items){
  counts.byStatus[t.status]=(counts.byStatus[t.status]||0)+1
  if(t.status==='reviewed'&&t.observation?.result==='normal'&&t.observation.observedAt)counts.reviewedNormal++
 }
 return {yardId:yard,actorId:id,role:c.role,date,today,counts,items,unlinked}
}
