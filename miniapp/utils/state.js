const ROLES = ['owner', 'manager']
const roleLabel = role => role === 'owner' ? '业主' : role === 'manager' ? '管家' : '访客'

function validYards(yards) {
  if (!Array.isArray(yards)) return []
  return yards.filter(y => y && typeof y.id === 'string' && Array.isArray(y.roles))
    .map(y => ({ id: y.id, name: String(y.name || '未命名院落'), roles: [...new Set(y.roles.filter(r => ROLES.includes(r)))], code: typeof y.code === 'string' ? y.code : '' }))
    .filter(y => y.roles.length)
}

function createState() {
  let token = '', identity = null, yards = [], selected = null, epoch = 0
  const drafts = new Map()
  function snapshot() {
    return { token, identity, yards: yards.map(y => ({ ...y, roles: y.roles.slice() })), context: selected && { ...selected }, epoch }
  }
  function reset() {
    token = ''; identity = null; yards = []; selected = null; drafts.clear(); epoch++
  }
  function acceptSession(data) {
    reset()
    if (!data || typeof data.token !== 'string' || !data.token || !data.identity || typeof data.identity.id !== 'string') throw Error('身份信息无效')
    token = data.token; identity = { id: data.identity.id, name: String(data.identity.name || '') }
    yards = validYards(data.yards)
    if (yards.length === 1 && yards[0].roles.length === 1) select(yards[0].id, yards[0].roles[0])
    return snapshot()
  }
  function select(yardId, role) {
    const y = yards.find(y => y.id === yardId)
    if (!token || !y || !y.roles.includes(role)) throw Error('没有该院落或身份权限')
    if (!selected || selected.yardId !== y.id || selected.role !== role) {
      selected = { yardId: y.id, yardName: y.name, role }
      epoch++
    }
    return snapshot()
  }
  function refreshYards(value) {
    const next=validYards(value)
    const permissions=list=>list.flatMap(y=>y.roles.map(r=>JSON.stringify([y.id,r]))).sort().join('|')
    const changed=permissions(yards)!==permissions(next)
    yards=next
    // A revoked role in any院落 invalidates that role's pending drafts, not
    // merely the currently visible one. A changed scope invalidates responses
    // that began under the previous permission snapshot.
    for(const key of drafts.keys()){
      const [account,yardId,role]=JSON.parse(key)
      if(!identity||account!==identity.id||!yards.some(y=>y.id===yardId&&y.roles.includes(role)))drafts.delete(key)
    }
    if(changed)epoch++
    if (selected) {
      const y = yards.find(y => y.id === selected.yardId && y.roles.includes(selected.role))
      if (!y) { selected = null; if(!changed)epoch++ }
      else if (y.name !== selected.yardName) selected.yardName = y.name
    }
    return snapshot()
  }
  const isCurrent = s => Boolean(s) && s.epoch === epoch
  function contextKey(pointId) {
    if (!identity || !selected) throw Error('请先选择院落和身份')
    return JSON.stringify([identity.id,selected.yardId,selected.role,pointId || ''])
  }
  function getDraft(pointId) { return drafts.get(contextKey(pointId)) || null }
  function saveDraft(pointId, value) { drafts.set(contextKey(pointId), { ...value }) }
  function clearDraft(pointId) { drafts.delete(contextKey(pointId)) }
  return { snapshot,reset,acceptSession,select,refreshYards,isCurrent,getDraft,saveDraft,clearDraft }
}

function contextOptions(yards) {
  return validYards(yards).reduce((a,y)=> a.concat(y.roles.map(role=>({yardId:y.id, yardName:y.name, role, title:y.name+' · '+roleLabel(role)}))),[])
}

module.exports = { createState, contextOptions, roleLabel }
