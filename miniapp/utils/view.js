function textOf(item) {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  return String(item.title || item.name || item.message || item.summary || item.description || '')
}
function rows(items,yardId) {
  if (!Array.isArray(items)) return []
  return items.map((item,i)=>{
    const v=typeof item==='object'&&item?item:{}
    const isWork=v.kind==='work-order',decisions={'quote':'pending-quote','quality':'pending-quality-review','settlement':'pending-settlement-confirmation'}
    if(isWork&&(!yardId||v.yardId!==yardId||typeof v.orderId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(v.orderId)||decisions[v.decisionType]!==v.status||(['quote','settlement'].includes(v.decisionType)&&(!Number.isSafeInteger(v.amountMinor)||v.amountMinor<0))))return null
    const status=v.status?statusLabel(v.status):''
    const detail=[v.detail||v.subtitle||status||v.dueAt||'',v.proposalDate?'建议日期：'+v.proposalDate:'',v.scheduledDate?'安排日期：'+v.scheduledDate:'',v.replyDueAt?'回复期限：'+v.replyDueAt:'',v.overdue?'已逾期':'',v.kind==='needs-assignment'?'待负责人核对':'',isWork&&Number.isSafeInteger(v.amountMinor)?(v.decisionType==='quote'?'授权上限：':'实际核账：')+(v.amountMinor/100).toFixed(2)+' 元':'',isWork&&v.decisionType==='quality'&&v.canApprove===false?'证据需核对，不可确认通过':''].filter(Boolean).join(' · ')
    const isInspection=['task','observation','issue'].includes(v.kind)&&typeof v.pointId==='string'
    const isRequest=!isInspection&&!isWork&&((v.kind==='request'||v.kind==='needs-assignment')||Boolean(v.proposalDate)||(v.authorization===false&&Boolean(v.scheduledDate)))
    return {key:String(v.id||i),title:textOf(item),detail,requestId:isRequest&&typeof v.id==='string'?v.id:'',inspectionPointId:isInspection?v.pointId:'',observationId:isInspection&&v.kind==='observation'?v.id:'',workOrderId:isWork?v.orderId:'',decisionType:isWork?v.decisionType:''}
  }).filter(v=>v&&v.title)
}
function statusLabel(status) {
  return ({'awaiting-reply':'待管家回复',withdrawn:'已撤回',pending:'待管家回复',submitted:'待管家回复',accepted:'已接单','needs-assignment':'待负责人核对','reschedule-proposed':'待业主确认日期',declined:'暂不接单',cancelled:'已取消',normal:'正常',attention:'需关注',abnormal:'需处理',urgent:'紧急','site-treated':'已现场处理','not-inspected':'无法检查',open:'已上报待核实',monitoring:'待跟进',scheduled:'已安排',paused:'已暂停','review-pending':'待复核','pending-quote':'待您决定报价','pending-quality-review':'待质量验收或复核','pending-settlement-confirmation':'待确认结清记录',reviewed:'已复核','in-progress':'进行中',rejected:'未接单',responded:'已回复',new:'待管家回复'})[status] || (typeof status==='string' && /[\u3400-\u9fff]/.test(status) ? status : '状态待核对')
}
function pointStatus(status) { return ({'not-recorded':'未记录',normal:'正常',attention:'需关注',abnormal:'需处理',urgent:'紧急','site-treated':'已现场处理','not-inspected':'无法检查',unavailable:'无法检查'})[status] || (status ? '状态待核对' : '未记录') }
function scanView(raw) {
  if (!raw || !['public','private','select-context'].includes(raw.visibility)) throw Error('扫码结果无法识别')
  if (raw.visibility === 'public') return { visibility:'public',title:String(raw.title || '欢迎来访'),summary:String(raw.summary || '') }
  if (raw.visibility === 'select-context') {
    if (!raw.yard || !Array.isArray(raw.roles)) throw Error('扫码身份需重新核实')
    return {visibility:raw.visibility,yard:{id:String(raw.yard.id),name:String(raw.yard.name)},roles:raw.roles.filter(r=>r==='owner'||r==='manager')}
  }
  if (!raw.yard || typeof raw.yard.id !== 'string') throw Error('扫码院落需重新核实')
  return {visibility:'private',yard:{id:raw.yard.id,name:String(raw.yard.name)},point:raw.point ? {id:String(raw.point.id),name:String(raw.point.name),type:String(raw.point.type || ''),status:pointStatus(raw.point.status)} : null}
}
module.exports = {rows,statusLabel,pointStatus,scanView}
