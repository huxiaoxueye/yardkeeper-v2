const api=require('../../utils/api')
const {pointStatus}=require('../../utils/view')
const {cleanCode,scanRoute}=require('../../utils/scan')
Page({
  data:{yardName:'',role:'',yardId:'',points:[],loading:true,error:''},
  onLoad(){if(wx.hideShareMenu)wx.hideShareMenu()},
  onShow(){this.load()},
  onHide(){this._seq=(this._seq||0)+1;this.setData({points:[]})},
  onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
  async load(){
    const seq=(this._seq||0)+1;this._seq=seq
    const session=getApp().session,s=session.snapshot()
    this.setData({points:[],yardName:s.context?s.context.yardName:'',role:s.context?s.context.role:'',yardId:s.context?s.context.yardId:'',loading:true,error:''})
    if(!s.context){api.home();return}
    try{
      const response=await api.request('/api/points',{snapshot:s})
      if(response.yardId!==s.context.yardId||!Array.isArray(response.points)||response.points.some(p=>p.yardId!==s.context.yardId))throw Error('返回点位所属院落不匹配。')
      if(this._seq===seq)this.setData({points:response.points.map(p=>({...p,statusText:pointStatus(p.status)}))})
    }catch(e){if(this._seq===seq&&!e.stale)this.setData({error:api.issueText(e)})}
    finally{if(this._seq===seq&&session.isCurrent(s))this.setData({loading:false})}
  },
  manualRequest(e){const item=this.data.points.find(v=>v.id===e.currentTarget.dataset.id),s=getApp().session.snapshot();if(item&&s.context&&s.context.role==='owner'&&s.context.yardId===this.data.yardId&&item.yardId===s.context.yardId)api.navigate('/pages/request-edit/index?yardId='+encodeURIComponent(s.context.yardId)+'&source=manual&pointId='+encodeURIComponent(item.id))},
  manualInspection(e){const item=this.data.points.find(v=>v.id===e.currentTarget.dataset.id),s=getApp().session.snapshot();if(item&&s.context&&['owner','manager'].includes(s.context.role)&&s.context.yardId===this.data.yardId&&item.yardId===s.context.yardId)api.navigate('/pages/inspection/index?yardId='+encodeURIComponent(s.context.yardId)+'&pointId='+encodeURIComponent(item.id)+'&source=manual')},
  select(e){const item=this.data.points.find(v=>v.id===e.currentTarget.dataset.id)
    if(!item||!cleanCode(item.code)){this.setData({error:'该点位暂无有效扫码入口'});return}
    api.navigate(scanRoute(item.code))
  }
})
