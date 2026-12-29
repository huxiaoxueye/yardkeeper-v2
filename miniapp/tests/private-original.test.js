const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const {materializeOriginal,erase,purge}=require('../utils/private-original')
const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,1,2)
const meta={id:'a1',bytes:bytes.length,mimeType:'image/png',sha256:crypto.createHash('sha256').update(bytes).digest('hex')}
function fixture(){
 const files=new Map([['/private/yk-v03b-view-stale.png',bytes.buffer],['/private/other.png',bytes.buffer]])
 const wx={env:{USER_DATA_PATH:'/private'},request(o){o.success({statusCode:200,data:bytes.buffer,header:{'Cache-Control':'private, no-store','Content-Type':'image/png'}})},getFileSystemManager:()=>({writeFile(o){files.set(o.filePath,o.data);o.success()},unlink(o){files.delete(o.filePath);o.success()},readdir(o){o.success({files:[...files.keys()].map(k=>k.slice('/private/'.length))})}})}
 return {wx,files}
}
test('原件经授权读取、SHA核对后仅临时文件，清理只删除本模块前缀',async()=>{
 const {wx,files}=fixture();await purge(wx);assert.equal(files.has('/private/yk-v03b-view-stale.png'),false);assert.equal(files.has('/private/other.png'),true)
 const p=await materializeOriginal(wx,'https://example.invalid',{Authorization:'Bearer demo'},meta,()=> 'id1',()=>true)
 assert.equal(p,'/private/yk-v03b-view-id1.png');assert.deepEqual(new Uint8Array(files.get(p)),bytes)
 await erase(wx,p);assert.equal(files.has(p),false);await erase(wx,'/private/other.png');assert.equal(files.has('/private/other.png'),true)
})
test('无私人无缓存响应、哈希不匹配或权限变化不落原件文件',async()=>{
 const {wx,files}=fixture();let before=files.size
 await assert.rejects(()=>materializeOriginal(wx,'https://example.invalid',{},meta,()=> 'id1',()=>false));assert.equal(files.size,before)
 await assert.rejects(()=>materializeOriginal(wx,'https://example.invalid',{},{...meta,sha256:'a'.repeat(64)},()=> 'id1',()=>true));assert.equal(files.size,before)
 wx.request=o=>o.success({statusCode:200,data:bytes.buffer,header:{'Cache-Control':'public','Content-Type':'image/png'}})
 await assert.rejects(()=>materializeOriginal(wx,'https://example.invalid',{},meta,()=> 'id1',()=>true),/无缓存/)
 assert.equal(files.size,before)
})
