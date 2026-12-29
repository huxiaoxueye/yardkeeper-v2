const api=require('../../utils/api')
const {statusLabel}=require('../../utils/view')
Page({
  data:{yardName:'',role:'',requests:[],loading:true,error:''},
  onLoad(){if(wx.hideShareMenu)wx.hideShareMenu()},
  onShow(){this.load()},
  onHide(){this._seq=(this._seq||0)+1;this.setData({requests:[]})},
  onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
  async load(){
    const seq=(this._seq||0)+1;this._seq=seq
    const session=getApp().session,s=session.snapshot()
    this.setData({yardName:s.context?s.context.yardName:'',role:s.context?s.context.role:'',requests:[],loading:true,error:''})
    if(!s.context){api.home();return}
    try{
      const data=await api.request('/api/requests',{snapshot:s})
      if(this._seq!==seq)return
      const requests=Array.isArray(data.requests)?data.requests.map(r=>({...r,statusText:statusLabel(r.status)})):[]
      this.setData({requests})
    }catch(e){if(this._seq===seq&&!e.stale)this.setData({error:api.issueText(e)})}
    finally{if(this._seq===seq&&session.isCurrent(s))this.setData({loading:false})}
  },
  create(){if(this.data.role==='owner')api.navigate('/pages/request-edit/index')}
})
