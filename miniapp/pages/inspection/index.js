const preview=require('../../utils/private-preview')
const api=require('../../utils/api')
const H=require('../../utils/inspection')
const {orderState}=require('../../utils/v04-workorder')
const {cameraPhoto,readCandidate}=require('../../utils/photo-transfer')
const {materializeOriginal,erase,purge}=require('../../utils/private-original')
const initial=()=>({yardName:'',sourceText:'',scanContext:false,point:null,configs:[],configPicker:[],candidates:[],issues:[],latest:null,history:[],historyError:'',tasks:[],linkChoices:[],...preview.initial,privateOriginal:null,canObserve:false,manualConfirmed:false,replayOnly:false,loading:true,blocked:false,mismatch:false,mode:'observe',issue:null,form:H.defaultForm(),activeConfig:null,photoRows:[],resultOptions:H.RESULT_OPTIONS,busy:false,pending:false,error:'',receipt:null,aux:null,auxPending:false,auxReason:'',auxTaskId:'',resolveDraft:null,resolveReason:'',resolveConfirmed:false,resolvePending:false,resolutionDetail:null})
function eventId(e,name){return e&&e.currentTarget&&e.currentTarget.dataset&&e.currentTarget.dataset[name]}
const statusPhoto=s=>({captured:'待上传',uploading:'正在上传',failed:'未确认，请重试',uploaded:'已收到照片回执'})[s]||'状态待核对'
function version(v){return v&&Number.isSafeInteger(v.version)&&v.version>=1}
Page({
 data:initial(),
 onLoad(q){if(wx.hideShareMenu)wx.hideShareMenu();this.session=getApp().session;this.query=q;try{this.expected=H.expectedFromQuery(q,this.session.snapshot())}catch(e){this.expected=null;this.setData({blocked:true,loading:false,error:api.issueText(e)})}},
 onShow(){return this.load()},
 onHide(){this.clearOriginal();this._seq=(this._seq||0)+1;this.record=null;this.details=null;this.setData(initial())},
 onUnload(){this.onHide()},
 onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
 active(s=this.s,seq=this._seq){return !!(this.expected&&H.actualContext(s,this.expected)&&this.session.isCurrent(s)&&seq===this._seq&&!this.positionMismatch)},
 contextKey(mode='observe',issueId=''){const e=this.expected;return '__v03b:'+JSON.stringify([e.pointId,e.source,e.scanCode,mode,issueId])},
 auxKey(){return this.contextKey('aux','')},
 resolveKey(){return this.contextKey('resolve','')},
 async load(receipt=null){
  this.clearOriginal();const seq=(this._seq||0)+1;this._seq=seq
  const s=this.session.snapshot();this.s=s
  const e=this.expected
  this.setData({...initial(),yardName:s.context&&s.context.yardName||'',scanContext:e?.source==='scan',sourceText:e&&e.source==='scan'?'扫码入口 · 每次提交再次核验标签':'明确手工选择点位 · 非扫码',receipt})
  if(!e||!H.actualContext(s,e)||this.positionMismatch){this.setData({blocked:true,mismatch:!!this.positionMismatch,loading:false,error:'当前位置或身份不符，停止写入。请返回重新核对。'});return}
  try{
   await purge(wx)
   if(!this.active(s,seq))return
   const url='/api/points/'+encodeURIComponent(e.pointId)+(e.source==='scan'?'?scanCode='+encodeURIComponent(e.scanCode):'')
   const raw=await api.request(url,{snapshot:s})
   if(!this.active(s,seq))return
   const d=H.pointReply(raw,e);this.details=d
   try{const h=await api.request('/api/observations?pointId='+encodeURIComponent(e.pointId),{snapshot:s});if(!h||h.yardId!==e.yardId||!Array.isArray(h.observations)||h.observations.some(x=>!H.objectInPoint(x,e)))throw Error('历史记录所属院落或点位不符。');d.history=h.observations;const selected=this.query&&this.query.observationId;if(H.opaque(selected)&&d.history.some(v=>v.id===selected))d.history=[...d.history].sort((a,b)=>(b.id===selected)-(a.id===selected))}catch(err){if(err.stale)throw err;d.history=[];this.setData({historyError:api.issueText(err)})}
   if(!this.active(s,seq))return
   let mode=this.mode||'observe',issueId=this.issueId||'',issue=d.issues.find(i=>i.id===issueId&&H.list(i.allowedActions).includes('progress'))
   if(mode==='progress'&&!issue){mode='observe';issueId=''}
   const selectedTask=this.query&&this.query.taskId
   if(H.opaque(selectedTask)&&d.tasks.some(v=>v.id===selectedTask))d.tasks=[...d.tasks].sort((a,b)=>(b.id===selectedTask)-(a.id===selectedTask))
   this.setData({point:{...d.point,statusText:H.resultText(d.point.status)},history:d.history.map(v=>this.observationView(v)),configs:d.configs,configPicker:[{label:'临时报事 / 不指定服务'},...d.configs.map(x=>({label:x.serviceCode}))],candidates:d.candidates,latest:d.latest?this.observationView(d.latest):null,
    tasks:d.tasks.map(t=>({...t,canReview:H.list(t.allowedActions).includes('review'),canReturn:H.list(t.allowedActions).includes('return'),stateText:({'scheduled':'已安排','in-progress':'进行中','review-pending':'待复核','reviewed':'已复核','not-inspected':'未检查','paused':'已暂停'})[t.state]||'状态待核对'})),linkChoices:d.latest?d.tasks.filter(t=>H.list(d.latest.candidates).includes(t.id)&&['scheduled','in-progress'].includes(t.state)):[],
    issues:d.issues.map(i=>({...i,canResolve:e.role==='manager'&&e.source==='manual'&&H.list(i.allowedActions).includes('resolve')&&['open','monitoring','linked-work','reported','triaged'].includes(i.status)&&H.opaque(i.orderId)&&i.workOrder?.id===i.orderId&&i.workOrder.status==='closed'&&version(i.workOrder)&&version(i),orderLink:H.opaque(i.orderId)&&i.workOrder?.id===i.orderId&&version(i.workOrder)&&orderState(i.workOrder.status)!=='状态待核对'?{id:i.orderId,statusText:orderState(i.workOrder.status),version:i.workOrder.version}:null,statusText:H.issueText(i.status||i.state),canProgress:H.list(i.allowedActions).includes('progress'),pending:!!(this.session.getDraft(this.contextKey('progress',i.id))||{}).command})),
    canObserve:d.canObserve&&e.role==='manager',manualConfirmed:e.source==='scan'||!!this.manualConfirmed,loading:false})
   this.restore(mode,issueId)
   if(this.session.getDraft(this.auxKey()))this.restoreAux()
   const resolve=this.session.getDraft(this.resolveKey());if(resolve){this.setData({resolveDraft:{issueId:resolve.issueId,orderId:resolve.body.orderId,issueVersion:resolve.body.expectedIssueVersion,orderVersion:resolve.body.expectedOrderVersion},resolveReason:resolve.body.reason,resolveConfirmed:true,resolvePending:true,error:'原问题结案结果未确认，请按原编号重新核对。'})}
  }catch(err){
   if(!this.active(s,seq)||err.stale)return
   // No automatic fallback to hand-selected point when a scanned label is invalid.
   const mode=this.mode||'observe',key=this.contextKey(mode,this.issueId||''),old=this.expected.source==='scan'?this.session.getDraft(key):null
   if(old&&old.command){
    this.key=key;this.record=old
    this.setData({loading:false,blocked:false,replayOnly:true,manualConfirmed:true,pending:true,error:'当前标签无法核对，仅可按原编号查询此前可能已送达的提交；禁止任何新登记。'})
    this.sync()
   }else this.setData({loading:false,blocked:true,error:api.issueText(err)+' 请返回重新核对入口及位置。'})
  }
 },
 observationView(v){return {...v,resultText:H.resultText(v.result)+(v.status==='corrected'?' · 已补正':''),matchingText:H.matchingText(v.matching),attachmentCount:H.list(v.attachmentIds).length,canCorrect:H.list(v.allowedActions).includes('correct'),canLink:H.list(v.allowedActions).includes('link')}},
 restore(mode,issueId=''){
  this.mode=mode;this.issueId=issueId;this.key=this.contextKey(mode,issueId)
  const found=this.session.getDraft(this.key)
  this.record=found?{...found,form:{...found.form},photos:H.list(found.photos).map(p=>({...p,status:p.status==='uploading'?'failed':p.status}))}:{createId:api.requestId(),draft:null,form:H.defaultForm(mode==='observe'?this.details.automaticService:''),photos:[],command:null}
  this.setData({mode,issue:mode==='progress'?this.details.issues.find(i=>i.id===issueId)||null:null,error:found&&found.command?'原提交尚未核实，请按原编号重试。':'',receipt:null})
  this.sync()
 },
 sync(){
  if(!this.record)return
  const f=this.record.form
  this.setData({form:{...f},activeConfig:H.currentConfig(this.details&&this.details.configs,f.serviceCode),pending:!!this.record.command,
   photoRows:this.record.photos.map((p,i)=>({id:p.id,title:'第 '+(i+1)+' 张',status:p.status,statusText:statusPhoto(p.status),statusNote:p.error||'',receiptId:p.attachmentId||'',receivedAt:p.receivedAt||'',mimeType:p.mimeType||''}))})
 },
 save(){
  if(this.record&&this.active()&&this.key)this.session.saveDraft(this.key,{...this.record,form:{...this.record.form},photos:this.record.photos.map(p=>({...p}))})
 },
 canWrite(){return !!(this.active()&&this.data.canObserve&&!this.data.loading&&!this.data.blocked&&!this.data.mismatch&&this.data.manualConfirmed)},
 editable(){return this.canWrite()&&!this.data.busy&&!this.data.pending&&!this.data.auxPending&&!this.data.resolvePending},
 fail(e){this.setData({error:typeof e==='string'?e:api.issueText(e)})},
 confirmManual(){if(this.expected&&this.expected.source==='manual'&&this.active()&&!this.data.blocked&&this.data.point){this.manualConfirmed=true;this.setData({manualConfirmed:true})}},
 mismatch(){if(!this.data.busy&&!this.data.pending&&!this.data.auxPending){this.positionMismatch=true;this._seq++;this.setData({mismatch:true,blocked:true,canObserve:false,error:'位置不符，已停止此页写入。请返回重新扫码或核对标签；错误标签应从标签管理停用换发。'})}},
 changeMode(e){
  if(!this.editable())return
  const mode=eventId(e,'mode'),id=eventId(e,'id')||''
  if(mode==='progress'&&!this.details.issues.some(x=>x.id===id&&H.list(x.allowedActions).includes('progress')))return
  if(!['observe','progress'].includes(mode))return
  this.save();this.restore(mode,mode==='observe'?'':id)
 },
 chooseService(e){
  if(!this.editable()||this.mode!=='observe')return
  const index=Number(e.detail.value),config=index>0?this.details.configs[index-1]:null
  this.record.form={...this.record.form,serviceCode:config?config.serviceCode:'',problemOption:'',reading:''};this.save();this.sync()
 },
 chooseResult(e){
  if(!this.editable()||this.mode!=='observe')return
  const result=eventId(e,'id')
  if(!H.RESULT_OPTIONS.some(v=>v.id===result))return
  this.record.form.result=result;this.record.form.observedAt=new Date().toISOString();this.record.form.problemOption='';this.record.form.safeReason='';this.record.form.recheckDate='';this.record.form.newProblemConfirmed=false
  this.save();this.sync()
  if(result==='normal'&&H.canOneTapNormal(this.record.form,this.details,this.record.photos)&&!this.record.form.note)return this.submit()
 },
 chooseProblem(e){
  if(!this.editable())return
  const v=eventId(e,'id'),c=H.currentConfig(this.details.configs,this.record.form.serviceCode)
  if(c&&H.list(c.problemOptions).includes(v)){this.record.form.problemOption=v;this.save();this.sync()}
 },
 edit(e){
  if(!this.editable())return
  const field=eventId(e,'field')
  if(!['note','reading','safeReason','recheckDate','observedDate','observedTime','backfillReason','progressText'].includes(field))return
  this.record.form[field]=e.detail.value;this.save();this.sync()
 },
 newProblem(){if(this.editable()&&this.mode==='observe'){this.record.form.newProblemConfirmed=true;this.save();this.sync()}},
 backfill(e){if(this.editable()){this.record.form.backfill=H.list(e.detail.value).includes('backfill');if(this.record.form.backfill)this.record.form.unknownTime=false;this.save();this.sync()}},
 unknownTime(e){if(this.editable()){this.record.form.unknownTime=H.list(e.detail.value).includes('unknown');if(this.record.form.unknownTime)this.record.form.backfill=false;this.save();this.sync()}},
 async ensureDraft(s,seq){
  if(this.record.draft)return this.record.draft
  const e=this.expected,body={pointId:e.pointId,source:e.source,clientRequestId:this.record.createId}
  if(e.source==='scan')body.scanCode=e.scanCode
  this.save()
  const r=await api.request('/api/observation-drafts',{method:'POST',snapshot:s,data:body})
  if(!this.active(s,seq))throw Object.assign(Error('位置或身份变化'),{stale:true})
  if(!H.checkDraft(r,e))throw Error('服务器草稿回执院落、点位或来源不符。')
  this.record.draft=r.draft;this.save();return r.draft
 },
 async takePhoto(){
  if(!this.editable()||this.record.photos.length>=8)return
  const s=this.s,seq=this._seq
  this.setData({busy:true,error:''})
  try{
   const file=await cameraPhoto(wx)
   if(!this.active(s,seq)||!this.canWrite())return
   const photo={id:api.requestId(),clientRequestId:api.requestId(),path:file.path,status:'captured',error:''}
   this.record.photos.push(photo);this.save();this.sync();this.setData({busy:false})
   return this.uploadPhoto({currentTarget:{dataset:{id:photo.id}}})
  }catch(err){if(this.active(s,seq))this.setData({busy:false,error:api.issueText(err)})}
 },
 async uploadPhoto(e){
  if(!this.editable())return
  const photo=this.record.photos.find(p=>p.id===eventId(e,'id'))
  if(!photo||photo.status==='uploaded')return
  const s=this.s,seq=this._seq,expected=this.expected
  this.setData({busy:true,error:''});photo.status='uploading';photo.error='';this.save();this.sync()
  try{
   const draft=await this.ensureDraft(s,seq)
   const bytes=await readCandidate(wx,photo.path)
   if(!this.active(s,seq))return
   if(photo.sha256&&(photo.sha256!==bytes.sha256||photo.mimeType!==bytes.mimeType||photo.bytes!==bytes.bytes))throw Error('临时照片与原提交字节不同，不能沿用原编号。请明确移出本次引用后重拍。')
   photo.sha256=bytes.sha256;photo.mimeType=bytes.mimeType;photo.bytes=bytes.bytes;this.save()
   const payload={pointId:expected.pointId,draftId:draft.id,clientRequestId:photo.clientRequestId,mimeType:bytes.mimeType,sha256:bytes.sha256,base64:bytes.base64,capturedAt:null,captureSource:'camera'}
   const result=await api.request('/api/attachments',{method:'POST',snapshot:s,data:payload})
   if(!this.active(s,seq))return
   if(!H.checkAttachment(result,expected,draft,photo,s.identity.id))throw Error('未收到对应院落、点位及原件 SHA 的有效照片回执。')
   photo.status='uploaded';photo.attachmentId=result.receipt.id;photo.receivedAt=result.receipt.receivedAt;photo.path='';photo.error=''
   this.save();this.sync();this.setData({busy:false})
   if(result.historicalReceipt&&result.canWrite===false)this.setData({blocked:true,canObserve:false,error:'已核实历史照片上传回执，但原扫码或草稿已失效。不会继续记录，请重新核对入口。'})
  }catch(err){
   if(!this.active(s,seq)||err.stale)return
   photo.status='failed';photo.error=api.issueText(err)+' 原编号保留。';this.save();this.sync();this.setData({busy:false,error:photo.error})
  }
 },
 removePhoto(e){
  if(!this.editable())return
  const id=eventId(e,'id')
  this.record.photos=this.record.photos.filter(p=>p.id!==id)
  this.save();this.sync();this.setData({error:'已移出本次引用，未删除或修改服务端可能已保留的原件。'})
 },
 async submit(){
  if((!this.canWrite()&&!(this.data.replayOnly&&this.active()&&this.record&&this.record.command))||this.data.busy||this.data.auxPending||this.data.resolvePending)return
  const s=this.s,seq=this._seq
  this.setData({busy:true,error:'',receipt:null})
  try{
   if(!this.record.command){
    let details
    if(this.mode==='progress'){
     const issue=this.details.issues.find(i=>i.id===this.issueId&&H.list(i.allowedActions).includes('progress')&&version(i))
     if(!issue)throw Error('问题版本或状态已变化，请重新核对。')
     const text=H.text(this.record.form.progressText);if(!text)throw Error('请说明本次实际进展。')
     details={kind:'progress',path:'/api/issues/'+encodeURIComponent(issue.id)+'/progress',body:{text,expectedVersion:issue.version,attachmentIds:H.photoIds(this.record.photos)},issueId:issue.id}
    }else details={kind:'observation',path:'/api/observations',body:H.observationBody(this.record.form,this.details,this.record.photos)}
    const draft=await this.ensureDraft(s,seq);details.body.draftId=draft.id
    if(!this.active(s,seq))return
    if(details.kind==='observation')details.body.pointId=this.expected.pointId
    this.record.command={...details,body:{...details.body,clientRequestId:api.requestId()}};this.save();this.sync()
   }
   const c=this.record.command
   const r=await api.request(c.path,{method:'POST',snapshot:s,data:c.body})
   if(!this.active(s,seq))return
   let receipt
   if(c.kind==='observation'){
    if(!H.checkObservation(r,this.expected,c.body))throw Error('未收到与本点位、本次实际状态和照片对应的观察回执。')
    receipt={kind:'observation',id:r.observation.id,resultText:H.resultText(r.observation.result),matchingText:H.matchingText(r.observation.matching),issueId:r.issue&&r.issue.id||'',attachmentCount:r.observation.attachmentIds.length,submittedAt:r.observation.submittedAt}
   }else{
    if(!r||r.yardId!==this.expected.yardId||!H.objectInPoint(r.issue,this.expected)||r.issue.id!==c.issueId||!version(r.issue)||r.issue.version<=c.body.expectedVersion)throw Error('问题进展回执不符，不能确认成功。')
    receipt={kind:'progress',id:r.issue.id,attachmentCount:c.body.attachmentIds.length}
   }
   this.session.clearDraft(this.key);this.record=null
   await this.load(receipt);if(this.active())this.setData({receipt})
  }catch(err){
   if(!this.active(s,seq)||err.stale)return
   if(err.status===409&&err.code==='SCAN_CONTEXT_INVALID')this.setData({blocked:true,replayOnly:false})
   else if(this.record.command&&([400,422].includes(err.status)||(err.status===409&&['STATE_CONFLICT','VERSION_CONFLICT'].includes(err.code)))){this.record.command=null;this.save();this.sync()}
   this.setData({busy:false,error:api.issueText(err)+(this.record.command?' 原提交编号及内容保留，请按原编号重试。':' 原草稿已保留。')})
  }
 },
 currentAttachmentIds(){
  if(!this.details)return []
  return [...new Set([...(this.details.latest?H.list(this.details.latest.attachmentIds):[]),...H.list(this.details.history).flatMap(o=>H.list(o.attachmentIds)),...this.details.issues.flatMap(i=>H.list(i.attachmentIds))])]
 },
 openPreview(e){return preview.open(this,e.currentTarget.dataset.id,false)},
  closePreview(){preview.release(this)},
  clearOriginal(){
   preview.release(this)
  const path=this.privateFile;this.privateFile=null;this.originalSeq=(this.originalSeq||0)+1
  if(path)erase(wx,path)
  if(this.data&&this.data.privateOriginal)this.setData({privateOriginal:null})
 },
 async openOriginal(e){
  if(!this.active()||this.data.loading||this.data.blocked||this.data.busy)return
  const id=eventId(e,'id')
  if(!this.currentAttachmentIds().includes(id))return
  this.clearOriginal()
  const s=this.s,seq=this._seq,originalSeq=this.originalSeq,valid=()=>this.active(s,seq)&&this.originalSeq===originalSeq
  this.setData({busy:true,error:''})
  try{
   const r=await api.request('/api/attachments/'+encodeURIComponent(id),{snapshot:s}),a=r&&r.attachment
   if(!valid())return
   if(!r||r.yardId!==this.expected.yardId||!H.objectInPoint(a,this.expected)||a.id!==id||!Number.isSafeInteger(a.bytes))throw Error('附件元数据归属或编号不符。')
   this.setData({privateOriginal:{id:a.id,state:a.state,bytes:a.bytes,sha256:a.sha256,mimeType:a.mimeType,receivedAt:a.receivedAt,capturedAt:a.capturedAt||'未知',captureSource:a.captureSource,canReview:H.list(a.allowedActions).includes('review'),path:''}})
   const path=await materializeOriginal(wx,api.baseUrl(wx),api.buildHeaders(s),a,api.requestId,valid)
   if(!valid()){await erase(wx,path);return}
   this.privateFile=path
   // Re-read metadata before exposing the verified temporary bytes.
   const last=await api.request('/api/attachments/'+encodeURIComponent(id),{snapshot:s})
   if(!valid()||!last||last.yardId!==this.expected.yardId||!H.objectInPoint(last.attachment,this.expected)||last.attachment.id!==id||last.attachment.sha256!==a.sha256){this.clearOriginal();return}
   this.setData({busy:false,privateOriginal:{...this.data.privateOriginal,state:last.attachment.state,canReview:H.list(last.attachment.allowedActions).includes('review'),path}})
  }catch(err){
   if(!valid()||err.stale)return
   if(this.privateFile){erase(wx,this.privateFile);this.privateFile=null}
   if(err.status===401||err.status===403||err.status===404)this.setData({privateOriginal:null})
   this.setData({busy:false,error:api.issueText(err)+' 原件查看没有成功，不提供外部链接或假预览。'})
  }
 },
 chooseTaskReview(e){
  if(!this.editable())return
  const task=this.details.tasks.find(t=>t.id===eventId(e,'id')),decision=eventId(e,'decision')
  if(!task||!['review','return'].includes(decision)||!H.list(task.allowedActions).includes(decision)||!version(task))return
  this.setData({aux:{type:'task-review',taskId:task.id,version:task.version,decision},auxReason:'',auxTaskId:'',receipt:null})
 },
 choosePhotoReview(e){
  if(!this.editable())return
  const a=this.data.privateOriginal,decision=eventId(e,'decision')
  if(!a||!a.canReview||!['reviewed','rejected'].includes(decision))return
  this.setData({aux:{type:'photo-review',attachmentId:a.id,decision},auxReason:'',auxTaskId:'',receipt:null})
 },
 chooseAux(e){
  if(!this.editable())return
  const type=eventId(e,'action'),id=eventId(e,'id'),o=id?H.list(this.details.history).find(o=>o.id===id):this.details.latest
  if(!o||!version(o)||!['correct','link'].includes(type))return
  const permitted=H.list(o.allowedActions).includes(type)
  if(!permitted)return
  this.setData({aux:{type,observationId:o.id,version:o.version},linkChoices:this.details.tasks.filter(t=>H.list(o.candidates).includes(t.id)&&['scheduled','in-progress'].includes(t.state)),auxReason:'',auxTaskId:'',receipt:null})
 },
 chooseTask(e){if(this.editable()&&this.data.aux&&this.data.aux.type==='link'){const id=eventId(e,'id');if(this.data.linkChoices.some(t=>t.id===id))this.setData({auxTaskId:id})}},
 auxReason(e){if(this.editable())this.setData({auxReason:e.detail.value})},
 cancelAux(){if(this.editable())this.setData({aux:null,auxReason:'',auxTaskId:''})},
 restoreAux(){
  const old=this.session.getDraft(this.auxKey())
  if(old){const o=H.list(this.details&&this.details.history).find(v=>v.id===old.aux.observationId)||(this.details&&this.details.latest);this.setData({aux:old.aux,linkChoices:o?this.details.tasks.filter(t=>H.list(o.candidates).includes(t.id)&&['scheduled','in-progress'].includes(t.state)):[],auxPending:true,auxReason:old.body.reason||'',auxTaskId:old.body.taskId||'',error:'原补正、复核或关联提交尚未核实，请按原编号重试。'})}
 },
 async submitAux(){
  if(!this.canWrite()||this.data.busy||this.data.pending||this.data.resolvePending)return
  const s=this.s,seq=this._seq,key=this.auxKey()
  let entry=this.session.getDraft(key)
  if(!entry){
   const a=this.data.aux;if(!a)return
   const body={clientRequestId:api.requestId()},reason=H.text(this.data.auxReason);let path=''
   if(a.type==='task-review'){body.expectedVersion=a.version;body.decision=a.decision;if(reason)body.reason=reason;if(a.decision==='return'&&!reason){this.fail('退回须说明原因。');return}path='/api/tasks/'+encodeURIComponent(a.taskId)+'/review'}
   else if(a.type==='photo-review'){body.decision=a.decision;if(reason)body.reason=reason;if(a.decision==='rejected'&&!reason){this.fail('退回照片须说明原因。');return}path='/api/attachments/'+encodeURIComponent(a.attachmentId)+'/review'}
   else {
    body.expectedVersion=a.version
    if(a.type==='correct'){body.reason=reason;if(!reason){this.fail('补正必须说明原因。');return}}
    else{body.taskId=this.data.auxTaskId;body.reason=reason;if(!this.data.linkChoices.some(t=>t.id===body.taskId)||!reason){this.fail('请选择实际候选任务并填写明确关联原因。');return}}
    path='/api/observations/'+encodeURIComponent(a.observationId)+'/'+a.type
   }
   entry={aux:a,path,body};this.session.saveDraft(key,entry)
  }
  this.setData({busy:true,auxPending:true,error:''})
  try{
   const r=await api.request(entry.path,{method:'POST',snapshot:s,data:entry.body})
   if(!this.active(s,seq))return
   if(!r||r.yardId!==this.expected.yardId)throw Error('服务器回执院落不符。')
   let receipt
   if(entry.aux.type==='task-review'){
    const t=r.occurrence
    if(!H.objectInPoint(t,this.expected)||t.id!==entry.aux.taskId||!version(t)||t.version<=entry.body.expectedVersion||t.state!==(entry.body.decision==='review'?'reviewed':'in-progress'))throw Error('任务复核回执与实际发生项不符。')
    receipt={kind:'task-review',id:t.id,reviewDecision:entry.body.decision}
   }else if(entry.aux.type==='photo-review'){
    const p=r.receipt
    if(!p||p.attachmentId!==entry.aux.attachmentId||p.state!==entry.body.decision||p.reviewedBy!==s.identity.id)throw Error('照片复核回执不符。')
    receipt={kind:'photo-review',id:p.attachmentId,reviewDecision:entry.body.decision}
   }else{
    const o=r.observation
    if(!H.objectInPoint(o,this.expected)||o.id!==entry.aux.observationId||!version(o)||o.version<=entry.body.expectedVersion||(entry.aux.type==='link'&&o.taskId!==entry.body.taskId)||(entry.aux.type==='correct'&&o.status!=='corrected'))throw Error('补正或关联回执不符，不能确认成功。')
    receipt={kind:entry.aux.type,id:o.id,matchingText:H.matchingText(o.matching)}
   }
   this.session.clearDraft(key)
   await this.load(receipt);if(this.active())this.setData({receipt})
  }catch(err){if(this.active(s,seq)&&!err.stale){if([400,422].includes(err.status)||(err.status===409&&['STATE_CONFLICT','VERSION_CONFLICT'].includes(err.code))){this.session.clearDraft(key);this.setData({busy:false,auxPending:false,error:api.issueText(err)+' 请刷新版本后重新明确操作。'})}else this.setData({busy:false,error:api.issueText(err)+' 原提交编号保留，请核对后重试。'})}}
 },
 resolveAvailable(id){
  const issue=this.details?.issues.find(x=>x.id===id&&H.objectInPoint(x,this.expected))
  return issue&&['open','monitoring','linked-work','reported','triaged'].includes(issue.status)&&H.list(issue.allowedActions).includes('resolve')&&H.opaque(issue.orderId)&&issue.workOrder?.id===issue.orderId&&issue.workOrder.status==='closed'&&version(issue.workOrder)&&version(issue)?issue:null
 },
 async checkedResolutionSource(i,s,seq){
  const [ir,wr]=await Promise.all([api.request('/api/issues/'+encodeURIComponent(i.id),{snapshot:s}),api.request('/api/work-orders/'+encodeURIComponent(i.orderId),{snapshot:s})])
  if(!this.active(s,seq))return null
  const issue=ir?.issue,o=wr?.order
  if(ir?.yardId!==this.expected.yardId||!H.objectInPoint(issue,this.expected)||issue.id!==i.id||issue.orderId!==i.orderId||issue.workOrder?.id!==i.orderId||issue.workOrder.status!=='closed'||wr?.yardId!==this.expected.yardId||!H.objectInPoint(o,this.expected)||o.id!==i.orderId||o.issueId!==i.id||o.state!=='closed'||!version(o)||!version(issue)||o.version!==issue.workOrder.version)throw Error('问题或同源工单的实际详情、归属或关闭状态无法核实。')
  return {issue,order:o}
 },
 async chooseResolve(e){
  if(!this.editable()||this.expected.role!=='manager'||this.expected.source!=='manual'||this.data.aux)return
  const i=this.resolveAvailable(eventId(e,'id'));if(!i)return
  const s=this.s,seq=this._seq;this.setData({busy:true,error:''})
  try{const current=await this.checkedResolutionSource(i,s,seq);if(!current)return;const v=current.issue,o=current.order;if(v.version!==i.version||o.version!==i.workOrder.version||!H.list(v.allowedActions).includes('resolve'))throw Error('问题或工单版本/操作资格已变化，请刷新。')
   this.setData({busy:false,resolveDraft:{issueId:v.id,orderId:o.id,issueVersion:v.version,orderVersion:o.version},resolveReason:'',resolveConfirmed:false,resolutionDetail:null,receipt:null,error:''})
  }catch(err){if(this.active(s,seq)&&!err.stale)this.setData({busy:false,error:api.issueText(err)})}
 },
 editResolve(e){if(this.editable()&&this.data.resolveDraft)this.setData({resolveReason:e.detail.value,resolveConfirmed:false})},
 confirmResolve(e){if(this.editable()&&this.data.resolveDraft)this.setData({resolveConfirmed:H.list(e.detail.value).includes('confirm')})},
 cancelResolve(){if(this.editable())this.setData({resolveDraft:null,resolveReason:'',resolveConfirmed:false})},
 validResolution(x,issueId,orderId){
  const r=x?.resolution
  return x?.yardId===this.expected.yardId&&H.objectInPoint(r,this.expected)&&H.opaque(r.id)&&r.issueId===issueId&&r.orderId===orderId&&r.status==='resolved'&&H.opaque(r.actorId)&&Number.isSafeInteger(r.issueVersion)&&r.issueVersion>=1&&Number.isSafeInteger(r.orderVersion)&&r.orderVersion>=1&&!!H.text(r.reason)&&typeof r.confirmedAt==='string'&&Number.isFinite(Date.parse(r.confirmedAt))&&typeof r.sourceDigest==='string'&&/^[a-f0-9]{64}$/.test(r.sourceDigest)
 },
 async submitResolve(){
  if(!this.canWrite()||this.expected.role!=='manager'||this.expected.source!=='manual'||this.data.busy||this.data.pending||this.data.auxPending)return
  const s=this.s,seq=this._seq,key=this.resolveKey();let p=this.session.getDraft(key)
  if(!p){
   const d=this.data.resolveDraft,i=d&&this.resolveAvailable(d.issueId),reason=H.text(this.data.resolveReason)
   if(!i||i.version!==d.issueVersion||i.orderId!==d.orderId||i.workOrder.version!==d.orderVersion||!reason||reason.length>1000||!this.data.resolveConfirmed){this.fail('须核对实际问题及已关闭工单、填写真实原因并明确确认。');return}
   p={issueId:d.issueId,body:{orderId:d.orderId,expectedIssueVersion:d.issueVersion,expectedOrderVersion:d.orderVersion,reason,confirm:true,clientRequestId:api.requestId()}}
   this.session.saveDraft(key,p)
  }
  this.setData({busy:true,resolvePending:true,error:'',receipt:null})
  try{
   // Fresh point and scan permission before any attempt, including same-key retries.
   const point=await api.request('/api/points/'+encodeURIComponent(this.expected.pointId)+(this.expected.source==='scan'?'?scanCode='+encodeURIComponent(this.expected.scanCode):''),{snapshot:s})
   if(!this.active(s,seq))return
   const checked=H.pointReply(point,this.expected),target=checked.issues.find(i=>i.id===p.issueId)
   if(!target||target.orderId!==p.body.orderId||target.workOrder?.id!==p.body.orderId||target.workOrder.status!=='closed'||(!H.list(target.allowedActions).includes('resolve')&&target.status!=='resolved'))throw Error('当前问题、工单或操作资格无法核对。')
   const checkedSource=await this.checkedResolutionSource(target,s,seq);if(!checkedSource)return
   if(checkedSource.issue.status!=='resolved'&&(checkedSource.issue.version!==p.body.expectedIssueVersion||checkedSource.order.version!==p.body.expectedOrderVersion||!H.list(checkedSource.issue.allowedActions).includes('resolve')))throw Object.assign(Error('实际版本或资格已变化，请刷新。'),{status:409,code:'RESOLUTION_CONFLICT'})
   const path='/api/issues/'+encodeURIComponent(p.issueId)
   const x=await api.request(path+'/resolve',{snapshot:s,method:'POST',data:p.body})
   if(!this.active(s,seq))return
   if(!this.validResolution(x,p.issueId,p.body.orderId)||x.resolution.issueVersion!==p.body.expectedIssueVersion||x.resolution.orderVersion!==p.body.expectedOrderVersion||x.resolution.reason!==p.body.reason||x.resolution.actorId!==s.identity.id)throw Error('结案回执与原编号、人员或双方版本不符。')
   const now=await api.request(path+'/resolution',{snapshot:s})
   if(!this.active(s,seq))return
   if(!this.validResolution(now,p.issueId,p.body.orderId)||!['id','issueVersion','orderVersion','sourceDigest','actorId','reason','confirmedAt'].every(k=>now.resolution[k]===x.resolution[k]))throw Error('尚未核对到真实结案记录。')
   const actual=await api.request(path,{snapshot:s})
   if(!this.active(s,seq))return
   if(actual?.yardId!==this.expected.yardId||!H.objectInPoint(actual.issue,this.expected)||actual.issue.id!==p.issueId||actual.issue.status!=='resolved'||actual.issue.orderId!==p.body.orderId)throw Error('问题当前状态尚未核实。')
   this.session.clearDraft(key)
   await this.load();if(this.active()&&!this.data.blocked&&this.details?.issues.some(i=>i.id===p.issueId&&i.status==='resolved'))this.setData({resolutionDetail:now.resolution,receipt:{kind:'issue-resolution',id:now.resolution.id,issueId:p.issueId}})
  }catch(err){
   if(!this.active(s,seq)||err.stale)return
   if(err.status===409&&err.code==='RESOLUTION_CONFLICT'||err.status===400&&err.code==='INVALID_RESOLUTION'){
    this.session.clearDraft(key);this.setData({resolvePending:false,resolveDraft:null,resolveReason:'',resolveConfirmed:false,busy:false,error:api.issueText(err)+' 请刷新后重新核对，未确认成功。'})
   }else this.setData({busy:false,error:api.issueText(err)+' 未确认成功；原提交编号及理由保留。'})
  }
 },
 async openResolution(e){
  if(!this.active()||this.data.loading||this.data.blocked||this.data.busy||this.data.resolvePending)return
  const i=this.details?.issues.find(x=>x.id===eventId(e,'id')&&x.status==='resolved'&&H.opaque(x.orderId)&&x.workOrder?.id===x.orderId&&H.objectInPoint(x,this.expected))
  if(!i)return
  const s=this.s,seq=this._seq;this.setData({busy:true,error:'',resolutionDetail:null})
  try{const x=await api.request('/api/issues/'+encodeURIComponent(i.id)+'/resolution',{snapshot:s});if(!this.active(s,seq))return;if(!this.validResolution(x,i.id,i.orderId))throw Error('结案记录归属无法核实。');this.setData({busy:false,resolutionDetail:x.resolution})}catch(err){if(this.active(s,seq)&&!err.stale)this.setData({busy:false,error:api.issueText(err)})}
 },
 home(){api.home()},
 openLinkedOrder(e){
  if(!this.active()||this.data.blocked||this.data.loading||this.data.busy||this.data.pending||this.data.auxPending)return
  const row=this.data.issues.find(x=>x.id===eventId(e,'id')&&x.orderLink&&x.orderLink.id===eventId(e,'order'))
  if(!row||!this.details.issues.some(x=>x.id===row.id&&x.orderId===row.orderLink.id&&x.workOrder?.id===row.orderLink.id&&H.objectInPoint(x,this.expected)))return
  api.navigate('/pages/workorder-detail/index?yardId='+encodeURIComponent(this.expected.yardId)+'&id='+encodeURIComponent(row.orderLink.id))
 },
 async openWorkOrder(e){
  if(!this.active()||this.expected.role!=='manager'||this.data.blocked||this.data.loading||this.data.busy||this.data.pending||this.data.auxPending)return
  const issue=this.details&&this.details.issues.find(x=>x.id===eventId(e,'id')&&H.objectInPoint(x,this.expected))
  if(!issue)return
  const s=this.s,seq=this._seq
  this.setData({busy:true,error:''})
  try{
   const r=await api.request('/api/work-orders',{snapshot:s})
   if(!this.active(s,seq))return
   if(!r||r.yardId!==this.expected.yardId||!Array.isArray(r.orders)||r.orders.some(x=>x.yardId!==this.expected.yardId))throw Error('工单所属院落未核实。')
   const old=r.orders.find(x=>x.issueId===issue.id&&x.pointId===this.expected.pointId&&H.opaque(x.id))
   this.setData({busy:false})
   if(old)return api.navigate('/pages/workorder-detail/index?yardId='+encodeURIComponent(this.expected.yardId)+'&id='+encodeURIComponent(old.id))
   if(!H.list(r.allowedActions).includes('create')||!H.list(r.eligibleIssues).some(x=>x.id===issue.id&&x.yardId===this.expected.yardId&&x.pointId===this.expected.pointId)){this.fail('当前问题尚不可转工单，请先核对真实资格与委托范围。');return}
   api.navigate('/pages/workorder-create/index?yardId='+encodeURIComponent(this.expected.yardId)+'&issueId='+encodeURIComponent(issue.id))
  }catch(err){if(this.active(s,seq)&&!err.stale)this.setData({busy:false,error:api.issueText(err)})}
 },
 returnPoint(){if(wx.navigateBack)wx.navigateBack();else api.home()}
})
