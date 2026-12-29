const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const {hashBytes,sniff,readCandidate,cameraPhoto,MAX_BYTES}=require('../utils/photo-transfer')
test('SHA256 与 Node crypto 的空、短文本、填充边界及大数组一致',()=>{
 for(const n of [0,3,55,56,63,64,65,1024,1000000]){
  const bytes=new Uint8Array(n);for(let i=0;i<n;i++)bytes[i]=(i*31+42)%256
  assert.equal(hashBytes(bytes),crypto.createHash('sha256').update(bytes).digest('hex'))
 }
 assert.throws(()=>hashBytes(new Uint8Array(MAX_BYTES+1)))
})
test('本地媒体仅判定候选 PNG/JPEG，不承诺服务端解析或原件真实性',()=>{
 assert.equal(sniff(Uint8Array.of(137,80,78,71,13,10,26,10)),'image/png')
 assert.equal(sniff(Uint8Array.of(255,216,255)),'image/jpeg')
 assert.throws(()=>sniff(Uint8Array.of(1,2,3)))
})
test('相机只有 camera 来源、单张，失败保留清楚提示',async()=>{
 let options,fail
 const wx={chooseMedia(o){options=o;o.success({tempFiles:[{tempFilePath:'/private-demo/tmp1',size:99}]})}}
 const f=await cameraPhoto(wx);assert.equal(f.path,'/private-demo/tmp1');assert.deepEqual(options.sourceType,['camera']);assert.equal(options.count,1)
 await assert.rejects(()=>cameraPhoto({chooseMedia(o){o.fail()}}),/草稿保留/)
})
test('读取前核对大小，按实际字节 hash/base64，不把临时路径发给服务器',async()=>{
 const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,1,2)
 let reads=0
 let size=bytes.byteLength
 const wx={
  arrayBufferToBase64:b=>Buffer.from(b).toString('base64'),
  getFileSystemManager:()=>({stat(o){o.success({stats:{size}})},readFile(o){reads++;o.success({data:bytes.buffer})}})
 }
 const r=await readCandidate(wx,'/private-demo/tmp1');assert.equal(r.bytes,size);assert.equal(r.mimeType,'image/png');assert.equal(r.base64,Buffer.from(bytes).toString('base64'));assert.equal(r.sha256,crypto.createHash('sha256').update(bytes).digest('hex'));assert.equal(r.path,undefined)
 size=MAX_BYTES+1;await assert.rejects(()=>readCandidate(wx,'/private-demo/tmp1'));assert.equal(reads,1)
 size=8;await assert.rejects(()=>readCandidate(wx,'/private-demo/tmp1'),/内容发生变化/);assert.equal(reads,2)
})
