// The returned bytes are the system-received file candidate, not proof of
// physical presence or the handset's uncompressed original.
const MAX_BYTES=8*1024*1024
const K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]
const rotr=(x,n)=>(x>>>n)|(x<<(32-n))
function hashBytes(bytes){
 const src=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes)
 if(src.length>MAX_BYTES)throw Error('照片超过8 MiB，未上传。请重新拍摄或核对文件。')
 const H=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19])
 const total=Math.ceil((src.length+9)/64)*64
 const W=new Uint32Array(64)
 function get(i){
   if(i<src.length)return src[i]
   if(i===src.length)return 128
   if(i>=total-8){const bits=src.length*8,j=total-1-i;return j<4?(bits>>>(j*8))&255:0}
   return 0
 }
 for(let offset=0;offset<total;offset+=64){
  for(let i=0;i<16;i++){const at=offset+i*4;W[i]=((get(at)<<24)|(get(at+1)<<16)|(get(at+2)<<8)|get(at+3))>>>0}
  for(let i=16;i<64;i++){const x=W[i-15],y=W[i-2];W[i]=(W[i-16]+(rotr(x,7)^rotr(x,18)^(x>>>3))+W[i-7]+(rotr(y,17)^rotr(y,19)^(y>>>10)))>>>0}
  let [a,b,c,d,e,f,g,h]=H
  for(let i=0;i<64;i++){const ch=(e&f)^(~e&g),maj=(a&b)^(a&c)^(b&c),t1=(h+(rotr(e,6)^rotr(e,11)^rotr(e,25))+ch+K[i]+W[i])>>>0,t2=((rotr(a,2)^rotr(a,13)^rotr(a,22))+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0}
  H[0]=(H[0]+a)>>>0;H[1]=(H[1]+b)>>>0;H[2]=(H[2]+c)>>>0;H[3]=(H[3]+d)>>>0;H[4]=(H[4]+e)>>>0;H[5]=(H[5]+f)>>>0;H[6]=(H[6]+g)>>>0;H[7]=(H[7]+h)>>>0
 }
 return Array.from(H).map(x=>x.toString(16).padStart(8,'0')).join('')
}
function sniff(bytes){
 if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return 'image/png'
 if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg'
 throw Error('照片格式未受支持，尚未上传。当前仅尝试 PNG/JPEG，最终由服务端验证。')
}
function readCandidate(wxObj,path){
 if(!path||typeof path!=='string')return Promise.reject(Error('照片临时文件不存在，请重新拍摄。'))
 return new Promise((resolve,reject)=>{
  let fs
  try{fs=wxObj.getFileSystemManager()}catch(_){reject(Error('当前环境未支持本地相机文件读取。'));return}
  fs.stat({path,success(res){
   if(!res.stats||!Number.isSafeInteger(res.stats.size)||res.stats.size<1||res.stats.size>MAX_BYTES){reject(Error('照片大小超出限制或无法读取（最大8 MiB）。'));return}
   fs.readFile({filePath:path,success(out){
    try{
     if(!(out.data instanceof ArrayBuffer)||out.data.byteLength!==res.stats.size)throw Error('照片内容发生变化，未上传。请重新拍摄。')
     const bytes=new Uint8Array(out.data)
     resolve({bytes:bytes.length,mimeType:sniff(bytes),sha256:hashBytes(bytes),base64:wxObj.arrayBufferToBase64(out.data)})
    }catch(e){reject(e)}
   },fail(){reject(Error('照片临时文件无法读取；请重新拍摄。'))}})
  },fail(){reject(Error('照片临时文件不存在；请重新拍摄。'))}})
 })
}
function cameraPhoto(wxObj){
 return new Promise((resolve,reject)=>{
  if(typeof wxObj.chooseMedia!=='function'){reject(Error('当前微信环境不支持此相机入口，请核对版本。'));return}
  wxObj.chooseMedia({count:1,mediaType:['image'],sourceType:['camera'],camera:'back',sizeType:['compressed'],success(res){
   const item=res.tempFiles&&res.tempFiles[0]
   if(!item||typeof item.tempFilePath!=='string'||!item.tempFilePath){reject(Error('未收到相机照片，原草稿保留。'));return}
   if(item.size>MAX_BYTES){reject(Error('照片超过8 MiB，原草稿保留。'));return}
   resolve({path:item.tempFilePath,declaredSource:'camera'})
  },fail(){reject(Error('相机未完成，可能取消拍摄或权限不足。草稿保留；请检查微信相机权限后再试。'))}})
 })
}
module.exports={MAX_BYTES,hashBytes,sniff,readCandidate,cameraPhoto}
