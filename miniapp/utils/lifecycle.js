const {statusLabel}=require('./view')
const ACTIONS={
  accept:{label:'按原期望日期接单',description:'进入服务安排；额外费用仍须另行审批。'},
  propose:{label:'提议日期 / 改期',description:'等待业主明确确认后，才建立或变更日程。',needsDate:true},
  decline:{label:'说明暂不接单',description:'保留原请求及原因，不会自动产生服务安排。',needsReason:true},
  withdraw:{label:'撤回尚未接单请求',description:'仅撤回未接单请求。已接单须另行协商。'},
  confirm:{label:'同意建议日期',description:'确认本次提议的日期，不构成额外费用授权。'},
  reject:{label:'不同意建议日期',description:'不同意本次改期；原日程仍保留（如已有）。'},
  handoff:{label:'申请转交管家',description:'对方接收之前仍由原管家负责。',needsManager:true},
  acceptHandoff:{label:'接收转交',description:'确认后才由您接手，不额外批准费用。'},
  claim:{label:'明确接手负责人',description:'当前责任人未分配或资格变化。接手仅变更责任管家，原日程不变，不产生开工或费用授权。'}
}
function validRequest(data, expectedId, expectedYardId) {
  return Boolean(data && typeof data.id==='string' && data.id===expectedId && Number.isSafeInteger(data.version) && data.version>=1 && data.authorization===false && (!expectedYardId||data.yardId===expectedYardId))
}
function text(v, fallback='') { return typeof v==='string' && v ? v : fallback }
function nextActionLabel(value) {
  const map={'manager-reply':'等待管家回复','owner-decision':'待业主确认日期','wait-owner':'等业主回复','manager-handoff':'待接收转交','scheduled':'按安排跟进','none':'暂无下一步安排'}
  return map[value]||text(value,'下一步待核对')
}
function deadline(v) {
  return text(v,'尚未明确')
}
function statusDetail(status) {
  return statusLabel(status)
}
function tidyOptions(raw) {
  return Array.isArray(raw)?raw.filter(x=>x&&typeof x.id==='string'&&typeof x.name==='string').map(x=>({id:x.id,name:x.name})):[]
}
function selectRequest(raw, id, yardId) {
  if (!validRequest(raw,id,yardId)) throw Error('请求记录、所属院落或版本不一致，已停止处理。')
  const next=raw.needsAssignment?'责任管家未分配或资格变化，请联系核对':raw.pendingHandoff?'等待另一管家接收；原负责人仍负责':({'awaiting-reply':'等待管家回复','reschedule-proposed':'等待业主明确确认日期','accepted':'按已安排日期跟进；尚不表示已执行','declined':'未安排；如有需要可联系管家','withdrawn':'请求已撤回，保留历史记录'})[raw.status]
  return {...raw,statusText:statusDetail(raw.status),deadlineText:deadline(raw.replyDueAt),assignedText:text(raw.assignedManagerName,'尚未明确负责人')+(raw.needsAssignment?'（资格或分配待核对）':''),nextText:nextActionLabel(raw.nextAction||next)}
}
function actionOptions(actionNames) {
  return Array.isArray(actionNames)?[...new Set(actionNames)].filter(a=>ACTIONS[a]).map(a=>({id:a,...ACTIONS[a]})):[]
}
function actionsFor(request) {
  const supported=Array.isArray(request&&request.allowedActions)?request.allowedActions:[]
  const actions=[]
  if(supported.includes('reply')) {
    if(request.status==='awaiting-reply') {if(request.desiredDate)actions.push('accept');actions.push('propose','decline')}
    else if(request.status==='accepted')actions.push('propose')
  }
  if(supported.includes('withdraw'))actions.push('withdraw')
  if(supported.includes('decide-reschedule'))actions.push('confirm','reject')
  if(supported.includes('handoff'))actions.push('handoff')
  if(supported.includes('accept-handoff')&&request.pendingHandoff)actions.push('acceptHandoff')
  if(supported.includes('claim-assignment')&&request.needsAssignment)actions.push('claim')
  return actionOptions(actions)
}
function commandFor(action, request, fields) {
  if (!actionsFor(request).some(v=>v.id===action)) throw Error('当前没有此操作权限，请刷新核对。')
  const root='/api/requests/'+encodeURIComponent(request.id)
  const body={expectedVersion:request.version};let path=''
  const reason=String(fields.reason||'').trim()
  if(action==='accept') {path=root+'/reply';body.action='accept';body.date=request.desiredDate;if(reason)body.text=reason}
  else if(action==='propose') {path=root+'/reply';body.action='propose';if(!/^\d{4}-\d{2}-\d{2}$/.test(fields.date||''))throw Error('请选择明确的建议日期');body.date=fields.date;if(reason)body.text=reason}
  else if(action==='decline') {path=root+'/reply';body.action='decline';if(!reason)throw Error('请说明暂不接单原因');body.text=reason}
  else if(action==='withdraw') {path=root+'/withdraw';if(reason)body.reason=reason}
  else if(action==='confirm'||action==='reject') {path=root+'/decide-reschedule';body.decision=action==='confirm'?'approve':'reject';if(reason)body.reason=reason}
  else if(action==='handoff') {path=root+'/handoff';if(!fields.managerId)throw Error('请选择同院接收管家');body.toManagerId=fields.managerId;if(reason)body.reason=reason}
  else if(action==='claim')path=root+'/claim-assignment'
  else if(action==='acceptHandoff') path='/api/handoffs/'+encodeURIComponent(request.pendingHandoff.id)+'/accept'
  return {action,path,body}
}
function validTodayRow(row, authorizedYards) {
  return !!(row&&typeof row.id==='string'&&row.yard&&typeof row.yard.id==='string'&&validRequest(row,row.id,row.yard.id)&&authorizedYards.some(y=>y.id===row.yard.id&&y.roles.includes('manager')))
}
module.exports={ACTIONS,validRequest,text,nextActionLabel,deadline,statusDetail,tidyOptions,selectRequest,actionOptions,actionsFor,commandFor,validTodayRow}
