const api = require('../../utils/api')
const { cleanCode, scanFromQuery, scanFromResult, scanRoute } = require('../../utils/scan')
Page({
  data: { loading:true, demo:false, ready:false, identities:[], error:'', code:'', submitting:false },
  onLoad(options) {
    const app = getApp()
    this.returnCode=cleanCode(options&&options.returnCode||'')
    const code = this.returnCode?'':(scanFromQuery(options) || app.globalData.launchScan)
    app.globalData.launchScan = ''
    if (code) { api.relaunch(scanRoute(code)); return }
    if (app.session.snapshot().token) { if(this.returnCode)api.relaunch(scanRoute(this.returnCode));else api.home(); return }
    this.load()
  },
  async load() {
    const s = getApp().session.snapshot()
    this.setData({loading:true,error:'',demo:false,ready:false,identities:[]})
    try {
      const info=await api.request('/api/health',{scope:'anonymous',snapshot:s})
      if (!getApp().session.isCurrent(s)) return
      this.setData({demo:info.demo===true,ready:info.wechatConfigured===true})
      if (info.demo===true) {
        const data=await api.request('/api/demo/identities',{scope:'anonymous',snapshot:s})
        this.setData({identities:Array.isArray(data.identities)?data.identities:[]})
      }
    } catch(e) { if (!e.stale) this.setData({error:api.issueText(e)}) }
    finally { if (getApp().session.isCurrent(s)) this.setData({loading:false}) }
  },
  async signIn(e) {
    if (!this.data.demo || this.data.submitting) return
    const id=e.currentTarget.dataset.id, s=getApp().session.snapshot()
    if (!this.data.identities.some(v=>v.id===id)) return
    this.setData({submitting:true,error:''})
    try {
      const data=await api.request('/api/demo/session',{method:'POST',scope:'anonymous',snapshot:s,data:{identityId:id}})
      getApp().session.acceptSession(data)
      if(this.returnCode)api.relaunch(scanRoute(this.returnCode));else api.home()
    } catch(e) { if (!e.stale) this.setData({error:api.issueText(e)}) }
    finally { this.setData({submitting:false}) }
  },
  codeInput(e) { this.setData({code:e.detail.value}) },
  openCode() {
    const code=cleanCode(this.data.code.trim())
    if (!code) { this.setData({error:'请输入有效标签短号'}); return }
    api.navigate(scanRoute(code))
  },
  scan() {
    wx.scanCode({onlyFromCamera:true, success:res=>{
      const code=scanFromResult(res)
      if (code) api.navigate(scanRoute(code))
      else this.setData({error:'这不是本系统可识别的点位码'})
    },fail:()=>this.setData({error:'未能扫码，您也可输入标签短号。'})})
  }
})
