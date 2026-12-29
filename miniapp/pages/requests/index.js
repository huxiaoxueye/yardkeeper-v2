const api=require('../../utils/api')
const {statusLabel}=require('../../utils/view')
Page({
  data:{yardName:'',yardId:'',role:'',requests:[],loading:true,error:''},
  onLoad(){if(wx.hideShareMenu)wx.hideShareMenu()},
  onShow(){this.load()},
  onHide(){this._seq=(this._seq||0)+1;this.setData({requests:[]})},
  onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
  async load(){
    const seq=(this._seq||0)+1;this._seq=seq
    const session=getApp().session,s=session.snapshot()
    this.setData({yardName:s.context?s.context.yardName:'',yardId:s.context?s.context.yardId:'',role:s.context?s.context.role:'',requests:[],loading:true,error:''})
    if(!s.context){api.home();return}
    try{
      const data=await api.request('/api/requests',{snapshot:s})
      if(this._seq!==seq)return
      if(!Array.isArray(data.requests)||data.requests.some(r=>!r||r.yardId!==s.context.yardId))throw Error('请求记录所属院落无法核对，已停止展示。')
      const requests=data.requests.map(r=>({...r,statusText:statusLabel(r.status)}))
      this.setData({requests})
    }catch(e){if(this._seq===seq&&!e.stale)this.setData({error:api.issueText(e)})}
    finally{if(this._seq===seq&&session.isCurrent(s))this.setData({loading:false})}
  },
  create(){if(this.data.role==='owner')api.navigate('/pages/request-edit/index')},
  detail(e){const id=e.currentTarget.dataset.id,s=getApp().session.snapshot();if(s.context&&s.context.yardId===this.data.yardId&&this.data.requests.some(r=>r.id===id))api.navigate('/pages/request-detail/index?yardId='+encodeURIComponent(this.data.yardId)+'&id='+encodeURIComponent(id))}
})
