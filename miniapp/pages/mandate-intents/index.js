const api=require('../../utils/api')
const path='/api/mandate-intents'
const kinds={change:'变更',renew:'续约',terminate:'终止'}
const states={draft:'本人草稿',submitted:'待对方阅核',returned:'已退回',reviewed:'双方已阅，待另签',withdrawn:'意向已撤回',closed:'意向已关闭'}
const labels={submit:'本人已阅，提交对方阅核',review:'本人已阅此版，待另签',return:'退回说明',withdraw:'撤回意向',close:'关闭意向',revise:'建立新修订'}
const empty=()=>({base:null,list:[],form:null,prompt:null,error:'',loading:false,unknown:false,summary:[],reason:''})
const money=v=>v===null?'待核实':v+' 分'
function summary(b){
 const {impact:i,mandate:m,handover:h}=b
 return ['委托第 '+m.revision+' 版 · '+m.effectiveFrom+' 至 '+m.effectiveTo+' · 交接第 '+h.revision+' 版',
  ...m.items.map(t=>(b.pointNames[t.pointId]||t.pointId)+' / '+t.serviceCode+' · '+t.scopeDescription+' · '+t.frequency+' · '+({included:'已包含',quoted:'另报价',excluded:'已排除'}[t.pricingKind]||t.pricingKind)+' · 上限 '+money(t.feeLimitMinor)),
  '排程共 '+i.occurrences+' 项，已排 '+i.scheduled+'，进行中 '+i.ongoing+'，未结请求 '+i.pendingRequests,
  '未结问题 '+i.openIssues+'，未完工单 '+i.openOrders+'，费用待处理 '+i.pendingFinance+'，保管物登记 '+i.custody+' 条（现状待核实）']
}
function view(r){
 return {...r,title:kinds[r.revisions[0].proposal.kind]+' · '+(r.state==='submitted'&&!r.mine?'待本人阅核':states[r.state]),
  buttons:r.actions.map(key=>({key,label:labels[key]})),
  records:r.revisions.map(v=>{
   const p=v.proposal
   return {revision:v.revision,lines:[...summary(v.base),'拟于 '+p.effectiveDate+(p.endDate?' 至 '+p.endDate:' 停服')+' · '+p.reason,
    ...p.items.map(t=>(v.base.pointNames[t.pointId]||t.pointId)+' / '+t.serviceCode+' · '+t.scope+' · '+t.frequency+' · 拟议金额 '+money(t.amountMinor)),
    ...(p.kind==='terminate'?['拟交还（未核实） '+p.handback,'未结事项 '+p.unresolved]:[]),
    ...r.events.filter(e=>e.revision===v.revision).map(e=>(e.role==='owner'?'业主':'管家')+' · '+({draft:'保存草稿',submitted:'已阅并提交'}[e.state]||states[e.state])+' '+e.at+' '+(e.reason||'')),
    '内容摘要 '+v.digest]}
  })}
}
Page({
 data:empty(),
 onLoad(q){wx.hideShareMenu?.();this.session=getApp().session;this.s=this.session.snapshot();this.yard=q.yardId;this.seq=0},
 onShow(){return this.refresh()},
 onHide(){this.seq++;this.retry=null;this.setData(empty())},
 onUnload(){this.onHide()},
 current(){
  if(this.yard&&this.session.isCurrent(this.s)&&this.s.context?.yardId===this.yard)return true
  this.onHide();this.setData({error:'身份或院落已变化，请从首页重新进入。'});return false
 },
 locked(){return !this.current()||this.data.loading||!!this.retry},
 async refresh(){
  if(!this.current()||this.retry)return
  const n=++this.seq
  this.setData({...empty(),loading:true})
  try{
   const r=await api.request(path,{snapshot:this.s})
   if(n!==this.seq||!this.current())return
   if(r.yardId!==this.yard||r.base&&r.base.mandate.yardId!==this.yard||r.actor!==this.s.identity.id||r.role!==this.s.context.role||
    r.intents.some(x=>x.revisions.some(v=>v.base.mandate.yardId!==this.yard)))throw Error('无法核对意向归属。')
   this.setData({base:r.base,list:r.intents.map(view),summary:r.base?summary(r.base):[],loading:false})
  }catch(e){if(n===this.seq&&this.current())this.setData({error:api.issueText(e),loading:false})}
 },
 edit(e){
  if(this.locked()||!this.data.base)return
  const {kind,id}=e.currentTarget.dataset,row=this.data.list.find(r=>r.id===id)
  const p=row?.revisions[0].proposal||{kind,effectiveDate:'',endDate:kind==='terminate'?null:'',reason:'',
   items:kind==='terminate'?[]:this.data.base.mandate.items.map(t=>({pointId:t.pointId,serviceCode:t.serviceCode,scope:t.scopeDescription,frequency:t.frequency,amountMinor:null})),
   handback:kind==='terminate'?'':null,unresolved:kind==='terminate'?'':null}
  this.setData({prompt:null,error:'',form:{id:id||'',title:kinds[p.kind],p:{...p,items:p.items.map(t=>({...t,amountMinor:t.amountMinor===null?'':String(t.amountMinor)}))}}})
 },
 input(e){
  if(this.locked())return
  const {key,index}=e.currentTarget.dataset,v=e.detail.value
  if(key==='reply')return this.setData({reason:v})
  const form=this.data.form
  if(!form)return
  if(index===undefined)form.p[key]=v
  else form.p.items[index][key]=v
  this.setData({form})
 },
 choose(e){
  if(this.locked()||!this.data.base)return
  const {id,action}=e.currentTarget.dataset
  if(action==='revise')return this.edit(e)
  this.setData({form:null,prompt:{id,action,label:labels[action]},reason:'',error:''})
 },
 cancel(){if(this.locked())return;this.setData({form:null,prompt:null,reason:''})},
 async save(){
  if(!this.current()||this.data.loading||!this.data.base)return
  if(this.retry)return this.sendOriginal()
  const {form,prompt,base,list}=this.data
  if(!form&&!prompt)return
  const id=form?form.id:prompt.id,action=form?(id?'revise':'create'):prompt.action
  const body={action,baseDigest:base.digest}
  if(id){
   const r=list.find(x=>x.id===id),v=r.revisions[0]
   Object.assign(body,{id,version:r.version,revision:v.revision,digest:v.digest})
  }
  if(form){
   if(form.p.items.some(t=>t.amountMinor!==''&&(!/^\d+$/.test(t.amountMinor)||!Number.isSafeInteger(Number(t.amountMinor)))))return this.setData({error:'请填写非负整数分，未知留空。'})
   body.proposal={...form.p,items:form.p.items.map(t=>({...t,amountMinor:t.amountMinor===''?null:Number(t.amountMinor)}))}
  }else if(action==='return')body.reason=this.data.reason
  else if(action==='submit'||action==='review')body.acknowledged=true
  // Capture before dispatch. A lost response cannot turn edits into a second command.
  this.retry=JSON.stringify({...body,clientRequestId:api.requestId()})
  return this.sendOriginal()
 },
 async sendOriginal(){
  if(!this.current()||this.data.loading||!this.retry)return
  const n=++this.seq,body=JSON.parse(this.retry)
  this.setData({loading:true,error:''})
  try{
   const receipt=await api.request(path,{snapshot:this.s,method:'POST',data:body})
   if(n!==this.seq||!this.current())return
   if(receipt.yardId!==this.yard||receipt.actor!==this.s.identity.id||receipt.role!==this.s.context.role||
      receipt.action!==body.action||!receipt.id||body.id&&receipt.id!==body.id)throw Error('无法核对回执。')
   this.retry=null
   return this.refresh()
  }catch(e){
   if(n!==this.seq||!this.current())return
   if([401,403,409].includes(e.status))this.onHide()
   else if([400,413,415].includes(e.status)&&e.code)this.retry=null
   const unknown=!!this.retry
   this.setData({loading:false,unknown,error:unknown?'回执未知，原请求已锁定。请重试原请求核对结果。':api.issueText(e)})
  }
 }
})
