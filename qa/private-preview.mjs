import {execFileSync,spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {derivePreview} from '../backend/private-preview.mjs'
export const supported=spawnSync('python3',['-I','-B','-c','import PIL,resource']).status===0
if(!supported)console.log('SKIP optional local preview integration: Python/Pillow/resource unavailable')
export async function enabled(fn){
 const old=process.env.YK_ENABLE_PRIVATE_PREVIEW
 process.env.YK_ENABLE_PRIVATE_PREVIEW='1'
 try{return await fn()}finally{if(old===undefined)delete process.env.YK_ENABLE_PRIVATE_PREVIEW;else process.env.YK_ENABLE_PRIVATE_PREVIEW=old}
}
export function generated(fmt,w=1000,h=500){
 return execFileSync('python3',['-I','-B','-c',`
import sys
from PIL import Image
im=Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),(135,80,50))
exif=Image.Exif()
exif[270]="SYNTHETIC-PRIVATE"
im.save(sys.stdout.buffer,sys.argv[1],exif=exif,icc_profile=b"SYNTHETIC-PRIVATE")
`,fmt,String(w),String(h)])
}
export function checkImage(b){
 assert.ok(b.length<=192*1024&&!b.includes('SYNTHETIC-PRIVATE'))
 execFileSync('python3',['-I','-B','-c',`
import sys,io
from PIL import Image
im=Image.open(io.BytesIO(sys.stdin.buffer.read()))
im.load()
assert im.format=="JPEG" and im.size==(480,240)
assert not im.getexif() and not any(k in im.info for k in ("exif","icc_profile","comment","xmp"))
`],{input:b})
}
export function limits(){
 const png=generated('PNG')
 checkImage(derivePreview(png,'image/png'))
 const fail=(bytes,mime='image/png',opts)=>assert.throws(()=>derivePreview(bytes,mime,opts),/预览/)
 fail(png,'image/gif');fail(png,'image/jpeg');fail(png.subarray(0,35));fail(Buffer.alloc(8*1024*1024+1))
 fail(generated('PNG',8193,1));fail(generated('PNG',4001,3000))
 fail(png,'image/png',{python:'missing-yk-synthetic-adapter'});fail(png,'image/png',{timeout:1})
}
