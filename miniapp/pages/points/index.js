const api=require('../../utils/api')
const {pointStatus}=require('../../utils/view')
const {cleanCode,scanRoute}=require('../../utils/scan')
Page({
  data:{yardName:'',points:[],loading:true,error:''},
  onLoad(){if(wx.hideShareMenu)wx.hideShareMenu()},
  onShow(){this.load()},
  onHide(){this._seq=(this._seq||0)+1;this.setData({points:[]})},
  onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
  async load(){
    const seq=(this._seq||0)+1;this._seq=seq
    const session=getApp().session,s=session.snapshot()
    this.setData({points:[],yardName:s.context?s.context.yardName:'',loading:true,error:''})
    if(!s.context){api.home();return}
    try{
      const response=await api.request('/api/points',{snapshot:s})
      if(this._seq===seq)this.setData({points:Array.isArray(response.points)?response.points.map(p=>({...p,statusText:pointStatus(p.status)})):[]})
    }catch(e){if(this._seq===seq&&!e.stale)this.setData({error:api.issueText(e)})}
    finally{if(this._seq===seq&&session.isCurrent(s))this.setData({loading:false})}
  },
  select(e){const item=this.data.points.find(v=>v.id===e.currentTarget.dataset.id)
    if(!item||!cleanCode(item.code)){this.setData({error:'该点位暂无有效扫码入口'});return}
    api.navigate(scanRoute(item.code))
  }
})
