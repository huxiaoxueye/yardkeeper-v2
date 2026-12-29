function textOf(item) {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  return String(item.title || item.name || item.message || item.summary || item.description || '')
}
function rows(items) {
  if (!Array.isArray(items)) return []
  return items.map((item,i)=>({key:String(item && item.id || i), title:textOf(item), detail:typeof item==='object' && item ? String(item.detail || item.subtitle || item.status || item.dueAt || '') : ''})).filter(v=>v.title)
}
function statusLabel(status) {
  return ({'awaiting-reply':'待管家回复',withdrawn:'已撤回',pending:'待管家回复',submitted:'待管家回复',accepted:'已接单',cancelled:'已撤回',rejected:'未接单',responded:'已回复',new:'待管家回复'})[status] || String(status || '状态待核对')
}
function pointStatus(status) { return ({'not-recorded':'未记录',normal:'正常',attention:'需关注',abnormal:'异常',unavailable:'无法检查'})[status] || (status ? '状态待核对' : '未记录') }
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
