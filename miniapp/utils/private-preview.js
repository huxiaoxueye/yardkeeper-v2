const api=require('./api')
const {sniff,hashBytes}=require('./photo-transfer')
const {PREFIX,privateName,erase}=require('./private-original')
const initial={previewImages:[],previewError:'',previewBusy:false}
const invalid=()=>Error('无法核对当前预览，已停止显示。')
const stage=k=>k==='before'||k==='after'
function release(page){
 page.previewSeq=(page.previewSeq||0)+1
 for(const path of page.previewPaths||[])erase(wx,path)
 page.previewPaths=null
 if(page.data.previewImages?.length||page.data.previewBusy||page.data.previewError)page.setData({...initial})
}
function download(url,s){
 const base=api.baseUrl(wx)
 if(!base)throw invalid()
 return new Promise((resolve,reject)=>wx.request({url:base+url,header:api.buildHeaders(s),method:'GET',responseType:'arraybuffer',timeout:10000,
  fail(){reject(Error('未收到预览，未改动原件。'))},
  success(r){
   try{
    if(r.statusCode!==200||!(r.data instanceof ArrayBuffer))throw Error('预览未生成或不可用，请另行核对授权原件。')
    const h={}
    for(const [key,val] of Object.entries(r.header||{}))h[key.toLowerCase()]=String(val).toLowerCase()
    const data=new Uint8Array(r.data),cache=h['cache-control']||''
    if(!cache.includes('private')||!cache.includes('no-store')||h['x-preview-kind']!=='derived'||h['content-type']!=='image/jpeg'||
      data.length>192*1024||sniff(data)!=='image/jpeg'||hashBytes(data)!==h['x-preview-sha256']||h['x-preview-sha256']===h['x-source-sha256'])throw invalid()
    resolve({data:r.data,source:h['x-source-sha256']})
   }catch(e){reject(e)}
  }}))
}
async function open(page,id,work){
 const s=page.s,seq=page._seq,o=work?page.data.order:null
 const current=()=>work?page.evidenceCurrent(s,seq):page.active(s,seq)
 if(!current()){release(page);return}
 if(page.data.busy||page.data.viewBusy||page.data.previewBusy||page.data.loading||page.data.blocked)return
 const option=work?page.data.evidenceOptions.find(x=>x.id===id&&x.orderId===o.id&&x.pointId===o.pointId&&x.yardId===s.context.yardId):null
 if(!/^[A-Za-z0-9_-]{1,100}$/.test(id)||(work?!option:!page.currentAttachmentIds().includes(id)))return
 const selected=[{id,kind:option?.kind||'observation'}]
 if(stage(selected[0].kind)){
  const other=page.data.previewImages.find(x=>stage(x.kind)&&x.kind!==selected[0].kind)
  if(other)selected.push({id:other.id,kind:other.kind})
  selected.sort((a,b)=>a.kind==='before'?-1:1)
 }
 page.clearOriginal()
 const generation=page.previewSeq,valid=()=>current()&&page.previewSeq===generation
 const paths=[],images=[]
 page.previewPaths=paths
 page.setData({previewBusy:true,previewError:''})
 try{
  const base=work?'/api/work-orders/'+encodeURIComponent(o.id):'/api/attachments/'+id
  for(const x of selected){
   const r=await download(base+(work?'/evidence/'+encodeURIComponent(x.id):'')+'/preview',s)
   if(!valid())throw invalid()
   const path=wx.env.USER_DATA_PATH+'/'+PREFIX+api.requestId()+'.jpg'
   if(!privateName(path,wx))throw invalid()
   paths.push(path)
   await new Promise((resolve,reject)=>wx.getFileSystemManager().writeFile({filePath:path,data:r.data,success:resolve,fail(){reject(invalid())}}))
   if(!valid())throw invalid()
   images.push({...x,path,source:r.source,label:x.kind==='before'?'处理前':x.kind==='after'?'处理后':'私有预览'})
  }
  const fresh=await api.request(base,{snapshot:s})
  if(!valid()||fresh.yardId!==s.context.yardId)throw invalid()
  for(const x of images){
   const a=work?fresh.evidenceOptions?.find(a=>a.id===x.id&&a.orderId===o.id&&a.yardId===o.yardId&&a.kind===x.kind):fresh.attachment
   if(!a||a.id!==x.id||a.sha256!==x.source||a.pointId!==(work?o.pointId:page.expected.pointId)||a.state==='upload-draft'||
    work&&(fresh.order?.id!==o.id||a.state==='rejected'))throw invalid()
   if(a.state==='rejected')x.label='已退回 · 仅供历史核对'
  }
  page.setData({previewImages:images,previewBusy:false})
 }catch(e){
  await Promise.all(paths.map(p=>erase(wx,p)))
  if(page.previewSeq===generation){
   page.previewPaths=null
   page.setData({...initial,previewError:current()?api.issueText(e):''})
  }
 }
}
module.exports={initial,release,open}
