const api=require('../../utils/api')
const {view}=require('../../utils/mandate-ledger')
Page({
 data:{result:null,error:'',loading:false,date:'',yardName:''},
 onLoad(q){
  wx.hideShareMenu?.()
  this.session=getApp().session
  this.expected=this.session.snapshot()
  this.yard=q.yardId
 },
 intents(){if(this.data.result&&this.session.isCurrent(this.expected))api.navigate('/pages/mandate-intents/index?yardId='+encodeURIComponent(this.yard))},
 onShow(){return this.refresh()},
 onHide(){this.seq=(this.seq||0)+1;this.setData({result:null,date:'',yardName:'',error:'',loading:false})},
 onUnload(){this.onHide()},
 chooseDate(e){this.setData({date:e.detail.value});return this.refresh()},
 async refresh(){
  const seq=this.seq=(this.seq||0)+1,s=this.session.snapshot()
  this.setData({result:null,loading:true,error:'',yardName:''})
  if(!s.context||s.context.yardId!==this.yard||!this.session.isCurrent(this.expected)){
   this.setData({error:'院落或身份已变化，请从首页重新进入。',loading:false});return
  }
  try{
   const date=this.data.date
   const r=await api.request('/api/mandate-lifecycle/impact'+(date?'?date='+encodeURIComponent(date):''),{snapshot:s})
   if(seq!==this.seq||!this.session.isCurrent(s))return
   if(r.yardId!==this.yard||r.role!==s.context.role||r[s.context.role+'Id']!==s.identity.id||
      r.version&&r.version.yardId!==this.yard||r.versions.some(v=>v.yardId!==this.yard)||r.impact.orders.some(o=>o.yardId!==this.yard)||
      r.impact.issues.some(i=>i.yard_id!==this.yard))throw Error('无法核对记录归属。')
   this.setData({result:view(r),yardName:s.context.yardName})
  }catch(e){
   if(seq===this.seq&&!e.stale)this.setData({error:api.issueText(e)})
  }finally{if(seq===this.seq)this.setData({loading:false})}
 }
})
