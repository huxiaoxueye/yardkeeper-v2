// Optional integration adapter for an administrator-provisioned local Pillow runtime.
// No automatic installation, no network, no shell interpolation, no temporary user photos.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {AttachmentError} from './attachments.mjs'
const script=fileURLToPath(new URL('./pillow-jpeg-validator.py',import.meta.url))
export function createPillowJpegValidator({python='python3',timeoutMs=8000}={}){
  if(typeof python!=='string'||!python||!Number.isSafeInteger(timeoutMs)||timeoutMs<1000||timeoutMs>15000)throw Error('Invalid JPEG validator configuration')
  return (bytes,maxPixels=12_000_000,maxDimension=8192)=>{
    if(!Buffer.isBuffer(bytes)||bytes.length<4||bytes.length>32*1024*1024)throw new AttachmentError(415,'INVALID_IMAGE','图像内容无效或不支持')
    const result=spawnSync(python,['-I',script,String(maxPixels),String(maxDimension)],{input:bytes,encoding:'utf8',timeout:timeoutMs,maxBuffer:4096,shell:false,windowsHide:true})
    if(result.error||result.status===3||result.status===null)throw new AttachmentError(503,'IMAGE_VALIDATOR_UNAVAILABLE','JPEG 验证器不可用，请保留草稿稍后重试')
    if(result.status!==0)throw new AttachmentError(415,'INVALID_IMAGE','图像内容无效或不支持')
    try {const d=JSON.parse(result.stdout);if(!Number.isInteger(d.width)||!Number.isInteger(d.height)||d.width<1||d.height<1||d.width>maxDimension||d.height>maxDimension||d.width*d.height>maxPixels)throw Error();return d}
    catch {throw new AttachmentError(503,'IMAGE_VALIDATOR_UNAVAILABLE','JPEG 验证器不可用，请保留草稿稍后重试')}
  }
}
