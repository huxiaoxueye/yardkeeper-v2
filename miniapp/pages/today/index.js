const api=require('../../utils/api')
const {validTodayRow,statusDetail,deadline,nextActionLabel}=require('../../utils/lifecycle')
const {fieldGroups}=require('../../utils/field-today')
const GROUPS=[
 {key:'needs-assignment',title:'待负责人核对'},
 {key:'needs-reply',title:'待我回复'},
 {key:'waiting-owner',title:'等业主回复'},
 {key:'accept-handoff',title:'待我接收转交'},
 {key:'scheduled',title:'已安排 · 待后续处理'}
]
Page({
 data:{groups:[],fieldGroups:[],fieldOverdue:0,loading:true,error:'',overdue:0,confirm:null},
 onLoad(){if(wx.hideShareMenu)wx.hideShareMenu()},
 onShow(){this.load()},
 onHide(){this._seq=(this._seq||0)+1;this.setData({groups:[],fieldGroups:[],fieldOverdue:0,confirm:null,overdue:0})},
 onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
 async load(){
   const seq=(this._seq||0)+1;this._seq=seq
   const session=getApp().session,s=session.snapshot()
   this.setData({groups:[],fieldGroups:[],fieldOverdue:0,loading:true,error:'',overdue:0,confirm:null})
   if(!s.token){api.entry();return}
   try {
     const me=await api.request('/api/me',{scope:'identity',snapshot:s})
     if(this._seq!==seq)return
     const fresh=session.refreshYards(me.yards)
     if(!fresh.yards.some(y=>y.roles.includes('manager')))throw Error('当前没有可用的管家身份。')
     const data=await api.request('/api/today',{scope:'manager-today',snapshot:fresh})
     if(this._seq!==seq||!session.isCurrent(fresh))return
     if(!Array.isArray(data.items)||data.items.some(r=>!validTodayRow(r,fresh.yards)||!GROUPS.some(g=>g.key===r.category)))throw Error('返回了无法核对的院落或工作类型，已停止展示。')
     this.todaySnapshot=fresh
     const field=fieldGroups(data,fresh.yards)
     const items=data.items.map(r=>({id:r.id,yardId:r.yard.id,yardName:r.yard.name,title:r.title,statusText:statusDetail(r.status),assignedName:(r.assignedManagerName||'尚未明确负责人')+(r.needsAssignment?'（待核对）':''),deadlineText:deadline(r.replyDueAt),nextText:nextActionLabel(r.nextAction),overdue:r.overdue===true,scheduledDate:r.scheduledDate||'',category:r.category}))
     this.setData({groups:GROUPS.map(g=>({...g,items:items.filter(r=>r.category===g.key)})),overdue:items.filter(r=>r.overdue).length,fieldGroups:field.groups,fieldOverdue:field.overdue,loading:false})
   }catch(e){if(this._seq===seq&&!e.stale)this.setData({groups:[],fieldGroups:[],fieldOverdue:0,loading:false,error:api.issueText(e)})}
 },
 choose(e){
   const d=e.currentTarget.dataset
   const item=this.data.groups.reduce((arr,g)=>arr.concat(g.items),[]).find(r=>r.id===d.id&&r.yardId===d.yard)
   if(item)this.setData({confirm:{id:item.id,yardId:item.yardId,yardName:item.yardName}})
 },
 chooseField(e){
   const d=e.currentTarget.dataset,item=this.data.fieldGroups.flatMap(g=>g.items).find(r=>r.id===d.id&&r.yardId===d.yard)
   if(item&&!this.data.loading&&!this.data.error)this.setData({confirm:{id:item.id,yardId:item.yardId,yardName:item.yardName,pointId:item.pointId,kind:'field',readOnly:item.readOnly}})
 },
 cancel(){this.setData({confirm:null})},
 open(){
   const c=this.data.confirm
   if(!c||!this.todaySnapshot||!getApp().session.isCurrent(this.todaySnapshot)||this.data.loading||this.data.error){this.setData({confirm:null});return}
   try {
     getApp().session.select(c.yardId,'manager')
     this.setData({confirm:null})
     if(c.kind==='field')api.navigate(c.readOnly?'/pages/plans/index?yardId='+encodeURIComponent(c.yardId):'/pages/inspection/index?yardId='+encodeURIComponent(c.yardId)+'&pointId='+encodeURIComponent(c.pointId)+'&source=manual&taskId='+encodeURIComponent(c.id))
     else api.navigate('/pages/request-detail/index?yardId='+encodeURIComponent(c.yardId)+'&id='+encodeURIComponent(c.id))
   }catch(e){this.setData({confirm:null,error:api.issueText(e)})}
 },
 home(){api.home()}
})
