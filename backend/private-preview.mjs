import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {AttachmentError} from './attachments.mjs'
const script=fileURLToPath(new URL('./private-preview.py',import.meta.url))
const sha=b=>createHash('sha256').update(b).digest('hex')
const unavailable=()=>{throw new AttachmentError(503,'PREVIEW_UNAVAILABLE','本地预览不可用，请单独核对授权原件。')}
const invalid=()=>{throw new AttachmentError(422,'PREVIEW_INVALID','照片无法在限制内生成预览。')}
export function derivePreview(bytes,mime,{python='python3',timeout=4000}={}){
 const format=mime==='image/png'?'PNG':mime==='image/jpeg'?'JPEG':null
 if(!format||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>8*1024*1024)invalid()
 if(!Number.isInteger(timeout)||timeout<1||timeout>4000)unavailable()
 const child=spawnSync(python,['-I','-B',script,format],{input:bytes,timeout,killSignal:'SIGKILL',maxBuffer:192*1024,shell:false,windowsHide:true})
 if(child.error||child.status===3||child.status===null)unavailable()
 const b=child.stdout
 if(child.status!==0||!b||b.length<4||b.length>192*1024||b.readUInt16BE()!==0xffd8||b.readUInt16BE(b.length-2)!==0xffd9||b.equals(bytes))invalid()
 return b
}
export function sendPreview(res,read){
 const original=read(),a=original.metadata
 if(a.state==='upload-draft'||process.env.YK_ENABLE_PRIVATE_PREVIEW!=='1')
  throw new AttachmentError(404,'PREVIEW_NOT_GENERATED','未生成独立预览，可单独查看授权原件。')
 if(a.mimeType==='image/jpeg'&&process.env.YK_ENABLE_JPEG!=='1')unavailable()
 const b=derivePreview(original.bytes,a.mimeType)
 const check=read().metadata
 if(check.id!==a.id||check.sha256!==a.sha256||check.state!==a.state||check.pointId!==a.pointId)unavailable()
 res.writeHead(200,{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':'image/jpeg',
  'Content-Length':String(b.length),'X-Preview-SHA256':sha(b),'X-Source-SHA256':a.sha256,'X-Preview-Kind':'derived'})
 res.end(b)
 return true
}
