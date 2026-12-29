// Treat code payloads as opaque IDs, not URLs to open or arbitrary commands.
function cleanCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : ''
}
function decodeField(s) {
  try { return decodeURIComponent(s) } catch (_) { return '' }
}
function scanFromQuery(query) {
  if (!query) return ''
  if (query.scene && query.code && query.scene !== query.code) return ''
  return cleanCode(decodeField(query.scene || query.code || ''))
}
function scanFromResult(result) {
  if (!result) return ''
  const path = typeof result.path === 'string' ? result.path : ''
  if (path) {
    const m = path.match(/^\/?pages\/scan\/index\?(scene|code)=([^&]+)$/)
    return m ? cleanCode(decodeField(m[2])) : ''
  }
  return cleanCode(result.result)
}
function scanRoute(code) { return '/pages/scan/index?code=' + encodeURIComponent(cleanCode(code)) }
module.exports = { cleanCode, scanFromQuery, scanFromResult, scanRoute }
