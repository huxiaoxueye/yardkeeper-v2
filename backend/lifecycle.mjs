import {validateScanContext} from './planning.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { managerCandidates, replyDeadline, tx } from './db.mjs'
const now=()=>new Date().toISOString()
const digest=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex')
const openStates=new Set(['awaiting-reply','reschedule-proposed','accepted'])
const dueStates=new Set(['awaiting-reply'])
function findRequest(db,yardId,id){return db.prepare('SELECT * FROM requests WHERE yard_id=? AND id=?').get(yardId,id)}
function activeManager(db,yardId,id) {
  return id?managerCandidates(db,yardId).find(m=>m.id===id)??null:null
}
function pendingHandoff(db,yardId,id){return db.prepare(`SELECT h.*, i.name to_name FROM request_handoffs h JOIN identities i ON i.id=h.to_manager_id WHERE h.yard_id=? AND h.request_id=? AND h.status='pending'`).get(yardId,id)}
// Scope this snapshot to one yard and one synchronous list read. Commands and
// detail views still consult current membership and assignment independently.
function requestViews(db,c,openOnly=false){
  const yard=c.yard.id
  const filter=openOnly?" AND r.status IN ('awaiting-reply','accepted','reschedule-proposed')":" ORDER BY r.created_at DESC,r.id DESC"
  const rows=db.prepare('SELECT r.*,i.name AS assigned_name FROM requests r LEFT JOIN identities i ON i.id=r.assigned_manager_id WHERE r.yard_id=?'+filter).all(yard)
  if(!rows.length)return []
  const managers=managerCandidates(db,yard)
  const pending=db.prepare(`SELECT h.*,i.name to_name FROM request_handoffs h JOIN identities i ON i.id=h.to_manager_id
    WHERE h.yard_id=? AND h.status='pending'`).all(yard)
  const byRequest=new Map(pending.map(h=>[h.request_id,h]))
  return rows.map(row=>presentRequest(row,c,byRequest.get(row.id),managers,row.assigned_name))
}
export function rowView(db,row,c) {
  const name=row.assigned_manager_id?db.prepare('SELECT name FROM identities WHERE id=?').get(row.assigned_manager_id)?.name??null:null
  return presentRequest(row,c,pendingHandoff(db,row.yard_id,row.id),managerCandidates(db,row.yard_id),name)
}
function presentRequest(row,c,handoff,managers,assignedName){
  const assigned=row.assigned_manager_id
  const handoffActive=!!handoff&&managers.some(m=>m.id===handoff.to_manager_id)
  const managerActive=managers.some(m=>m.id===assigned)
  const allowedActions=[]
  if(c.role==='owner'&&row.created_by===c.i.id) {
    if(row.status==='awaiting-reply'||(row.status==='reschedule-proposed'&&!row.scheduled_date))allowedActions.push('withdraw')
    if(row.status==='reschedule-proposed'&&managerActive&&row.created_by!==assigned)allowedActions.push('decide-reschedule')
  }
  if(c.role==='manager'&&row.created_by!==c.i.id) {
    if(assigned===c.i.id&&managerActive) {
      if(['awaiting-reply','accepted'].includes(row.status))allowedActions.push('reply')
      if(openStates.has(row.status)&&!handoffActive&&managers.some(m=>m.id!==row.created_by&&m.id!==assigned))allowedActions.push('handoff')
    }
    if(openStates.has(row.status)&&!managerActive&&!handoffActive)allowedActions.push('claim-assignment')
    if(handoff?.to_manager_id===c.i.id && assigned===handoff.from_manager_id && openStates.has(row.status)) allowedActions.push('accept-handoff')
  }
  return {
    id:row.id,yardId:row.yard_id,title:row.title,description:row.description,pointId:row.point_id,status:row.status,createdAt:row.created_at,
    createdBy:row.created_by,authorization:false,desiredDate:row.desired_date,
    version:row.version,assignedManagerId:assigned,assignedManagerName:assignedName,assignedManagerActive:managerActive,
    needsAssignment:!managerActive&&openStates.has(row.status),replyDueAt:row.reply_due_at,scheduledDate:row.scheduled_date,proposalDate:row.proposal_date,
    replyText:row.reply_text,updatedAt:row.updated_at,
    overdue:dueStates.has(row.status)&&!!row.reply_due_at&&row.reply_due_at<now(),
    notificationState:'not-configured',
    pendingHandoff:handoff?{id:handoff.id,fromManagerId:handoff.from_manager_id,toManagerId:handoff.to_manager_id,toManagerName:handoff.to_name,status:handoff.status}:null,
    allowedActions
  }
}
export function listRequests(db,c){return requestViews(db,c)}
function events(db,c,id) {
  return db.prepare('SELECT * FROM request_events WHERE yard_id=? AND request_id=? ORDER BY next_version').all(c.yard.id,id)
    .map(e=>({kind:e.event_kind,actorId:e.actor_id,role:e.role,at:e.at,prevVersion:e.prev_version,nextVersion:e.next_version,reason:e.reason,fromDate:e.from_date,toDate:e.to_date}))
}
function event(db,{row,c,kind,reason=null,fromDate=null,toDate=null,prevVersion,at}) {
  db.prepare('INSERT INTO request_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),row.yard_id,row.id,kind,c.i.id,c.role,at,prevVersion,row.version,reason,fromDate,toDate)
}
function getReceipt(db,c,command,key,hash,fail) {
  const old=db.prepare('SELECT canonical_body_digest,response_json,request_id FROM command_receipts WHERE yard_id=? AND actor_id=? AND role=? AND command=? AND key=?')
    .get(c.yard.id,c.i.id,c.role,command,key)
  if(!old)return null
  if(old.canonical_body_digest!==hash)fail(409,'IDEMPOTENCY_CONFLICT','同一提交编号已对应其他内容，请查看原回执。')
  const snapshot=JSON.parse(old.response_json)
  const current=findRequest(db,c.yard.id,old.request_id)
  if(!current)fail(404,'NOT_FOUND','未找到该请求。')
  const fresh=rowView(db,current,c)
  if(snapshot.version!==current.version||JSON.stringify(fresh.allowedActions)!==JSON.stringify(snapshot.allowedActions)||
     snapshot.assignedManagerActive!==fresh.assignedManagerActive) {
    return {request:{...snapshot,yardId:c.yard.id,allowedActions:[]},replayed:true,historicalReceipt:true,currentVersion:current.version}
  }
  return {request:{...snapshot,yardId:c.yard.id},replayed:true}
}
function saveReceipt(db,c,command,key,hash,row) {
  const request=rowView(db,row,c)
  db.prepare('INSERT INTO command_receipts VALUES(?,?,?,?,?,?,?,?,?)')
    .run(c.yard.id,c.i.id,c.role,command,key,hash,row.id,JSON.stringify(request),now())
  return {request,replayed:false}
}
export function createRequest(db,c,input,fail) {
  const {title,description,pointId,clientId,desired,scanCode=null}=input
  if(c.role!=='owner')fail(403,'FORBIDDEN','仅当前业主身份可发起安排请求。')
  if(pointId&&!db.prepare('SELECT 1 FROM points WHERE yard_id=? AND id=?').get(c.yard.id,pointId))fail(400,'POINT_NOT_IN_YARD','点位不属于当前院落，请重新核对位置。')
  // Preserve historical unsourced command-key digests for genuine v0.1/0.2 replay.
  const hash=digest(scanCode===null?[title,description,pointId,desired]:[title,description,pointId,desired,scanCode])
  const receipt=getReceipt(db,c,'request-create',clientId,hash,fail)
  if(receipt)return receipt
  const old=db.prepare('SELECT * FROM requests WHERE yard_id=? AND created_by=? AND client_request_id=?').get(c.yard.id,c.i.id,clientId)
  if(old) {
    if(scanCode!==null||old.title!==title||old.description!==description||old.point_id!==pointId||old.desired_date!==desired)fail(409,'IDEMPOTENCY_CONFLICT','同一提交编号已对应其他内容，请查看原回执。')
    // Original v0.1.0 did not store immutable receipts. Preserve its old key and capture the migrated record as first replay.
    return {...saveReceipt(db,c,'request-create',clientId,hash,old),replayed:true}
  }
  // Only new writes need a currently active unchanged source code; exact authorized old receipt replay is harmless and creates no row.
  if(scanCode!==null&&!validateScanContext(db,c.yard.id,pointId,scanCode))fail(409,'SCAN_CONTEXT_INVALID','扫码位置或标签状态已变化，请停止填写并重新核对。')
  const at=now(),id=randomUUID(),assigned=managerCandidates(db,c.yard.id,c.i.id,at)[0]?.id??null
  db.prepare('INSERT INTO requests(id,yard_id,created_by,point_id,title,description,client_request_id,desired_date,created_at,assigned_manager_id,reply_due_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,c.yard.id,c.i.id,pointId,title,description,clientId,desired,at,assigned,assigned?replyDeadline(at):null,at)
  const row=findRequest(db,c.yard.id,id)
  event(db,{row,c,kind:'created',reason:(scanCode!==null?'扫码定位已核验，不是实地证明。':'明确手工定位。')+(assigned?'已分配现有有效责任管家；回复时限为本版本默认24小时，非实际服务合同承诺。':'暂无有效责任管家，请联系核对，不会自动授权或派工。'),prevVersion:0,at,toDate:desired})
  return saveReceipt(db,c,'request-create',clientId,hash,row)
}
export function detail(db,c,id,fail) {
  const r=findRequest(db,c.yard.id,id)
  if(!r)fail(404,'NOT_FOUND','未找到该请求。')
  return {request:rowView(db,r,c),events:events(db,c,id)}
}
function allowState(test,fail) {if(!test)fail(409,'STATE_CONFLICT','当前状态不允许此操作，请刷新请求。')}
function requireAssigned(row,c,fail) {
  if(c.role!=='manager'||row.assigned_manager_id!==c.i.id||row.created_by===c.i.id)fail(403,'FORBIDDEN','仅有效责任管家可操作；不得替自己接单。')
}
function requireOwner(row,c,fail) {
  if(c.role!=='owner'||row.created_by!==c.i.id)fail(403,'FORBIDDEN','仅原请求业主可确认或撤回。')
}
function setSchedule(db,row,date,manager,version,at) {
  db.prepare('INSERT INTO request_schedules(yard_id,request_id,manager_id,scheduled_date,updated_at,version) VALUES (?,?,?,?,?,?) ON CONFLICT(request_id) DO UPDATE SET manager_id=excluded.manager_id,scheduled_date=excluded.scheduled_date,updated_at=excluded.updated_at,version=excluded.version')
    .run(row.yard_id,row.id,manager,date,at,version)
}
function stopPending(db,row) {
  db.prepare("UPDATE request_handoffs SET status='cancelled' WHERE yard_id=? AND request_id=? AND status='pending'").run(row.yard_id,row.id)
}
function businessToday() {
  // ISO date from the V5 default yard timezone; not inferred from client clock.
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date())
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]))
  return p.year+'-'+p.month+'-'+p.day
}
export function parseCommand(action,o,helpers) {
  const {fail,string,dateOrNull,bodyObject}=helpers
  const base=['clientRequestId','expectedVersion']
  const extra=({reply:['action','date','text'],withdraw:['reason'],'decide-reschedule':['decision','reason'],handoff:['toManagerId','reason'],'accept-handoff':[],'claim-assignment':[]})[action]
  if(!extra)fail(404,'NOT_FOUND','未找到该功能。')
  bodyObject(o,[...base,...extra])
  const clientId=string(o.clientRequestId,'提交编号',100)
  if(!Number.isSafeInteger(o.expectedVersion)||o.expectedVersion<1)fail(400,'INVALID_INPUT','必须提交正确的请求版本。')
  const input={clientId,expectedVersion:o.expectedVersion}
  if(action==='reply') {
    if(!['accept','propose','decline'].includes(o.action))fail(400,'INVALID_INPUT','请选择正确的回复类型。')
    Object.assign(input,{action:o.action,date:dateOrNull(o.date),text:string(o.text,'回复说明',2000,{optional:true,empty:true})})
    if(o.action==='decline'&&!input.text)fail(400,'INVALID_INPUT','拒绝时需填写原因。')
    if(o.action==='decline'&&input.date)fail(400,'INVALID_INPUT','拒绝不能同时安排日期。')
  }else if(action==='decide-reschedule'){
    if(!['approve','reject'].includes(o.decision))fail(400,'INVALID_INPUT','请选择同意或拒绝改期。')
    input.decision=o.decision
  }else if(action==='handoff'){
    input.toManagerId=string(o.toManagerId,'接收管家',100)
  }
  if(['withdraw','decide-reschedule','handoff'].includes(action))input.reason=string(o.reason,'说明',2000,{optional:true,empty:true})
  return input
}
export function command(db,c,action,id,input,fail) {
  // caller holds BEGIN IMMEDIATE; object and authorization are resolved before checking receipts.
  let transfer=null
  if(action==='accept-handoff') {
    transfer=db.prepare('SELECT * FROM request_handoffs WHERE yard_id=? AND id=?').get(c.yard.id,id)
    if(!transfer)fail(404,'NOT_FOUND','未找到该转交。')
  }
  const row=findRequest(db,c.yard.id,transfer?.request_id??id)
  if(!row)fail(404,'NOT_FOUND','未找到该请求。')
  if(['withdraw','decide-reschedule'].includes(action))requireOwner(row,c,fail)
  else if(action==='accept-handoff'){
    if(c.role!=='manager'||transfer.to_manager_id!==c.i.id||row.created_by===c.i.id)fail(403,'FORBIDDEN','仅指定接收管家可接受转交。')
  }else if(c.role!=='manager'||row.created_by===c.i.id)fail(403,'FORBIDDEN','仅管家可操作；不得替自己接单。')
  const hash=digest([id,input])
  const key=input.clientId, cmd='request-'+action
  const receipt=getReceipt(db,c,cmd,key,hash,fail)
  if(receipt)return receipt
  if(['reply','handoff'].includes(action))requireAssigned(row,c,fail)
  if(input.expectedVersion!==row.version)fail(409,'VERSION_CONFLICT','请求版本已变化，请刷新核对。',{currentVersion:row.version})
  if(row.version>=Number.MAX_SAFE_INTEGER)fail(409,'VERSION_CONFLICT','版本超出支持范围，请联系管理人员。')
  const at=now(),version=row.version+1
  let kind,reason=null,fromDate=row.scheduled_date,toDate=null
  let status=row.status,scheduled=row.scheduled_date,proposal=row.proposal_date,replyText=row.reply_text,assigned=row.assigned_manager_id,replyDue=row.reply_due_at
  if(action==='reply'){
    allowState(['awaiting-reply','accepted'].includes(status),fail)
    const replyAction=input.action
    if(replyAction==='decline'){
      allowState(status==='awaiting-reply',fail)
      status='declined';proposal=null;replyText=input.text;kind='declined';reason=input.text
      stopPending(db,row)
    }else{
      // Confirmation of the original requested date schedules only a communication arrangement.
      const date=input.date??(replyAction==='accept'&&status==='awaiting-reply'?row.desired_date:null)
      if(!date)fail(400,'INVALID_INPUT','请选择拟安排日期。')
      if(date<businessToday())fail(400,'INVALID_INPUT','不能安排过去日期，请提出新的日期。')
      if(status==='accepted'){
        allowState(replyAction==='propose'&&date!==scheduled,fail)
      }
      replyText=input.text
      toDate=date
      if(status==='awaiting-reply'&&replyAction==='accept'&&row.desired_date===date){
        status='accepted';scheduled=date;proposal=null;kind='accepted';setSchedule(db,row,date,assigned,version,at)
      }else{
        status='reschedule-proposed';proposal=date;kind='reschedule-proposed'
      }
      reason=input.text
    }
    db.prepare('INSERT INTO request_responses VALUES(?,?,?,?,?,?,?,?,?)').run(randomUUID(),row.yard_id,row.id,c.i.id,input.action,toDate,input.text,at,version)
  }else if(action==='withdraw'){
    allowState(status==='awaiting-reply'||(status==='reschedule-proposed'&&!scheduled),fail)
    status='withdrawn';proposal=null;kind='withdrawn';reason=input.reason;stopPending(db,row)
  }else if(action==='decide-reschedule'){
    allowState(status==='reschedule-proposed'&&!!proposal,fail)
    if(!activeManager(db,row.yard_id,assigned)||assigned===c.i.id)fail(409,'ASSIGNEE_UNAVAILABLE','当前责任管家资格已变化，请先核对。')
    toDate=proposal;reason=input.reason
    if(input.decision==='approve'){
      if(proposal<businessToday())fail(409,'STATE_CONFLICT','拟安排日期已过，请联系管家提出新日期。')
      scheduled=proposal;status='accepted';kind='reschedule-approved';setSchedule(db,row,scheduled,assigned,version,at)
    }else {
      status=scheduled?'accepted':'awaiting-reply';kind='reschedule-rejected'
      if(!scheduled)replyDue=replyDeadline(at)
    }
    proposal=null
  }else if(action==='handoff'){
    allowState(openStates.has(status),fail)
    const oldTransfer=pendingHandoff(db,row.yard_id,row.id)
    if(oldTransfer){
      if(activeManager(db,row.yard_id,oldTransfer.to_manager_id))fail(409,'STATE_CONFLICT','已有待接收转交。')
      stopPending(db,row)
    }
    const target=activeManager(db,row.yard_id,input.toManagerId)
    if(!target||target.id===assigned||target.id===row.created_by)fail(400,'INVALID_ASSIGNEE','接收人必须为本院另一名有效管家且非请求创建者。')
    const hid=randomUUID()
    db.prepare('INSERT INTO request_handoffs(id,yard_id,request_id,from_manager_id,to_manager_id,created_at,status,reason) VALUES(?,?,?,?,?,?,?,?)')
      .run(hid,row.yard_id,row.id,c.i.id,target.id,at,'pending',input.reason)
    kind='handoff-proposed';reason=(input.reason?input.reason+'；':'')+'转交给 '+target.name+'，接收前责任人不变。'
  }else if(action==='claim-assignment'){
    allowState(openStates.has(status)&&!activeManager(db,row.yard_id,assigned),fail)
    const pending=pendingHandoff(db,row.yard_id,row.id)
    if(pending&&activeManager(db,row.yard_id,pending.to_manager_id))fail(409,'STATE_CONFLICT','已有有效指定接收人，请由该管家核对接收。')
    stopPending(db,row)
    const oldId=assigned
    assigned=c.i.id;replyDue=replyDeadline(at);kind='assignment-claimed'
    reason=oldId?'原责任管家资格已变化；当前管家明确接手。':'原请求未分配；当前管家明确接手。'
    if(scheduled)setSchedule(db,row,scheduled,assigned,version,at)
  }else if(action==='accept-handoff'){
    allowState(openStates.has(status)&&transfer.status==='pending'&&assigned===transfer.from_manager_id,fail)
    assigned=c.i.id;kind='handoff-accepted';reason='责任管家已接收转交。'
    db.prepare("UPDATE request_handoffs SET status='accepted',accepted_at=? WHERE yard_id=? AND id=? AND status='pending'").run(at,row.yard_id,transfer.id)
    if(scheduled)setSchedule(db,row,scheduled,assigned,version,at)
  }
  const updated=db.prepare('UPDATE requests SET status=?,scheduled_date=?,proposal_date=?,reply_text=?,assigned_manager_id=?,reply_due_at=?,updated_at=?,version=? WHERE yard_id=? AND id=? AND version=?')
    .run(status,scheduled,proposal,replyText,assigned,replyDue,at,version,row.yard_id,row.id,row.version)
  if(updated.changes!==1)fail(409,'VERSION_CONFLICT','请求版本已变化，请刷新核对。')
  const after=findRequest(db,row.yard_id,row.id)
  event(db,{row:after,c,kind,reason,fromDate,toDate,prevVersion:row.version,at})
  return saveReceipt(db,c,cmd,key,hash,after)
}
export function today(db,identity,memberships,fail) {
  const ys=memberships.filter(m=>m.role==='manager')
  if(!ys.length)fail(403,'FORBIDDEN','当前没有有效的管家院落。')
  const items=[]
  for(const y of ys) {
    const c={i:identity,role:'manager',yard:{id:y.yard_id,name:y.name}}
    for(const request of requestViews(db,c,true)) {
      const incoming=request.pendingHandoff?.toManagerId===identity.id&&request.allowedActions.includes('accept-handoff')
      const mine=request.assignedManagerId===identity.id
      const needsReview=request.needsAssignment&&request.createdBy!==identity.id
      if(!mine&&!incoming&&!needsReview)continue
      const category=incoming?'accept-handoff':needsReview?'needs-assignment':({ 'awaiting-reply':'needs-reply','reschedule-proposed':'waiting-owner','accepted':'scheduled' })[request.status]
      const nextAction=({ 'needs-reply':'回复业主请求','waiting-owner':'等待业主确认改期','scheduled':'查看已确认的沟通安排（不是开工授权）','accept-handoff':'核对并接受转交','needs-assignment':'责任管家未分配或资格变化，请联系核对' })[category]
      items.push({...request,yard:c.yard,category,nextAction})
    }
  }
  const rank=x=>x.overdue?0:({'needs-assignment':1,'accept-handoff':2,'needs-reply':3,'waiting-owner':4,'scheduled':5})[x.category]
  items.sort((a,b)=>rank(a)-rank(b)||(a.replyDueAt??'').localeCompare(b.replyDueAt??'')||a.id.localeCompare(b.id))
  const counts={needsReply:0,waitingOwner:0,scheduled:0,acceptHandoff:0,needsAssignment:0,overdue:0}
  for(const x of items){counts[({'needs-reply':'needsReply','waiting-owner':'waitingOwner','scheduled':'scheduled','accept-handoff':'acceptHandoff','needs-assignment':'needsAssignment'})[x.category]]++;if(x.overdue)counts.overdue++}
  return {items,counts,notificationState:'not-configured'}
}
