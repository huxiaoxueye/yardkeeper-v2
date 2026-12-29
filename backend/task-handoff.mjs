// The plan is the original assignment. The occurrence is the live assignment.
// Retained overdue rows do not change version on pause/resume. Bind the
// offer to the append-only plan history as well, independent of wall clocks.
function planEpoch(db,yard,plan){
 return db.prepare("SELECT count(*) AS n FROM planning_events WHERE yard_id=? AND object_id=? AND kind IN ('plan:pause','plan:resume')").get(yard,plan).n
}
export function currentOffer(db,r,offer){
 return offer.version===r.version&&(offer.planEpoch??0)===planEpoch(db,r.yard_id,r.plan_id)
}
export function handoffs(db,c,{validConfig,validPeople,taskRow,event,getTask,conflict,deny}){
 const yard=c.yard.id,actor=c.i.id
 const latest=new Map()
 for(const row of db.prepare("SELECT object_id,kind,actor_id,at,reason,after_json FROM planning_events WHERE yard_id=? AND kind LIKE 'task:handoff:%'").all(yard)){
  const after=JSON.parse(row.after_json),id=row.object_id
  if((latest.get(id)?.version??0)<after.version)latest.set(id,{action:row.kind.slice('task:handoff:'.length),version:after.version,planEpoch:after.planEpoch,at:row.at,actorId:row.actor_id,reason:row.reason})
 }
 const planFor=db.prepare('SELECT * FROM plan_previews WHERE yard_id=? AND id=?')
 const linked=db.prepare('SELECT 1 FROM inspection_links WHERE yard_id=? AND occurrence_id=? LIMIT 1')
 const configs=new Map()
 function check(r,p){
  if(!p||!p.backup_id||p.backup_id===p.assignee_id||p.config_id!==r.config_id||p.state!=='published'||r.state!=='scheduled'||linked.get(yard,r.id))conflict('仅可交接已发布、未开始且没有关联历史的任务。')
  validPeople(yard,p.assignee_id,p.backup_id)
  if(!configs.has(r.config_id))configs.set(r.config_id,validConfig(yard,r.config_id))
  const {cfg,rule}=configs.get(r.config_id),date=r.current_slot.slice(0,10)
  if(cfg.point_id!==r.point_id||cfg.service_code!==r.service_code||date<rule.effective_from||date>rule.effective_to)conflict('任务超出当前委托范围。')
 }
 function view(r){
  const row=taskRow(r),last=latest.get(r.id)
  if(!r.backup_id&&!last)return row
  const p=planFor.get(yard,r.plan_id)
  if(!p||![p.assignee_id,p.backup_id].includes(actor))return row
  const pending=last?.action==='offer'&&last.actorId===p.assignee_id&&currentOffer(db,r,last)
  const state=last?.action==='offer'?(pending?'pending':'stale'):last?.action??'none'
  const h={state,from:p.assignee_id,to:p.backup_id,last,actions:[]}
  if(state!=='accept'&&r.assignee_id===p.assignee_id&&r.backup_id===p.backup_id){
   try{
    check(r,p)
    h.actions=actor===p.assignee_id?[pending?'cancel':'offer']:pending?['accept','reject']:[]
   }catch(e){
    if(![404,409].includes(e.status))throw e
    h.blocked=e.message
   }
  }
  return {...row,handoff:h}
 }
 function change(id,body,reason,replay){
  const r=getTask(yard,id),p=planFor.get(yard,r.plan_id)
  if(!p||![p.assignee_id,p.backup_id].includes(actor))deny('仅本条原负责人和指定替补可办理。')
  check(r,p)
  if(replay){
   if(replay.action==='offer'&&view(r).handoff?.state!=='pending')conflict('原交接申请已失效，请重新核对计划。')
   if(replay.occurrence.version!==r.version||replay.occurrence.assigneeId!==r.assignee_id||replay.occurrence.backupId!==r.backup_id)conflict('回执已过期，请重新查看当前责任。')
   return
  }
  if(body.expectedVersion!==r.version)conflict('任务版本已变化，请核对当前责任与时段。')
  const op=body.action
  if(!view(r).handoff?.actions.includes(op))conflict('无此交接操作，请核对当前负责人、替补和待接收申请。')
  const accept=op==='accept'
  const updated=db.prepare("UPDATE task_occurrences SET assignee_id=?,backup_id=?,version=version+1,updated_at=? WHERE yard_id=? AND id=? AND version=? AND state='scheduled'").run(accept?p.backup_id:p.assignee_id,accept?null:p.backup_id,new Date().toISOString(),yard,id,r.version)
  if(updated.changes!==1)conflict('任务已变化。')
  const occurrence=taskRow(getTask(yard,id))
  const snapshot=op==='offer'?{...occurrence,planEpoch:planEpoch(db,yard,p.id)}:occurrence
  event(c,'task:handoff:'+op,id,reason,taskRow(r),snapshot)
  return {occurrence,action:op}
 }
 return {view,change}
}
