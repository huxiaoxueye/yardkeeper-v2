const {MAX_BYTES,hashBytes,sniff}=require('./photo-transfer')
const PREFIX='yk-v03b-view-'
function privateName(path,wxObj){
 const root=wxObj&&wxObj.env&&wxObj.env.USER_DATA_PATH
 return typeof root==='string'&&typeof path==='string'&&path.startsWith(root+'/'+PREFIX)&&/^[A-Za-z0-9_-]+\.(png|jpg)$/.test(path.slice((root+'/'+PREFIX).length))
}
function erase(wxObj,path){
 if(!privateName(path,wxObj))return Promise.resolve(false)
 try{return new Promise(resolve=>wxObj.getFileSystemManager().unlink({filePath:path,success(){resolve(true)},fail(){resolve(false)}}))}
 catch(_){return Promise.resolve(false)}
}
function purge(wxObj){
 const root=wxObj&&wxObj.env&&wxObj.env.USER_DATA_PATH
 if(typeof root!=='string')return Promise.resolve()
 try{return new Promise(resolve=>wxObj.getFileSystemManager().readdir({dirPath:root,success(r){Promise.all((r.files||[]).filter(n=>typeof n==='string'&&n.startsWith(PREFIX)).map(n=>erase(wxObj,root+'/'+n))).then(resolve)},fail(){resolve()}}))}
 catch(_){return Promise.resolve()}
}
function getBuffer(wxObj,base,headers,id,workOrderId,handoverId){
 if(!base||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id))return Promise.reject(Error('原件地址未配置。'))
 const isWork=workOrderId!==undefined
 if(isWork&&(typeof workOrderId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(workOrderId)))return Promise.reject(Error('工单原件地址无效。'))
 if(handoverId!==undefined&&(isWork||typeof handoverId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(handoverId)))return Promise.reject(Error('交接原件地址无效。'))
 const route=handoverId?'/api/handover/'+handoverId+'/evidence/'+id+'/original':isWork?'/api/work-orders/'+encodeURIComponent(workOrderId)+'/evidence/'+encodeURIComponent(id)+'/original':'/api/attachments/'+encodeURIComponent(id)+'/original'
 return new Promise((resolve,reject)=>{
  wxObj.request({url:base+route,method:'GET',header:headers,responseType:'arraybuffer',timeout:15000,
   success(r){
    if(r.statusCode!==200||!(r.data instanceof ArrayBuffer)){reject(Error('未能读取当前授权照片原件。'));return}
    const h={};for(const [k,v] of Object.entries(r.header||{}))h[k.toLowerCase()]=String(v).toLowerCase()
    if(!String(h['cache-control']||'').includes('private')||!String(h['cache-control']||'').includes('no-store')){reject(Error('原件响应未确认私人无缓存策略，停止查看。'));return}
    resolve({data:r.data,contentType:h['content-type']||''})
   },fail(){reject(Error('原件读取失败，请重试。'))}
  })
 })
}
async function materializeOriginal(wxObj,base,headers,metadata,requestId,stillAuthorized,workOrderId,handoverId){
 const a=metadata
 if(!a||!Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>MAX_BYTES||!['image/png','image/jpeg'].includes(a.mimeType)||!/^[a-f0-9]{64}$/.test(a.sha256))throw Error('原件元数据无效。')
 const r=await getBuffer(wxObj,base,headers,a.id,workOrderId,handoverId)
 if(!stillAuthorized())throw Object.assign(Error('权限或院落变化，停止查看原件'),{stale:true})
 const bytes=new Uint8Array(r.data)
 if(bytes.length!==a.bytes||sniff(bytes)!==a.mimeType||r.contentType.split(';')[0]!==a.mimeType||hashBytes(bytes)!==a.sha256)throw Error('原件字节、类型或 SHA256 与服务端元数据不一致。')
 const root=wxObj.env&&wxObj.env.USER_DATA_PATH,random=String(requestId()).replace(/[^A-Za-z0-9_-]/g,'')
 if(!root||!random)throw Error('当前微信环境不能安全建立临时私有查看文件。')
 const path=root+'/'+PREFIX+random+(a.mimeType==='image/png'?'.png':'.jpg')
 if(!privateName(path,wxObj))throw Error('无效的临时查看文件名。')
 try{
  await new Promise((resolve,reject)=>wxObj.getFileSystemManager().writeFile({filePath:path,data:r.data,success:resolve,fail(){reject(Error('无法生成私有临时查看文件。'))}}))
  if(!stillAuthorized())throw Object.assign(Error('当前权限已变化，临时原件不展示。'),{stale:true})
  return path
 }catch(e){await erase(wxObj,path);throw e}
}
module.exports={PREFIX,privateName,erase,purge,getBuffer,materializeOriginal}
