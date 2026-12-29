const api=require('../../utils/api')
const {opaque,resultText}=require('../../utils/inspection')
const labels={scheduled:'未开始','in-progress':'在办','review-pending':'已记录待复核',reviewed:'已复核','evidence-check':'历史已复核 · 当前证据待核',
 'not-inspected':'未检 / 无法检查，待补',paused:'已暂停',cancelled:'已取消',uncertain:'关联待核',ambiguous:'候选待核'}
const roles={owner:'业主查阅',assignee:'我负责',backup:'替补 · 未接管',manager:'指定管家'}
const loose={temporary:'临时观察',ambiguous:'待核对任务关联',returned:'已解除关联'}
const blank=()=>({result:null,loading:false,error:'',yardName:''})
function fact(o){
 if(!o)return '无有效关联记录'
 const result=o.result==='abnormal'?'异常':resultText(o.result)
 return (o.observedAt?o.businessDate:'实际时间未知')+' · '+result+(o.recheckDate?' · 复查 '+o.recheckDate:'')
}
function present(r){
 const breakdown=Object.keys(labels).filter(k=>r.counts.byStatus[k]).map(k=>labels[k]+' '+r.counts.byStatus[k]).join(' · ')
 return {...r,breakdown,items:r.items.map(t=>({...t,label:labels[t.status],roleText:roles[t.assignment],time:t.slot.slice(11,16),detail:t.status==='evidence-check'?(t.observation.result==='normal'?'':fact(t.observation)+' · ')+'原件退回、缺失或无法核验，不计入正常已复核。':fact(t.observation)})),
  unlinked:r.unlinked.map(o=>({...o,label:loose[o.kind],detail:fact(o)}))}
}
Page({
 data:blank(),
 onLoad(q){
  wx.hideShareMenu?.()
  this.session=getApp().session;this.expected=this.session.snapshot()
  this.yard=q.yardId;this.seq=0;this.date=''
 },
 onShow(){return this.refresh()},
 onHide(){this.seq++;this.setData(blank())},
 onUnload(){this.onHide()},
 current(){
  if(this.yard&&this.expected.context?.yardId===this.yard&&this.session.isCurrent(this.expected))return true
  this.onHide();this.date='';this.setData({error:'院落或身份已变化，请从首页重新进入。'});return false
 },
 chooseDate(e){this.date=e.detail.value;return this.refresh()},
 today(){this.date='';return this.refresh()},
 refresh(){return this.load(null)},
 open(e){
  if(!this.current()||this.data.loading||this.expected.context.role!=='manager')return
  const t=this.data.result?.items.find(t=>t.id===e.currentTarget.dataset.id&&t.canOpen)
  if(t)return this.load(t)
 },
 async load(selected){
  if(!this.current())return
  const seq=++this.seq,s=this.expected,date=this.date
  this.setData({...blank(),loading:true})
  try{
   const r=await api.request('/api/inspection-progress'+(date?'?date='+encodeURIComponent(date):''),{snapshot:s})
   if(seq!==this.seq||!this.current())return
   if(r.yardId!==this.yard||r.actorId!==s.identity.id||r.role!==s.context.role||r.date!==(date||r.today)||
     [...r.items,...r.unlinked].some(t=>t.yardId!==this.yard||!opaque(t.pointId)||!opaque(t.id)))throw Error('无法核对本院任务归属。')
   this.setData({loading:false,result:present(r),yardName:s.context.yardName})
   if(selected){
    const row=r.items.find(t=>t.id===selected.id&&t.pointId===selected.pointId&&t.version===selected.version&&t.canOpen)
    if(!row){this.setData({error:'该任务已变化，请重新核对。'});return}
    api.navigate('/pages/inspection/index?yardId='+encodeURIComponent(this.yard)+'&pointId='+encodeURIComponent(row.pointId)+
     '&source=manual&taskId='+encodeURIComponent(row.id)+(row.observation?'&observationId='+encodeURIComponent(row.observation.id):''))
   }
  }catch(e){if(seq===this.seq&&this.current())this.setData({...blank(),error:api.issueText(e)})}
 }
})
