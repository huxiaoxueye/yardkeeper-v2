const api=require('../../utils/api')
const u=require('../../utils/v05-report')
const {materializeOriginal,erase,purge}=require('../../utils/private-original')
const initial=()=>({yardName:'',role:'',month:u.monthNow(),maxMonth:u.monthNow(),maxDay:new Date(Date.now()+8*3600000).toISOString().slice(0,10),reports:[],selected:null,source:null,original:null,photo:null,sourceFilter:'all',visibleSources:[],visibleCount:0,filterTotal:0,publishConfirmed:false,loading:false,busy:false,pending:false,error:'',receipt:'',blocked:false,exportText:'',exportPreview:'',exportFormat:'',exportComplete:false})
const pendingKey='__v05:report-command'
const listView=r=>({...r,stateText:u.stateText(r.state),asOfText:u.displayTime(r.asOf),publishedText:u.displayTime(r.publishedAt)})
Page({
 data:initial(),
 onLoad(q={}){
  if(wx.hideShareMenu)wx.hideShareMenu()
  this.session=getApp().session
  const s=this.session.snapshot()
  this.expected={identity:s.identity&&s.identity.id,yard:s.context&&s.context.yardId,role:s.context&&s.context.role}
  if(q.yardId&&q.yardId!==this.expected.yard)this.expected=null
  this.month=u.monthNow()
 },
 onShow(){purge(wx);return this.refresh()},
 clearPhoto(){const path=this._photoPath;this._photoPath=null;if(path)erase(wx,path)},
 onHide(){this.clearPhoto();this._exportText=null;this._seq=(this._seq||0)+1;this.setData(initial())},
 onUnload(){this.onHide()},
 current(){return this.s&&u.currentContext(this.s,this.expected)&&this.session.isCurrent(this.s)&&!this.data.blocked&&!this.data.loading},
 ready(){return this.current()&&!this.data.busy&&!this.data.pending},
 pendingRecord(){return this.session.isCurrent(this.s)?this.session.getDraft(pendingKey):null},
 still(s,seq){return this._seq===seq&&this.session.isCurrent(s)&&u.currentContext(s,this.expected)},
 blocked(message){this.clearPhoto();this._exportText=null;this.setData({...initial(),blocked:true,error:message})},
 handleError(e,s,seq){
  if(!this.still(s,seq)||e.stale)return
  if(e.status===401){this.session.reset();this.blocked('登录已失效。');api.entry();return}
  if(e.status===403||e.status===404){this.blocked(api.issueText(e));return}
  this.setData({loading:false,busy:false,error:api.issueText(e)})
 },
 async refresh(options={}){
  if(!this.session)return
  this.clearPhoto();this._exportText=null;const seq=(this._seq||0)+1;this._seq=seq
  const s=this.session.snapshot()
  if(!u.currentContext(s,this.expected)){this.blocked('账号、院落或身份已变化，请从本院工作台重新进入月报。');return}
  this.s=s
  const pending=this.pendingRecord()
  if(pending&&u.validMonth(pending.month))this.month=pending.month
  this.setData({...initial(),month:this.month,yardName:s.context.yardName,role:s.context.role,pending:!!this.pendingRecord(),loading:true,receipt:options.receipt||''})
  try{
   const r=await api.request('/api/reports?month='+encodeURIComponent(this.month),{snapshot:s})
   if(!this.still(s,seq))return
   if(!r||r.yardId!==s.context.yardId||!Array.isArray(r.reports)||r.reports.some(x=>!u.header(x,s)||x.month!==this.month)||new Set(r.reports.map(x=>x.id)).size!==r.reports.length)throw Error('月报清单所属院落或版本无法核对，已停止展示。')
   this.setData({loading:false,reports:r.reports.map(listView)})
  }catch(e){if(this.still(s,seq)&&!e.stale){this.handleError(e,s,seq);if(!this.data.blocked)this.setData({blocked:true,reports:[]})}}
 },
 changeMonth(e){
  if(!this.ready())return
  const month=String(e.detail.value||'').slice(0,7)
  if(!u.validMonth(month)){this.setData({error:'请选择当前或已经开始的业务月份。'});return}
  this.month=month;return this.refresh()
 },
 showSelected(r){
   this.clearPhoto();this._exportText=null;const view=u.reportView(r)
   this.setData({selected:view,source:null,original:null,photo:null,sourceFilter:'all',visibleSources:view.sourceRows.slice(0,30),visibleCount:Math.min(view.sourceRows.length,30),filterTotal:view.sourceRows.length,publishConfirmed:false,exportText:'',exportPreview:'',exportFormat:'',exportComplete:false})
 },
 async openReport(e){
  if(!this.ready())return
  const id=e.currentTarget.dataset.id,row=this.data.reports.find(x=>x.id===id)
  if(!row)return
  const s=this.s,seq=this._seq
  this.clearPhoto();this._exportText=null;this.setData({busy:true,selected:null,source:null,original:null,photo:null,exportText:'',exportPreview:'',exportFormat:'',exportComplete:false,error:''})
  try{
   const x=await api.request('/api/reports/'+encodeURIComponent(id),{snapshot:s})
   if(!this.still(s,seq))return
   const r=x?.report
   if(x?.yardId!==s.context.yardId||!u.contentValid(r,s)||r.id!==id||r.contentDigest!==row.contentDigest||r.revision!==row.revision||r.month!==this.month)throw Error('月报详情的院落、原版本或统计口径无法核对。')
   this.showSelected(r);this.setData({busy:false})
  }catch(err){this.handleError(err,s,seq)}
 },
 backList(){if(this.ready()){this.clearPhoto();this._exportText=null;this.setData({selected:null,source:null,original:null,photo:null,visibleSources:[],publishConfirmed:false,exportText:'',exportPreview:'',exportFormat:'',exportComplete:false})}},
 selectFilter(e){
  if(!this.ready()||!this.data.selected)return
  const key=e.currentTarget.dataset.type
  if(!['all','observation','task','issue','work-order','expense','settlement'].includes(key))return
  const rows=this.data.selected.sourceRows.filter(x=>key==='all'||x.type===key)
  this.clearPhoto();this.setData({sourceFilter:key,visibleSources:rows.slice(0,30),visibleCount:Math.min(rows.length,30),filterTotal:rows.length,source:null,original:null,photo:null})
 },
 moreSources(){
  if(!this.ready()||!this.data.selected)return
  const rows=this.data.selected.sourceRows.filter(x=>this.data.sourceFilter==='all'||x.type===this.data.sourceFilter),n=Math.min(rows.length,this.data.visibleCount+30)
  this.setData({visibleSources:rows.slice(0,n),visibleCount:n})
 },
 preview(){
  if(!this.ready()||this.s.context.role!=='manager'||!u.validMonth(this.month))return
  this.session.saveDraft(pendingKey,{kind:'preview',path:'/api/reports/preview',payload:{month:this.month},clientRequestId:api.requestId(),month:this.month})
  return this.retry()
 },
 confirmPublish(e){if(this.ready()&&this.s.context.role==='manager'&&this.data.selected?.state==='draft')this.setData({publishConfirmed:Array.isArray(e.detail.value)&&e.detail.value.includes('publish')})},
 publish(){
  const r=this.data.selected
  if(!this.ready()||this.s.context.role!=='manager'||!r||r.state!=='draft'||!this.data.publishConfirmed)return
  this.session.saveDraft(pendingKey,{kind:'publish',path:'/api/reports/'+encodeURIComponent(r.id)+'/publish',payload:{expectedDigest:r.contentDigest,confirm:true},clientRequestId:api.requestId(),month:r.month,id:r.id,revision:r.revision,digest:r.contentDigest})
  return this.retry()
 },
 async retry(){
  if(!this.current()||this.data.busy||this.s.context.role!=='manager')return
  const s=this.s,seq=this._seq,p=this.pendingRecord()
  if(!p||p.month!==this.month)return
  this.setData({pending:true,busy:true,error:'',receipt:''})
  try{
   const x=await api.request(p.path,{snapshot:s,method:'POST',data:{...p.payload,clientRequestId:p.clientRequestId}})
   if(!this.still(s,seq))return
   const r=x?.report
   if(x?.yardId!==s.context.yardId||!u.contentValid(r,s)||!u.header(x.currentReport,s)||x.currentReport.id!==r.id||r.month!==p.month||(p.kind==='preview'&&r.state!=='draft')||(p.kind==='publish'&&(r.id!==p.id||r.revision!==p.revision||r.contentDigest!==p.digest||r.state!=='published')))throw Error('未收到与原报告、院落、版本及统计口径一致的确认回执。')
   const a=this.pendingRecord();if(a?.clientRequestId===p.clientRequestId)this.session.clearDraft(pendingKey)
   const receipt=p.kind==='preview'?'已收到预览回执，当前状态以重新读取为准（尚未发布的预览不会给业主展示）。':'已收到本院月报发布回执，业主权限内可读取此只读版本。'
   await this.refresh({receipt})
   if(this.ready()&&this.data.reports.some(v=>v.id===r.id))await this.openReport({currentTarget:{dataset:{id:r.id}}})

  }catch(e){
   if(!this.still(s,seq)||e.stale)return
   if(e.status===401||e.status===403||e.status===404){if(this.pendingRecord()?.clientRequestId===p.clientRequestId)this.session.clearDraft(pendingKey);this.handleError(e,s,seq);return}
   if([400,409,422].includes(e.status)&&e.code!=='IDEMPOTENCY_CONFLICT'){
    if(this.pendingRecord()?.clientRequestId===p.clientRequestId)this.session.clearDraft(pendingKey)
    this.setData({pending:false,busy:false,publishConfirmed:false,error:api.issueText(e),selected:null,visibleSources:[],source:null,original:null,photo:null})
   }else this.setData({busy:false,pending:true,error:api.issueText(e)+' 未确认成功，保留原提交编号，请核对后重试。'})
  }
 },
 async openSource(e){
  if(!this.ready()||!this.data.selected)return
  const r=this.data.selected,ref=e.currentTarget.dataset.ref,expected=r.sourceRows.find(x=>x.ref===ref)
  if(!expected)return
  const s=this.s,seq=this._seq
  this.clearPhoto();this.setData({busy:true,error:'',source:null,original:null,photo:null})
  try{
   const x=await api.request('/api/reports/'+encodeURIComponent(r.id)+'/source/'+ref,{snapshot:s})
   if(!this.still(s,seq))return
   if(!x||x.yardId!==s.context.yardId||!u.sourceValid(x.source)||x.source.ref!==ref||x.source.type!==expected.type||x.source.entityId!==expected.entityId||x.source.entryId!==expected.entryId||!u.equal(x.source,r.content.sources.find(v=>v.ref===ref)))throw Error('月报来源对象无法核对。')
   this.setData({busy:false,source:u.sourceView(x.source)})
  }catch(err){this.handleError(err,s,seq)}
 },
 closeSource(){if(this.ready()){this.clearPhoto();this.setData({source:null,original:null,photo:null})}},
 async openOriginal(){
  const z=this.data.source
  if(!this.ready()||!z)return
  const due=z.type==='observation'?'/api/observations/':z.type==='issue'?'/api/issues/':null
  if(['work-order','expense','settlement'].includes(z.type)){
   api.navigate('/pages/workorder-detail/index?yardId='+encodeURIComponent(this.s.context.yardId)+'&id='+encodeURIComponent(z.entityId));return
  }
  if(!due&&z.type!=='task')return
  const s=this.s,seq=this._seq
  this.setData({busy:true,error:'',original:null})
  try{
   const x=await api.request(due?due+encodeURIComponent(z.entityId):'/api/tasks',{snapshot:s})
   if(!this.still(s,seq))return
   const v=due?(z.type==='observation'?x.observation:x.issue):(Array.isArray(x.occurrences)?x.occurrences.find(t=>t.id===z.entityId):null)
   if(x.yardId!==s.context.yardId||!v||v.id!==z.entityId||v.yardId!==s.context.yardId||z.pointId&&v.pointId!==z.pointId)throw Error('原记录与月报来源无法核对。')
   this.setData({busy:false,original:{id:v.id,typeLabel:z.typeLabel,statusText:u.stateText(v.result||v.status||v.state),version:v.version,businessDate:v.businessDate||v.date||'',note:typeof v.note==='string'?v.note:'',notice:'原记录当前状态可能晚于本月报快照，不会修改已发布报告。'}})
  }catch(err){this.handleError(err,s,seq)}
 },
 async openPhoto(e){
  if(!this.ready()||!this.data.source)return
  const id=e.currentTarget.dataset.id,z=this.data.source
  if(!z.photoIds.includes(id))return
  const s=this.s,seq=this._seq
  this.clearPhoto();this.setData({busy:true,error:'',photo:null})
  try{
   const work=['work-order','expense','settlement'].includes(z.type),meta=work?'/api/work-orders/'+encodeURIComponent(z.entityId)+'/evidence/'+encodeURIComponent(id)+'/meta':'/api/attachments/'+encodeURIComponent(id)
   const x=await api.request(meta,{snapshot:s})
   if(!this.still(s,seq))return
   const a=x?.attachment
   if(!x||x.yardId!==s.context.yardId||(work&&x.orderId!==z.entityId)||!a||a.id!==id||a.yardId!==s.context.yardId||z.pointId&&a.pointId!==z.pointId||!u.digest(a.sha256)||!Number.isSafeInteger(a.bytes)||a.bytes<1)throw Error('照片权限或归属无法核对。')
   this.setData({busy:false,photo:{id:a.id,sha256:a.sha256,bytes:a.bytes,mimeType:a.mimeType,capturedAt:u.displayTime(a.capturedAt),receivedAt:u.displayTime(a.receivedAt),state:a.state,previewStatus:a.previewStatus}})
   if(!wx.env?.USER_DATA_PATH||!wx.getFileSystemManager)return
   const valid=()=>this.still(s,seq)&&this.data.source?.ref===z.ref&&this.data.photo?.id===id
   this.setData({busy:true});let path
   try{path=await materializeOriginal(wx,api.baseUrl(wx),api.buildHeaders(s),a,api.requestId,valid,work?z.entityId:undefined);const verify=await api.request(meta,{snapshot:s});if(!valid()||verify.yardId!==s.context.yardId||(work&&verify.orderId!==z.entityId)||!u.equal(verify.attachment,a))throw Error('原件权限或版本已变化');this._photoPath=path;this.setData({busy:false,photo:{...this.data.photo,path}})}catch(err){if(path)await erase(wx,path);if(valid()){if([401,403,404].includes(err.status)){this.setData({photo:null,busy:false});this.handleError(err,s,seq)}else this.setData({busy:false,error:'照片资料已收到，但原件查看未确认：'+api.issueText(err)})}}
  }catch(err){this.handleError(err,s,seq)}
 },
 async exportReport(e){
  if(!this.ready()||this.data.selected?.state!=='published')return
  const r=this.data.selected,format=e.currentTarget.dataset.format
  if(!['json','csv'].includes(format))return
  const s=this.s,seq=this._seq
  this._exportText=null;this.setData({busy:true,error:'',exportText:'',exportPreview:'',exportFormat:'',exportComplete:false})
  try{
   let text
   if(format==='json'){
    const x=await api.request('/api/reports/'+encodeURIComponent(r.id)+'/export?format=json',{snapshot:s})
    if(!u.exportJsonValid(x,r))throw Error('脱敏导出的报告版本无法核对。')
    text=JSON.stringify(x,null,2)
   }else text=await u.csvRead(s,r,this.session,wx)
   if(!this.still(s,seq))return
   const complete=text.length<=512000
   this._exportText=complete?text:null;this.setData({busy:false,exportFormat:format.toUpperCase(),exportPreview:text.slice(0,8000),exportText:'',exportComplete:complete})
  }catch(err){this.handleError(err,s,seq)}
 },
 copyExport(){
  if(!this.ready()||!this.data.exportComplete||!this._exportText||typeof wx.setClipboardData!=='function')return
  const s=this.s,text=this._exportText,seq=this._seq,id=this.data.selected?.id
  if(!this.session.isCurrent(s))return
  wx.setClipboardData({data:text,success:()=>{if(this.still(s,seq)&&this.data.selected?.id===id&&this._exportText===text)this.setData({receipt:'已将脱敏内容复制至本机剪贴板；不是微信文件下载。'})},fail:()=>{if(this.still(s,seq)&&this.data.selected?.id===id&&this._exportText===text)this.setData({error:'剪贴板操作未确认成功。'})}})
 },
 closeExport(){if(this.ready()){this._exportText=null;this.setData({exportText:'',exportPreview:'',exportFormat:'',exportComplete:false})}},
 home(){api.home()}
})
