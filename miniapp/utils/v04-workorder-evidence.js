const preview=require('./private-preview')
const api=require('./api')
const {rows,txt,id,validOrder,chinaText}=require('./v04-workorder')
const {cameraPhoto,readCandidate}=require('./photo-transfer')
const {materializeOriginal,erase,purge}=require('./private-original')
const labels={before:'处理前',progress:'处理中',after:'处理后',completion:'完工证据',expense:'实际费用凭据',reconciliation:'核账依据','dispute-resolution':'费用异议解决依据',source:'原问题证据'}
const kinds=Object.keys(labels).filter(k=>k!=='source')
const stateText={captured:'本地相机文件待上传',creating:'草稿回执待核对',uploading:'上传回执待核对',uploaded:'原件已收到，尚未关联工单',finalizing:'关联回执待核对',abandoning:'放弃草稿回执待核对',conflict:'证据版本或权限发生冲突，停止关联','conflict-abandon':'旧草稿已重新确认，须明确放弃，不可关联'}
const initialEvidence={evidenceKinds:[],evidenceDraftView:null,evidencePending:false,evidenceKind:'',evidenceTitle:'',evidenceError:'',...preview.initial,privateOriginal:null,viewBusy:false,historicalEvidenceIds:[]}
function key(orderId){return '__v04:evidence:'+orderId}
function matches(r,o,s){return !!(r&&o&&s&&s.context&&r.orderId===o.id&&r.pointId===o.pointId&&r.yardId===s.context.yardId&&r.actorId===s.identity.id&&s.context.role==='manager')}
function recordFor(page){const r=page.session.getDraft(key(page.orderId));return matches(r,page.data.order,page.s)?r:null}
function row(r){return r?{kindText:labels[r.kind],title:r.title,status:r.stage,statusText:stateText[r.stage]||'待核对',attachmentId:r.attachmentId||'',draftId:r.draft?.id||'',hasHash:!!r.sha256,canAbandon:!!r.draft&&!['finalizing','abandoning','conflict'].includes(r.stage),canRetry:['captured','creating','uploading','finalizing','abandoning'].includes(r.stage),canFinalize:r.stage==='uploaded',canReview:r.stage==='conflict'}:null}
function evidenceData(page,o,s,response){
 const r=page.session.getDraft(key(page.orderId)),record=matches(r,o,s)?r:null
 return {evidenceKinds:s.context.role==='manager'?rows(response.evidenceKinds).filter(k=>kinds.includes(k)).map(k=>({id:k,label:labels[k]})):[],evidencePending:!!record,evidenceDraftView:row(record),evidenceError:record?'上一张照片的草稿或回执尚待核对；不要另建照片或切换工单版本。':''}
}
function metaOK(a,o,idValue){
 return !!(a&&a.id===idValue&&a.yardId===o.yardId&&a.pointId===o.pointId&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=8*1024*1024&&/^[a-f0-9]{64}$/.test(a.sha256)&&['image/png','image/jpeg'].includes(a.mimeType)&&a.previewStatus==='not-generated')
}
function draftOK(res,o,r){
 const d=res&&res.draft
 return !!(res&&res.yardId===o.yardId&&d&&id(d.id)&&d.orderId===o.id&&d.pointId===o.pointId&&d.kind===r.kind&&d.title===r.title&&d.orderVersion===r.expectedVersion&&d.state==='open'&&d.canWrite===true)
}
function uploadOK(r,o,p,doc){
 const a=doc&&doc.receipt||doc
 return !!(a&&metaOK(a,o,a.id)&&id(a.id)&&a.draftId===p.draft.id&&a.sha256===p.sha256&&a.bytes===p.bytes&&a.mimeType===p.mimeType&&a.uploadedBy===p.actorId&&a.uploaderRole==='manager'&&a.captureSource==='camera'&&a.state==='upload-draft'&&(!r||r.yardId===o.yardId))
}
function metaSame(x,y){return x&&y&&x.id===y.id&&x.yardId===y.yardId&&x.pointId===y.pointId&&x.sha256===y.sha256&&x.bytes===y.bytes&&x.mimeType===y.mimeType&&x.state===y.state}
function methods({allowUpload=true}={}){
 return {
  evidenceCurrent(s=this.s,seq=this._seq){return this.ready()&&this.session.isCurrent(s)&&seq===this._seq&&this.s.context.yardId===s.context.yardId&&this.data.order?.id===this.orderId},
  evidenceEditable(){return allowUpload&&this.evidenceCurrent()&&this.s.context.role==='manager'&&!this.data.busy&&!this.data.pending&&!this.data.conflict&&!this.data.viewBusy},
  evidenceSave(r,s=this.s){if(this.session.isCurrent(s)&&matches(r,this.data.order,s)){this.session.saveDraft(key(this.orderId),JSON.parse(JSON.stringify(r)));this.setData({evidenceDraftView:row(r),evidencePending:true})}},
  evidenceKind(e){if(this.evidenceEditable()&&!this.data.evidencePending){const v=this.data.evidenceKinds.find(x=>x.id===e.currentTarget.dataset.id);if(v)this.setData({evidenceKind:v.id,evidenceError:''})}},
  evidenceTitle(e){if(this.evidenceEditable()&&!this.data.evidencePending)this.setData({evidenceTitle:e.detail.value})},
  async captureEvidence(){
   if(!this.evidenceEditable()||this.data.evidencePending)return
   const s=this.s,seq=this._seq,o=this.data.order,kind=this.data.evidenceKind,title=txt(this.data.evidenceTitle)
   if(!title||title.length>120||!this.data.evidenceKinds.some(x=>x.id===kind)){this.setData({evidenceError:'请选择服务端允许的证据用途并说明实际内容。'});return}
   this.setData({busy:true,evidenceError:''})
   try{
    const file=await cameraPhoto(wx)
    if(!this.evidenceCurrent(s,seq))return
    const r={orderId:o.id,pointId:o.pointId,yardId:o.yardId,actorId:s.identity.id,expectedVersion:o.version,kind,title,path:file.path,stage:'captured',draftKey:api.requestId(),uploadKey:api.requestId(),finalizeKey:api.requestId(),abandonKey:api.requestId()}
    this.evidenceSave(r,s);this.setData({busy:false})
    return this.retryEvidence()
   }catch(e){if(this.evidenceCurrent(s,seq))this.setData({busy:false,evidenceError:api.issueText(e)})}
  },
  async recoverUpload(r,o,s,seq){
   if(!r.sha256||!r.draft)return null
   const result=await api.request('/api/work-orders/'+encodeURIComponent(o.id)+'/evidence-drafts/'+encodeURIComponent(r.draft.id),{snapshot:s})
   if(!this.evidenceCurrent(s,seq))throw Object.assign(Error('身份或工单变化'),{stale:true})
   if(!draftOK(result,o,r))throw Object.assign(Error('证据草稿已失效或不再可写，禁止复用旧版本上传；请核对当前工单。'),{status:409})
   const found=rows(result.attachments).filter(a=>uploadOK(null,o,r,a))
   if(found.length===1)return found[0]
   if(found.length>1)throw Error('存在多个匹配原件，停止自动关联，请核对服务器记录。')
   return null
  },
  async retryEvidence(){
   if(!this.evidenceEditable())return
   const s=this.s,seq=this._seq,o=this.data.order
   let r=recordFor(this)
   if(!r||r.stage==='uploaded'||r.stage==='conflict'||r.stage==='conflict-abandon')return
   this.setData({busy:true,evidenceError:''})
   const base='/api/work-orders/'+encodeURIComponent(o.id)+'/'
   try{
    if(r.stage==='finalizing')return await this.finalizeEvidenceInternal(r,o,s,seq)
    if(r.stage==='abandoning')return await this.abandonEvidenceInternal(r,o,s,seq)
    if(!r.draft){
     r={...r,stage:'creating'};this.evidenceSave(r,s)
     const d=await api.request(base+'evidence/drafts',{method:'POST',snapshot:s,data:{kind:r.kind,title:r.title,clientRequestId:r.draftKey,expectedVersion:r.expectedVersion}})
     if(!this.evidenceCurrent(s,seq))return
     if(!draftOK(d,o,r)){if(d?.historicalReceipt===true&&d?.draft?.canWrite===false){r={...r,draft:d.draft?.id&&d.draft.orderId===o.id&&d.draft.pointId===o.pointId?d.draft:r.draft,stage:'conflict'};this.evidenceSave(r,s)}throw Error('草稿回执无效或当前版本不可写。')}
     r={...r,draft:d.draft,stage:'uploading'};this.evidenceSave(r,s)
    }
    const recovered=await this.recoverUpload(r,o,s,seq)
    if(!this.evidenceCurrent(s,seq))return
    let a=recovered
    if(!a){
     const file=await readCandidate(wx,r.path)
     if(!this.evidenceCurrent(s,seq))return
     if(r.sha256&&(r.sha256!==file.sha256||r.bytes!==file.bytes||r.mimeType!==file.mimeType))throw Error('临时照片字节已经变化，禁止按原编号发送不同照片。请核对/放弃原草稿后重新拍摄。')
     r={...r,sha256:file.sha256,bytes:file.bytes,mimeType:file.mimeType,stage:'uploading'};this.evidenceSave(r,s)
     const resp=await api.request(base+'evidence-upload/'+encodeURIComponent(r.draft.id),{method:'POST',snapshot:s,data:{clientRequestId:r.uploadKey,mimeType:file.mimeType,sha256:file.sha256,base64:file.base64,capturedAt:null,captureSource:'camera'}})
     if(!this.evidenceCurrent(s,seq))return
     if(!uploadOK(resp,o,r,resp))throw Error('原件回执的归属或 SHA/字节/类型不符；禁止关联，请按原编号核对。')
     a=resp.receipt
    }
    r={...r,stage:'uploaded',attachmentId:a.id,path:'',receivedAt:a.receivedAt};this.evidenceSave(r,s);this.setData({busy:false,evidenceError:'已获得真实原件回执。尚未关联，请再次确认工单及证据用途。'})
   }catch(e){
    if(!this.evidenceCurrent(s,seq)||e.stale)return
    // Keep immutable payloads; do not silently generate a new version on conflict.
    if(e.status===409){r={...r,conflictAt:r.stage,stage:'conflict'};this.evidenceSave(r,s)}
    if([401,403,404].includes(e.status)){this.setData({busy:false,blocked:true,evidenceError:api.issueText(e)+' 当前授权或工单不可用，禁止上传/关联。'});return}
    this.setData({busy:false,evidenceError:api.issueText(e)+' 原请求编号保留。真实照片尚未确认关联。'})
   }
  },
  async finalizeEvidence(){
   if(!this.evidenceEditable())return
   const r=recordFor(this);if(!r||r.stage!=='uploaded')return
   const s=this.s,seq=this._seq,o=this.data.order
   r.stage='finalizing';this.evidenceSave(r,s);this.setData({busy:true,evidenceError:''})
   try{return await this.finalizeEvidenceInternal(r,o,s,seq)}
   catch(e){if(this.evidenceCurrent(s,seq)&&!e.stale){if(e.status===409)this.evidenceSave({...r,stage:'conflict',conflictAt:'finalizing'},s);this.setData({busy:false,evidenceError:api.issueText(e)+' 保留原关联请求编号，请按原编号核对。',blocked:[401,403,404].includes(e.status)})}}
  },
  async finalizeEvidenceInternal(r,o,s,seq){
   if(!r.draft||!id(r.attachmentId))throw Error('缺少服务端证据回执')
   const result=await api.request('/api/work-orders/'+encodeURIComponent(o.id)+'/evidence-finalize/'+encodeURIComponent(r.draft.id),{method:'POST',snapshot:s,data:{clientRequestId:r.finalizeKey,attachmentId:r.attachmentId,expectedVersion:r.expectedVersion}})
   if(!this.evidenceCurrent(s,seq))return
   const a=result&&result.receipt
   if(!result||result.yardId!==o.yardId||!a||!validOrder(a.order,o.id,o.yardId)||a.order.pointId!==o.pointId||a.order.version!==r.expectedVersion+1||a.attachmentId!==r.attachmentId||a.kind!==r.kind||!a.submittedAt)throw Error('关联回执与本工单、用途或版本不符。')
   this.session.clearDraft(key(this.orderId))
   await this.refresh({receipt:'已收到工单证据关联回执；真实拍摄地点、时间与内容仍需人工核实。'})
  },
  async abandonEvidence(){
   if(!this.evidenceEditable())return
   const r=recordFor(this)
   if(!r||!r.draft||['finalizing','abandoning','conflict'].includes(r.stage))return
   const s=this.s,seq=this._seq,o=this.data.order;r.stage='abandoning';this.evidenceSave(r,s);this.setData({busy:true,evidenceError:''})
   try{return await this.abandonEvidenceInternal(r,o,s,seq)}
   catch(e){if(this.evidenceCurrent(s,seq)&&!e.stale){if(e.status===409)this.evidenceSave({...r,stage:'conflict',conflictAt:'abandoning'},s);this.setData({busy:false,evidenceError:api.issueText(e)+' 放弃请求编号仍保留，服务器原件不会物理删除。',blocked:[401,403,404].includes(e.status)})}}
  },
  async abandonEvidenceInternal(r,o,s,seq){
   const res=await api.request('/api/work-orders/'+encodeURIComponent(o.id)+'/evidence-abandon/'+encodeURIComponent(r.draft.id),{method:'POST',snapshot:s,data:{clientRequestId:r.abandonKey,expectedVersion:r.abandonExpectedVersion??r.expectedVersion}})
   if(!this.evidenceCurrent(s,seq))return
   if(!res||res.yardId!==o.yardId||!res.receipt||res.receipt.draftId!==r.draft.id||res.receipt.state!=='abandoned'||res.receipt.originalsRetained!==true)throw Error('草稿放弃回执未核实。')
   this.session.clearDraft(key(this.orderId));await this.refresh({receipt:'已明确放弃本张未关联证据草稿。服务器已暂存原件保留，不再允许关联或写入。'})
  },
  async reviewEvidenceConflict(){
   if(!this.evidenceEditable())return
   const r=recordFor(this);if(!r||r.stage!=='conflict')return
   const s=this.s,seq=this._seq,o=this.data.order
   this.setData({busy:true,evidenceError:''})
   try{
    const fresh=await api.request('/api/work-orders/'+encodeURIComponent(o.id),{snapshot:s})
    if(!this.evidenceCurrent(s,seq))return
    if(fresh.yardId!==o.yardId||!validOrder(fresh.order,o.id,o.yardId)||fresh.order.pointId!==o.pointId)throw Error('当前工单未重新核实')
    if(r.draft){
     const d=await api.request('/api/work-orders/'+encodeURIComponent(o.id)+'/evidence-drafts/'+encodeURIComponent(r.draft.id),{snapshot:s})
     if(!this.evidenceCurrent(s,seq))return
     if(d.yardId!==o.yardId||d.draft?.id!==r.draft.id||d.draft?.orderId!==o.id||d.draft?.pointId!==o.pointId||d.draft?.kind!==r.kind)throw Error('草稿归属未重新核实')
     if(d.draft.state==='submitted'){
      if(!r.attachmentId||!rows(fresh.evidenceOptions).some(x=>x.id===r.attachmentId&&x.orderId===o.id&&x.kind===r.kind&&x.sha256===r.sha256))throw Error('草稿状态已提交，但不能核对对应原件，不清除本编号')
      this.session.clearDraft(key(this.orderId));return this.refresh({receipt:'当前工单已有对应原件关联，已核对服务器记录；不重复关联。'})
     }
     if(d.draft.state==='open'){
      // Only this explicit abandon action may use the freshly confirmed current order version.
      // Never change expectedVersion, uploadKey or finalizeKey for the historical evidence.
      const saved={...r,stage:'conflict-abandon',abandonExpectedVersion:fresh.order.version,
       abandonKey:r.conflictAt==='abandoning'?api.requestId():r.abandonKey}
      this.evidenceSave(saved,s)
      this.setData({busy:false,evidenceError:'已核实旧草稿仍开放。请明确放弃旧草稿；服务器已暂存原件继续保留，不自动重新上传或关联。'});return
     }
     if(d.draft.state!=='abandoned'||d.draft.canWrite!==false)throw Error('草稿状态无法核实，暂不清理')
    }
    // Explicit conflict was rejected, and any known draft is no longer writable.
    this.session.clearDraft(key(this.orderId))
    return this.refresh({receipt:'版本冲突已重新核对，清除本地待写状态。服务器暂存原件未物理删除；新证据必须重新明确拍摄与关联。'})
   }catch(err){if(this.evidenceCurrent(s,seq)&&!err.stale)this.setData({busy:false,evidenceError:api.issueText(err)})}
  },
  openPreview(e){return preview.open(this,e.currentTarget.dataset.id,true)},
  closePreview(){preview.release(this)},
  clearOriginal(){
   preview.release(this)
   const path=this._privateFile;this._privateFile=null;this._originalSeq=(this._originalSeq||0)+1
   if(path&&typeof wx!=='undefined')erase(wx,path)
   if(this.data&&(this.data.privateOriginal||this.data.viewBusy))this.setData({privateOriginal:null,viewBusy:false,historicalEvidenceIds:[]})
  },
  async openOriginal(e){
   if(!this.evidenceCurrent()||this.data.busy||this.data.viewBusy)return
   const aid=e.currentTarget.dataset.id,o=this.data.order
   const historical=rows(this.data.historicalEvidenceIds).includes(aid)
   if(!historical&&!rows(this.data.evidenceOptions).some(x=>x.id===aid&&x.yardId===o.yardId&&x.orderId===o.id&&x.pointId===o.pointId))return
   this.clearOriginal()
   const s=this.s,seq=this._seq,viewSeq=this._originalSeq,valid=()=>this.evidenceCurrent(s,seq)&&this._originalSeq===viewSeq
   const base='/api/work-orders/'+encodeURIComponent(o.id)+'/evidence/'+encodeURIComponent(aid)+'/meta'
   this.setData({viewBusy:true,evidenceError:''})
   try{
    await purge(wx);if(!valid())return
    const r=await api.request(base,{snapshot:s}),a=r&&r.attachment
    if(!valid())return
    if(!r||r.yardId!==o.yardId||r.orderId!==o.id||!metaOK(a,o,aid)||a.state==='upload-draft'||(!historical&&a.state==='rejected'))throw Error('工单原件元数据、状态或归属未核实。')
    const path=await materializeOriginal(wx,api.baseUrl(wx),api.buildHeaders(s),a,api.requestId,valid,o.id)
    if(!valid()){await erase(wx,path);return}
    this._privateFile=path
    const last=await api.request(base,{snapshot:s})
    if(!valid()){this.clearOriginal();return}
    if(!last||last.yardId!==o.yardId||last.orderId!==o.id||!metaOK(last.attachment,o,aid)||!metaSame(a,last.attachment))throw Error('原件权限或内容在读取期间改变，未展示。')
    this.setData({viewBusy:false,privateOriginal:{id:aid,path,bytes:a.bytes,sha256:a.sha256,mimeType:a.mimeType,receivedAt:chinaText(a.receivedAt),capturedAt:a.capturedAt?chinaText(a.capturedAt):'未知',captureSource:a.captureSource,previewText:(historical?'历史原件，不用于当前授权或执行证明。':'')+'未生成独立预览时仍可核对原件。当前是服务端接收到的原件，不证明实际拍摄位置。'}})
   }catch(err){
    if(!valid()||err.stale)return
    this.clearOriginal();this.setData({viewBusy:false,evidenceError:api.issueText(err)+' 无可核实原件时不显示外部链接或假预览。'})
   }
  }
 }
}
module.exports={initialEvidence,evidenceData,labels,metaOK,draftOK,uploadOK,methods}
