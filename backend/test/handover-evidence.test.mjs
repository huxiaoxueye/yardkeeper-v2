import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createApp} from '../server.mjs'
import {historicalBackend} from '../../qa/history-source.mjs'
import {fileURLToPath} from 'node:url'
let serial=0
async function launch(appFactory=createApp, opts={demo:true}){
 const app=appFactory(opts);await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+app.server.address().port
 async function req(path,token,yard,role,body){const headers={};if(token)headers.authorization='Bearer '+token;if(yard)headers['x-yard-id']=yard;if(role)headers['x-role']=role;if(body!==undefined)headers['content-type']='application/json';const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});assert.equal(response.headers.get('cache-control'),'no-store');return {status:response.status,body:await response.json()}}
 const post=(path,token,yard,role,body={})=>req(path,token,yard,role,{clientRequestId:'cu-'+(++serial),...body})
 const login=async id=>ok(await req('/api/demo/session',null,null,null,{identityId:id})).token
 return {base,app,req,post,login,close:()=>app.close()}
}
function ok(r,n=201){assert.equal(r.status,n,JSON.stringify(r.body));return r.body}
async function make(a){const manager=await a.login('demo-manager'),owner=await a.login('demo-owner'),other=await a.login('demo-owner-other'),visitor=await a.login('demo-visitor');const yard=ok(await a.post('/api/onboarding',manager,null,'manager',{name:'合成院',ownerId:'demo-owner'})).yard.id;const m=(p,b)=>a.post(p,manager,yard,'manager',b),o=(p,b)=>a.post(p,owner,yard,'owner',b);const z=ok(await m('/api/zones',{name:'合成区'})).zone.id;const p=ok(await m('/api/points',{zoneId:z,name:'合成点',type:'building',shortNo:'P1'})).point.id;return {manager,owner,other,visitor,yard,m,o,p,items:[{pointId:p,kind:'normal',note:''}]}}
import { createHash } from 'node:crypto'
import {deflateSync} from 'node:zlib'
function png(){
 const crc=x=>{let c=0xffffffff;for(const b of x){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0)}return (c^0xffffffff)>>>0}
 const chunk=(type,data)=>{const h=Buffer.alloc(4),tail=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]);h.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([h,body,tail])}
 const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(2,4);header[8]=8;header[9]=2
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,1,2,3,4,5,6,0,7,8,9,10,11,12]))),chunk('IEND',Buffer.alloc(0))])
}
const bytes=png(),sha256=createHash('sha256').update(bytes).digest('hex')
const body=x=>({items:x.items,custodyDeclaration:'none',custodyReason:'',custody:[],photos:[{pointId:x.p,mimeType:'image/png',captureSource:'camera',sha256,base64:bytes.toString('base64')}]})
const read=(a,x,v,role='owner',id=v.evidence[0].id)=>fetch(a.base+'/api/handover/'+v.id+'/evidence/'+id+'/original',{headers:{authorization:'Bearer '+x[role],'x-yard-id':x.yard,'x-role':role}})
const expected=v=>({expectedContentRevision:1,expectedEvidenceIds:v.evidence.map(a=>a.id)})
test('E01 real HTTP atomic rollbacks, distinct points, stale manifest, independent returned version, role removal',async()=>{
 const a=await launch()
 try{
  const x=await make(a),y=await make(a),b=body(x),photo=b.photos[0]
  const count=()=>a.app.db.prepare('SELECT count(*) n FROM attachments').get().n
  for(const bad of [{...photo,pointId:y.p},{...photo,sha256:'0'.repeat(64)},{...photo,attachmentId:'task-id'},{...photo,mimeType:'image/gif'}]){
   assert.ok([400,415].includes((await x.m('/api/handover',{...b,photos:[bad]})).status))
  }
  assert.equal((await x.m('/api/handover',{...b,photos:[photo,{...photo,pointId:y.p}]})).status,400)
  assert.equal(count(),0)
  assert.equal(a.app.db.prepare('SELECT count(*) n FROM handover_versions').get().n,0)
  const create={...b,clientRequestId:'same-action'}
  const v=ok(await x.m('/api/handover',create)).version
  assert.deepEqual(ok(await x.m('/api/handover',create),200).version,v)
  const p=v.evidence[0],path='/api/handover/'+v.id
  assert.equal(p.uploadedBy,'demo-manager');assert.equal(p.pointId,x.p);assert.equal(p.sha256,sha256)
  assert.equal((await read(a,x,v)).status,404)
  assert.equal((await read(a,y,v,'manager')).status,404)
  assert.equal((await a.req('/api/attachments/'+p.id,x.manager,x.yard,'manager')).status,404)
  const res=await read(a,x,v,'manager')
  assert.match(res.headers.get('cache-control'),/private, no-store/)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes)
  assert.equal((await x.m(path+'/submit',{expectedContentRevision:1})).status,409)
  ok(await x.m(path+'/submit',expected(v)))
  assert.equal((await x.o(path+'/confirm',{...expected(v),expectedEvidenceIds:['wrong']})).status,409)
  ok(await x.o(path+'/return',{...expected(v),reason:'核对新版'}))
  const next=ok(await x.m('/api/handover',b)).version
  assert.notEqual(next.evidence[0].id,p.id);assert.equal(count(),2)
  assert.equal((await read(a,x,next,'manager',p.id)).status,404)
  assert.deepEqual(Buffer.from(await (await read(a,x,v)).arrayBuffer()),bytes)
  a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND role='owner'").run(x.yard)
  assert.ok([403,404].includes((await read(a,x,v)).status))
 }finally{await a.close()}
})
test('E02 exact v0.5.4 migration, exact originals after restore, bad bytes block confirmation and backup',async()=>{
 const {createBackup,restoreBackup}=await import('../backup.mjs')
 const dir=mkdtempSync(join(tmpdir(),'evidence-')),dbPath=join(dir,'old.sqlite')
 let a,b,r
 try{
  const source=historicalBackend(fileURLToPath(new URL('../../',import.meta.url)),'v0.5.4').archive
  execFileSync('tar',['-x','-C',dir],{input:source})
  const {createApp:oldApp}=await import(pathToFileURL(join(dir,'backend/server.mjs')).href)
  a=await launch(oldApp,{demo:true,dbPath})
  const x=await make(a),{photos,...legacy}=body(x)
  const prior=ok(await x.m('/api/handover',legacy)).version
  assert.equal(a.app.db.prepare('SELECT max(version) n FROM schema_migrations').get().n,9)
  await a.close();a=null
  b=await launch(createApp,{demo:true,dbPath})
  const m=await b.login('demo-manager')
  const before=ok(await b.req('/api/handover',m,x.yard,'manager'),200).versions[0]
  assert.equal(before.id,prior.id);assert.deepEqual(before.evidence,[])
  const v=ok(await b.post('/api/handover',m,x.yard,'manager',body(x))).version
  const path='/api/handover/'+v.id
  ok(await b.post(path+'/submit',m,x.yard,'manager',expected(v)))
  const dest=join(dir,'backup'),backup=await createBackup(dbPath,dest)
  assert.equal(backup.attachmentCount,1)
  restoreBackup(dest,join(dir,'restored'),backup.manifestSha256)
  r=await launch(createApp,{demo:true,dbPath:join(dir,'restored/database.sqlite')})
  const owner=await r.login('demo-owner')
  assert.deepEqual(Buffer.from(await (await read(r,{owner,yard:x.yard},v)).arrayBuffer()),bytes)
  ok(await r.post(path+'/confirm',owner,x.yard,'owner',expected(v)))
  b.app.db.prepare('UPDATE attachment_originals SET data=?').run(Buffer.alloc(bytes.length))
  assert.equal((await b.post(path+'/confirm',await b.login('demo-owner'),x.yard,'owner',expected(v))).status,500)
  await assert.rejects(createBackup(dbPath,join(dir,'broken')))
  await b.close();b=null
  assert.throws(()=>oldApp({demo:true,dbPath}),/schema migration/i)
 }finally{for(const item of [a,b,r])if(item)await item.close();rmSync(dir,{recursive:true,force:true})}
})
test('E03 Page shim camera, actual HTTP lost receipt retry, owner original, erase and revoke',async()=>{
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url)
 const a=await launch(),files=new Map()
 try{
  const x=await make(a),session=require('../../miniapp/utils/state').createState()
  let page,drop=true
  globalThis.Page=p=>{page=p}
  globalThis.getApp=()=>({session})
  globalThis.wx={
   env:{USER_DATA_PATH:'/synthetic'},getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),
   chooseMedia:o=>o.success({tempFiles:[{tempFilePath:'/camera.png',size:bytes.length}]}),
   arrayBufferToBase64:b=>Buffer.from(b).toString('base64'),
   getFileSystemManager:()=>({
    stat:o=>o.success({stats:{size:bytes.length}}),readFile:o=>o.success({data:Uint8Array.from(bytes).buffer}),
    writeFile:o=>{files.set(o.filePath,Buffer.from(o.data));o.success()},
    unlink:o=>{files.delete(o.filePath);o.success()}
   }),
   async request(o){
    try{
     const path=new URL(o.url).pathname
     const res=await fetch(a.base+path,{method:o.method,headers:o.header,body:JSON.stringify(o.data)})
     const data=o.responseType==='arraybuffer'?await res.arrayBuffer():await res.json()
     if(drop&&o.method==='POST'&&res.ok){drop=false;o.fail();return}
     o.success({statusCode:res.status,data,header:Object.fromEntries(res.headers)})
    }catch{ o.fail() }
   }
  }
  require('../../miniapp/pages/handover/index.js')
  const enter=async role=>{
   session.acceptSession({token:x[role],identity:{id:'demo-'+role},yards:[{id:x.yard,name:'合成院',roles:[role]}]})
   const p={...page,data:structuredClone(page.data),setData(val){Object.assign(this.data,val)}}
   p.onLoad({});await p.onShow();assert.equal(p.data.photoReady,true,p.data.error);return p
  }
  const evt=dataset=>({currentTarget:{dataset}})
  const p=await enter('manager')
  p.mark(evt({id:x.p,kind:'normal'}));p.declaration(evt({value:'none'}))
  await p.takePhoto(evt({id:x.p}))
  assert.equal(p.data.items[0].localPath,'/camera.png',p.data.error)
  assert.equal(p.data.receipt,'');assert.equal(a.app.db.prepare('SELECT count(*) n FROM attachments').get().n,0)
  await p.create();assert.equal(p.data.pending,true,p.data.error);assert.equal(p.data.receipt,'')
  await p.retry();assert.equal(p.data.pending,false,p.data.error);assert.equal(p.data.versions.length,1)
  const v=p.data.versions[0];assert.equal(v.evidence.length,1);assert.equal(p.photos.length,0)
  await p.transition(evt({id:v.id,action:'submit'}));assert.equal(p.data.versions[0].state,'submitted',p.data.error)
  p.onHide()
  const owner=await enter('owner'),photo=evt({id:v.evidence[0].id,version:v.id})
  await owner.openPhoto(photo)
  assert.ok(owner.data.original,owner.data.error);assert.deepEqual(files.get(owner.data.original.path),bytes)
  owner.onHide();assert.equal(files.size,0);assert.equal(owner.data.original,null)
  await owner.onShow()
  a.app.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND role='owner'").run(x.yard)
  await owner.openPhoto(photo);assert.equal(owner.data.original,null);assert.equal(files.size,0)
 }finally{await a.close();delete globalThis.Page;delete globalThis.wx;delete globalThis.getApp}
})
import {spawnSync} from 'node:child_process'
test('E04 explicit JPEG adapter only, two point manifest and cross-point rejection',{
 skip:spawnSync('python3',['-I','-c','import PIL']).status!==0?'Optional Pillow unavailable':false
},async()=>{
 const before=process.env.YK_ENABLE_JPEG
 const a=await launch()
 try{
  const x=await make(a)
  const zone=ok(await x.m('/api/zones',{name:'合成二区'})).zone
  const p=ok(await x.m('/api/points',{zoneId:zone.id,name:'合成第二点',type:'building',shortNo:'P2'})).point
  const jpeg=execFileSync('python3',['-I','-c','import sys; from PIL import Image; Image.new("RGB",(32,32),(120,180,30)).save(sys.stdout.buffer,format="JPEG")'])
  const b=body(x)
  b.items.push({pointId:p.id,kind:'existing-damage',note:'合成旧损'})
  b.photos.push({pointId:p.id,base64:jpeg.toString('base64'),mimeType:'image/jpeg',captureSource:'unknown',sha256:createHash('sha256').update(jpeg).digest('hex')})
  process.env.YK_ENABLE_JPEG='0'
  assert.equal((await x.m('/api/handover',b)).status,415)
  assert.equal(a.app.db.prepare('SELECT count(*) n FROM attachment_originals').get().n,0)
  process.env.YK_ENABLE_JPEG='1'
  const v=ok(await x.m('/api/handover',b)).version
  assert.equal(v.evidence.length,2)
  const j=v.evidence.find(e=>e.pointId===p.id)
  assert.deepEqual(Buffer.from(await (await read(a,x,v,'manager',j.id)).arrayBuffer()),jpeg)
  const path='/api/handover/'+v.id+'/submit'
  assert.equal((await x.m(path,{...expected(v),expectedEvidenceIds:expected(v).expectedEvidenceIds.reverse()})).status,409)
  ok(await x.m(path,expected(v)))
  assert.throws(()=>a.app.db.prepare('UPDATE handover_evidence SET point_id=? WHERE attachment_id=?').run(x.p,j.id),/immutable evidence/)
  assert.deepEqual(Buffer.from(await (await read(a,x,v,'owner',j.id)).arrayBuffer()),jpeg)
 }finally{
  if(before===undefined)delete process.env.YK_ENABLE_JPEG
  else process.env.YK_ENABLE_JPEG=before
  await a.close()
 }
})
