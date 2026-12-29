const api=require('./api')
const {cameraPhoto,readCandidate,MAX_BYTES}=require('./photo-transfer')
const {materializeOriginal,erase}=require('./private-original')
const {safeId}=require('./v052-custody')
function validEvidence(v,yardId){
 if(!v||!Array.isArray(v.evidence)||v.evidence.length>8)return false
 if(!v.evidence.length)return true
 if(!safeId(v.id)||v.yardId!==yardId||!safeId(v.authorId)||!Array.isArray(v.items)||v.contentRevision!==1)return false
 const seen=new Set(),ids=new Set()
 for(const a of v.evidence){
  if(!a||a.yardId!==yardId||a.handoverId!==v.id||a.uploadedBy!==v.authorId||
   !safeId(a.id)||!safeId(a.pointId)||!v.items.some(x=>x.pointId===a.pointId)||
   !Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>MAX_BYTES||!['image/png','image/jpeg'].includes(a.mimeType)||
   !/^[a-f0-9]{64}$/.test(a.sha256)||seen.has(a.pointId)||ids.has(a.id))return false
  seen.add(a.pointId);ids.add(a.id)
 }
 return true
}
function clear(page){
 if(page.originalFile)erase(wx,page.originalFile)
 page.originalFile=null
 if(page.data.original)page.setData({original:null})
}
const live=(p,s,seq)=>p.s===s&&p._seq===seq&&p.current()
const methods={
 async takePhoto(e){
  const pointId=e.currentTarget.dataset.id
  if(!this.editable()||!this.data.canEdit||!this.data.photoReady||!this.data.items.some(x=>x.pointId===pointId))return
  const s=this.s,seq=this._seq
  clear(this)
  this.setData({busy:true,error:'',receipt:''})
  try{
   const file=await cameraPhoto(wx)
   if(!live(this,s,seq))return
   const photo=await readCandidate(wx,file.path)
   if(!live(this,s,seq))return
   const rest=(this.photos||[]).filter(x=>x.pointId!==pointId)
   if(rest.length>=8||rest.reduce((n,a)=>n+a.bytes,photo.bytes)>MAX_BYTES)throw Error('每版最多8张，合计8 MiB。')
   if(rest.some(x=>x.sha256===photo.sha256))throw Error('该照片已用于其他点位，请重新核对。')
   this.photos=[...rest,{...photo,pointId,captureSource:'camera'}]
   this.setData({items:this.data.items.map(x=>x.pointId===pointId?{...x,localPath:file.path}:x)})
  }catch(err){if(live(this,s,seq))this.fail(api.issueText(err))}
  finally{if(live(this,s,seq))this.setData({busy:false})}
 },
 removePhoto(e){
  if(!this.editable()||!this.data.canEdit)return
  const id=e.currentTarget.dataset.id
  this.photos=(this.photos||[]).filter(x=>x.pointId!==id)
  this.setData({items:this.data.items.map(x=>x.pointId===id?{...x,localPath:''}:x)})
 },
 closePhoto(){clear(this)},
 async openPhoto(e){
  if(!this.editable()||!this.data.photoReady)return
  const {version,id}=e.currentTarget.dataset,v=this.data.versions.find(x=>x.id===version),a=v?.evidence.find(x=>x.id===id)
  if(!a)return
  clear(this)
  const s=this.s,seq=this._seq,valid=()=>live(this,s,seq)
  this.setData({busy:true,error:''})
  try{
   const path=await materializeOriginal(wx,api.baseUrl(wx),api.buildHeaders(s),a,api.requestId,valid,undefined,version)
   if(!valid()){await erase(wx,path);return}
   this.originalFile=path
   const h=await api.request('/api/handover',{snapshot:s})
   if(!valid())return
   const current=h.versions?.find(x=>x.id===version)
   if(h.yardId!==s.context.yardId||!validEvidence(current,h.yardId)||!current.evidence.some(x=>x.id===id&&x.pointId===a.pointId&&x.sha256===a.sha256))throw Error('照片权限或关联已变化。')
   this.setData({original:{id,path,version}})
  }catch(err){if(this.s===s&&seq===this._seq){clear(this);this.fail(api.issueText(err))}}
  finally{if(valid())this.setData({busy:false})}
 }
}
module.exports={methods,clear,validEvidence}
