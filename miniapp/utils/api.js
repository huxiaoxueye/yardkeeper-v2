const config = require('../config')
function baseUrl(wxObject) {
  let info
  try { info = wxObject.getAccountInfoSync() } catch (_) { return '' }
  const env = info && info.miniProgram && info.miniProgram.envVersion
  if (env === 'develop') return config.developmentBaseUrl
  return /^https:\/\/[^\s]+$/.test(config.productionBaseUrl) ? config.productionBaseUrl : ''
}
function requestId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + '-' + Math.random().toString(36).slice(2)
}
function buildHeaders(snapshot, scope) {
  const header = { 'content-type': 'application/json', 'cache-control': 'no-cache' }
  if (scope === 'anonymous') return header
  if (!snapshot || !snapshot.token) throw Error('请先登录')
  header.Authorization = 'Bearer ' + snapshot.token
  if (scope === 'identity') return header
  if (scope === 'create-yard') {
    if(!Array.isArray(snapshot.yards)||!snapshot.yards.some(y=>y.roles.includes('manager'))) throw Error('当前没有管家建院权限')
    header['X-Role']='manager';return header
  }
  if (scope === 'manager-today') {
    if (!snapshot.yards.some(y=>y.roles.includes('manager'))) throw Error('当前没有管家身份权限')
    header['X-Role']='manager';return header
  }
  if (!snapshot.context) throw Error('请先选择院落和身份')
  header['X-Yard-Id'] = snapshot.context.yardId
  header['X-Role'] = snapshot.context.role
  return header
}
function errorOf(response) {
  const value = response && response.data && response.data.error
  const e = Error(value && typeof value.message === 'string' ? value.message : '请求未完成，请重试')
  e.status = response && response.statusCode
  e.code = value && value.code
  return e
}
function request(path, options) {
  options = options || {}
  const session = getApp().session
  const snapshot = options.snapshot || session.snapshot()
  return new Promise((resolve,reject)=>{
    const base = baseUrl(wx)
    if (!base) { reject(Error('当前环境尚未配置后端地址')); return }
    let header
    try { header = buildHeaders(snapshot, options.scope) } catch(e) { reject(e); return }
    wx.request({
      url: base + path,
      method: options.method || 'GET',
      header,
      data: options.data,
      timeout: 15000,
      success(res) {
        if (!session.isCurrent(snapshot)) { const e = Error('院落或身份已改变'); e.stale = true; reject(e); return }
        if (res.statusCode >= 200 && res.statusCode < 300 && res.data && typeof res.data === 'object') resolve(res.data)
        else reject(errorOf(res))
      },
      fail() {
        const e = Error('网络连接失败，未收到服务器回执。请检查网络后重试。')
        e.network = true; if (!session.isCurrent(snapshot)) e.stale = true
        reject(e)
      }
    })
  })
}
function navigate(url) { wx.navigateTo({url}) }
function relaunch(url) { wx.reLaunch({url}) }
function home() { relaunch('/pages/home/index') }
function entry() { relaunch('/pages/entry/index') }
function issueText(e) { return e && e.message || '暂时无法完成，请重试' }

module.exports = { baseUrl, requestId, buildHeaders, request, navigate, relaunch, home, entry, issueText }
