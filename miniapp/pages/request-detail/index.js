const api=require('../../utils/api')
const {selectRequest,actionsFor,commandFor,tidyOptions,validRequest,ACTIONS}=require('../../utils/lifecycle')
const {roleLabel}=require('../../utils/state')
const EVENT_NAMES={'created':'已提交','accepted':'已按期接单','reschedule-proposed':'已提出建议日期','reschedule-approved':'业主已同意日期','reschedule-rejected':'业主不同意日期','declined':'管家说明暂不接单','withdrawn':'业主撤回','handoff-proposed':'待另一管家接收','handoff-accepted':'另一管家已接收','assignment-claimed':'管家已明确接手','claim-assignment':'管家已明确接手'}
Page({
 data:{yardName:'',roleText:'',request:null,events:[],actions:[],managers:[],loading:true,error:'',receipt:'',choice:null,reason:'',date:'',managerId:'',managerName:'',pending:false,pendingSummary:'',busy:false,conflict:false},
 onLoad(query){
   if(wx.hideShareMenu)wx.hideShareMenu()
   this.session=getApp().session
   this.id=String(query&&query.id||'')
   this.yardId=String(query&&query.yardId||'')
   this.key='__request_lifecycle:'+this.id
 },
 onShow(){this.load(false)},
 onHide(){this._seq=(this._seq||0)+1;this.setData({request:null,events:[],actions:[],managers:[],choice:null,receipt:'',reason:'',date:'',pendingSummary:''})},
 onPullDownRefresh(){this.load(false).finally(()=>wx.stopPullDownRefresh())},
 async load(preserve){
   this.session=getApp().session
   const s=this.session.snapshot()
   this.s=s
   const seq=(this._seq||0)+1;this._seq=seq
   const c=s.context
   this.setData({request:null,events:[],actions:[],managers:[],loading:true,error:'',yardName:c?c.yardName:'',roleText:roleLabel(c&&c.role),choice:null,reason:'',date:'',managerId:'',managerName:'',pending:false,pendingSummary:'',busy:false,receipt:preserve?this.data.receipt:''})
   if(!c||c.yardId!==this.yardId||!this.id){this.setData({loading:false,error:'请从正确院落、身份及服务请求进入。'});return}
   this.pending=this.session.getDraft(this.key)
   if(this.pending&&this.pending.path&&this.pending.body)this.setData({pending:true,pendingSummary:this.summary(this.pending),conflict:!!this.pending.conflict})
   else {this.pending=null;this.setData({conflict:false})}
   try{
     const response=await api.request('/api/requests/'+encodeURIComponent(this.id),{snapshot:s})
     if(this._seq!==seq||!this.session.isCurrent(s))return
     const request=selectRequest(response.request,this.id,this.yardId)
     let managers=[]
     const actions=actionsFor(request)
     if(actions.some(a=>a.id==='handoff')) {
       try{
         const result=await api.request('/api/managers',{snapshot:s})
         managers=tidyOptions(result.managers).filter(m=>m.id!==s.identity.id&&m.id!==request.createdBy)
       }catch(e){if(e.stale)return}
     }
     if(this._seq!==seq||!this.session.isCurrent(s))return
     const events=Array.isArray(response.events)?response.events.map((v,i)=>({...v,key:String(i),kindText:EVENT_NAMES[v.kind]||v.kind,actorText:roleLabel(v.role)+' · '+(v.actorId||'未记录')})):[]
     this.setData({request,events,actions:actions.filter(a=>a.id!=='handoff'||managers.length),managers,loading:false})
   }catch(e){if(this._seq===seq&&!e.stale)this.setData({request:null,events:[],actions:[],loading:false,error:api.issueText(e)})}
 },
 summary(draft){
   const b=draft.body||{}
   const detail=[ACTIONS[draft.action]?ACTIONS[draft.action].label:'原操作','版本 '+b.expectedVersion,b.date?'日期 '+b.date:'',b.text||b.reason||'',draft.managerName?'接收人 '+draft.managerName:''].filter(Boolean)
   return detail.join(' · ')
 },
 choose(e){
   if(this.data.pending||this.data.busy)return
   const choice=this.data.actions.find(a=>a.id===e.currentTarget.dataset.id)
   if(!choice)return
   this.setData({choice,reason:'',date:'',managerId:'',managerName:'',error:'',receipt:''})
 },
 cancel(){if(!this.data.pending&&!this.data.busy)this.setData({choice:null,reason:'',date:'',managerId:'',managerName:''})},
 reason(e){if(!this.data.pending&&!this.data.busy)this.setData({reason:e.detail.value})},
 date(e){if(!this.data.pending&&!this.data.busy)this.setData({date:e.detail.value})},
 selectManager(e){
   if(this.data.pending||this.data.busy)return
   const manager=this.data.managers[Number(e.detail.value)]
   if(manager)this.setData({managerId:manager.id,managerName:manager.name})
 },
 async submit(){
   if(this.data.busy||this.data.loading||this.data.conflict||!this.s||!this.session.isCurrent(this.s)||!this.data.request)return
   const s=this.s,seq=this._seq
   if(!this.pending){
     if(!this.data.choice)return
     try {
       const command=commandFor(this.data.choice.id,this.data.request,{reason:this.data.reason,date:this.data.date,managerId:this.data.managerId})
       this.pending={...command,body:{...command.body,clientRequestId:api.requestId()},managerName:this.data.managerName||''}
       this.session.saveDraft(this.key,this.pending)
     }catch(e){this.setData({error:api.issueText(e)});return}
   }
   const submitted=this.pending
   this.setData({pending:true,pendingSummary:this.summary(submitted),busy:true,error:'',receipt:''})
   try {
     const result=await api.request(submitted.path,{method:'POST',snapshot:s,data:submitted.body})
     if(!validRequest(result.request,this.id,this.yardId)||result.request.version<=submitted.body.expectedVersion)throw Error('未收到可核实的最新版本回执，请按原编号重试。')
     if(!this.session.isCurrent(s))return
     this.session.clearDraft(this.key);this.pending=null
     if(this._seq!==seq)return
     this.setData({busy:false,pending:false,pendingSummary:'',choice:null,receipt:'已收到服务器'+(result.historicalReceipt?'历史提交':'')+'回执 · 请求 '+result.request.id+'，版本 '+result.request.version+'。'+(result.historicalReceipt?'正在重新读取当前版本及权限。':'')+'本操作不构成费用授权。'})
     await this.load(true)
   }catch(e){
     if(e.stale||!this.session.isCurrent(s))return
     if(e.status===409&&['VERSION_CONFLICT','STATE_CONFLICT','ASSIGNEE_UNAVAILABLE'].includes(e.code)){
       this.pending={...submitted,conflict:true,conflictCode:e.code}
       this.session.saveDraft(this.key,this.pending)
       if(this._seq===seq)this.setData({busy:false,conflict:true,error:api.issueText(e)+' 服务器拒绝本次动作，原意见已保留，请先刷新核对最新记录。'})
     }else if(e.status===400||e.status===422){
       this.session.clearDraft(this.key);this.pending=null
       const restore=actionsFor(this.data.request).find(a=>a.id===submitted.action)||null
       if(this._seq===seq)this.setData({busy:false,pending:false,pendingSummary:'',choice:restore,reason:submitted.body.reason||submitted.body.text||'',date:submitted.body.date||'',managerId:submitted.body.toManagerId||'',managerName:submitted.managerName||'',error:api.issueText(e)})
     }else if(this._seq===seq) this.setData({busy:false,error:api.issueText(e)+' 原提交编号与内容已保留，请按原编号重试。'})
   }
 },
 async reviewConflict(){
   if(!this.pending||!this.data.conflict||!this.session.isCurrent(this.s))return
   const old=this.pending
   await this.load(false)
   if(!this.data.request||(old.conflictCode==='VERSION_CONFLICT'&&this.data.request.version<=old.body.expectedVersion)||!this.session.isCurrent(this.s))return
   const choice=this.data.actions.find(a=>a.id===old.action)||null
   this.session.clearDraft(this.key);this.pending=null
   this.setData({conflict:false,pending:false,pendingSummary:'',choice,reason:old.body.reason||old.body.text||'',date:old.body.date||'',managerId:old.body.toManagerId||'',managerName:old.managerName||'',error:choice?'请核对当前版本及原意见后重新明确提交；不会自动重发。':'当前版本已不允许原动作，请以最新记录为准。'})
 },
 retryLoad(){this.load(false)},
 contact(){api.navigate('/pages/contact/index')},
 list(){api.relaunch('/pages/requests/index')}
})
