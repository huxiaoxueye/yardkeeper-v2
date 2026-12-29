import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, copyFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL,fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createApp as current } from '../backend/server.mjs'

const repo=fileURLToPath(new URL('../',import.meta.url))
const legacyCommit='451f1b30a48033bf1e2c367a014eb8aa804c08bc'
const tmp=mkdtempSync(join(tmpdir(),'yk-v2-real-migration-'))
const old=join(tmp,'legacy-source'),dbPath=join(tmp,'legacy-created.sqlite'),oldBackup=join(tmp,'before-candidate.sqlite')
mkdirSync(old)
let server, app, base
let pass=0, fail=0
const cases=[]
async function run(id,detail,fn){
  try{await fn();pass++;cases.push({id,detail,state:'PASS'})}
  catch(e){fail++;cases.push({id,detail,state:'FAIL',error:e.message})}
}
async function listen(createApp){
  app=createApp({demo:true,dbPath});server=app.server
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  base='http://127.0.0.1:'+server.address().port
}
async function close(){if(app){await app.close();app=null}}
async function req(path,{token,role,yard,method='GET',body}={}){
  const headers={}
  if(token)headers.Authorization='Bearer '+token
  if(role)headers['X-Role']=role
  if(yard)headers['X-Yard-Id']=yard
  if(body!==undefined){headers['Content-Type']='application/json';body=JSON.stringify(body)}
  const r=await fetch(base+path,{method,headers,body,signal:AbortSignal.timeout(5000)})
  return {status:r.status,data:await r.json()}
}
function ok(r,status=200){assert.equal(r.status,status,JSON.stringify(r.data));return r.data}
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
let owner,manager,guest,ownerOther,ctx,otherCtx,pt,oldCode,oldData,oldContact,oldYards,oldPoints,oldPublic,oldRequest,newRequest,preHash,oldEvents,oldSchedule
const requestBody={title:'QA archived v0.1.1 历史请求',description:'旧版真实接口创建合成记录',clientRequestId:'qa-legacy-request',desiredDate:'2030-03-17',pointId:'point-a1'}
const contactBody={body:'QA archived v0.1.1 历史留言',clientRequestId:'qa-legacy-contact'}
const login=async id=>ok(await req('/api/demo/session',{method:'POST',body:{identityId:id}}),201)
try{
  await run('L-20a','从精确 v0.1.1 Git tag 导出源码而非手造旧库',async()=>{
    const currentTag=execFileSync('git',['-C',repo,'rev-list','-n','1','v0.1.1'],{encoding:'utf8'}).trim()
    assert.equal(currentTag,legacyCommit)
    const tarball=execFileSync('git',['-C',repo,'archive','--format=tar',legacyCommit,'backend'],{maxBuffer:32*1024*1024})
    execFileSync('tar',['-xf','-','-C',old],{input:tarball})
    const version=JSON.parse(readFileSync(join(old,'backend','package.json'),'utf8')).version
    assert.equal(version,'0.1.1')
  })
  const legacy=await import(pathToFileURL(join(old,'backend','server.mjs')).href)
  await listen(legacy.createApp)
  await run('L-20b','旧 tag 实际 HTTP 创建历史请求和留言，同时读取随机码与身份',async()=>{
    assert.equal(ok(await req('/api/health')).version,'0.1.1')
    owner=await login('demo-owner');manager=await login('demo-manager');guest=await login('demo-visitor');ownerOther=await login('demo-owner-other')
    ctx={token:owner.token,role:'owner',yard:owner.yards[0].id}
    otherCtx={token:ownerOther.token,role:'owner',yard:ownerOther.yards[0].id}
    oldYards=ok(await req('/api/yards',{token:manager.token})).yards
    oldPoints=ok(await req('/api/points',ctx)).points
    pt=oldPoints.find(p=>p.id===requestBody.pointId)
    oldCode=pt.code
    oldPublic=ok(await req('/api/scan/'+oldCode))
    oldData=ok(await req('/api/requests',{...ctx,method:'POST',body:requestBody}),201)
    oldRequest=oldData.request
    const reply=ok(await req('/api/requests/'+oldRequest.id+'/reply',{token:manager.token,role:'manager',yard:ctx.yard,method:'POST',body:{action:'accept',date:requestBody.desiredDate,clientRequestId:'qa-old-v011-reply',expectedVersion:oldRequest.version}}),200)
    oldRequest=ok(await req('/api/requests/'+reply.request.id,ctx)).request
    oldEvents=ok(await req('/api/requests/'+oldRequest.id,ctx)).events
    oldSchedule=app.db.prepare('SELECT * FROM request_schedules WHERE request_id=?').get(oldRequest.id)
    assert.equal(oldRequest.status,'accepted');assert.equal(oldSchedule.scheduled_date,requestBody.desiredDate)
    oldContact=ok(await req('/api/contact',{...ctx,method:'POST',body:contactBody}),201).message
    const second=ok(await req('/api/requests',{...otherCtx,method:'POST',body:{...requestBody,pointId:'point-b1',clientRequestId:'qa-legacy-other'}}),201)
    assert.equal(second.request.authorization,false)
    assert.equal(ok(await req('/api/requests',ctx)).requests.length,1)
    assert.equal(ok(await req('/api/requests',otherCtx)).requests.length,1)
  })
  await close()
  copyFileSync(dbPath,oldBackup)
  preHash=sha(oldBackup)
  await listen(current)
  await run('L-20c','新版实际升级旧文件，旧 token/身份/随机码保留',async()=>{
    assert.equal(ok(await req('/api/health')).version,JSON.parse(readFileSync(join(repo,'package.json'),'utf8')).version)
    assert.deepEqual(ok(await req('/api/me',{token:owner.token})).identity,owner.identity)
    const newYards=ok(await req('/api/yards',{token:manager.token})).yards
    assert.deepEqual(newYards,oldYards)
    for(const p of oldPoints){
      const actual=ok(await req('/api/points',ctx)).points.find(x=>x.id===p.id)
      for(const [k,v] of Object.entries(p))assert.deepEqual(actual[k],v)
    }
    assert.deepEqual(ok(await req('/api/scan/'+oldCode)),oldPublic)
    const privateData=ok(await req('/api/scan/'+oldCode,ctx));assert.equal(privateData.point.id,pt.id)
  })
  await run('L-20d','旧请求、原编号、日期、作者、内容、非授权状态持久保存',async()=>{
    const requests=ok(await req('/api/requests',ctx)).requests
    assert.equal(requests.length,1);newRequest=requests[0]
    for(const [k,v] of Object.entries(oldRequest))if(k!=='allowedActions')assert.deepEqual(newRequest[k],v, k)
    assert.deepEqual(newRequest.allowedActions,oldRequest.allowedActions);assert.equal(newRequest.status,'accepted')
    assert.equal(newRequest.authorization,false)
    assert.ok(Number.isInteger(newRequest.version)&&newRequest.version>=1)
    assert.equal(newRequest.scheduledDate,requestBody.desiredDate);assert.deepEqual(ok(await req('/api/requests/'+oldRequest.id,ctx)).events,oldEvents);assert.deepEqual(app.db.prepare('SELECT * FROM request_schedules WHERE request_id=?').get(oldRequest.id),oldSchedule)
  })
  await run('L-20e','旧留言原回执、文本和其他院记录不混入',async()=>{
    const msgs=ok(await req('/api/contact',ctx)).messages
    assert.deepEqual(msgs,[oldContact])
    assert.equal(ok(await req('/api/contact',otherCtx)).messages.length,0)
    const otherRequests=ok(await req('/api/requests',otherCtx)).requests
    assert.equal(otherRequests.length,1)
    assert.notEqual(otherRequests[0].id,oldRequest.id)
    assert.equal(otherRequests[0].pointId,'point-b1')
  })
  await run('L-20f','旧提交编号重放返回原请求和留言编号，不多写',async()=>{
    const a=ok(await req('/api/requests',{...ctx,method:'POST',body:requestBody}));assert.equal(a.replayed,true);assert.equal(a.request.id,oldRequest.id)
    const b=ok(await req('/api/contact',{...ctx,method:'POST',body:contactBody}));assert.equal(b.replayed,true);assert.equal(b.message.id,oldContact.id)
    assert.equal(ok(await req('/api/requests',ctx)).requests.length,1);assert.equal(ok(await req('/api/contact',ctx)).messages.length,1)
  })
  await run('L-21a','迁移日志具有独立版本、唯一应用，外键完整',async()=>{
    const rows=app.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()
    assert.deepEqual(rows.map(x=>x.version),JSON.parse(readFileSync(join(repo,'package.json'),'utf8')).version.startsWith('0.3.')?[1,2,3,4]:[1,2,3])
    assert.equal(new Set(rows.map(x=>x.version)).size,rows.length)
    assert.ok(rows.every(x=>typeof x.checksum==='string'&&x.checksum.length>0))
    assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(),[])
  })
  const firstMigrations=app.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()
  await close();await listen(current)
  await run('L-21b','重启不重复迁移、重复日程、不改已有记录；冷备摘要不变',async()=>{
    assert.deepEqual(app.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),firstMigrations)
    const r=ok(await req('/api/requests',ctx)).requests
    assert.equal(r.length,1);assert.deepEqual(r[0],newRequest)
    assert.equal(ok(await req('/api/contact',ctx)).messages.length,1)
    assert.equal(sha(oldBackup),preHash)
  })
  await close()
  await run('S3-M09','真实 v0.1.1 旧版打开 schema 3 副本失败，不改字节',async()=>{
    const copy=join(tmp,'candidate-v02-copy.sqlite')
    copyFileSync(dbPath,copy);const before=sha(copy)
    assert.throws(()=>legacy.createApp({demo:true,dbPath:copy}),/schema migration/i)
    assert.equal(sha(copy),before)
  })
  await run('L-21c','未来未知 schema 冷副本启动被拒，字节保持不变',async()=>{
    const incompatible=join(tmp,'incompatible-test-copy.sqlite')
    copyFileSync(dbPath,incompatible)
    const db=new DatabaseSync(incompatible)
    db.prepare('INSERT INTO schema_migrations(version,applied_at,checksum) VALUES(?,?,?)').run(JSON.parse(readFileSync(join(repo,'package.json'),'utf8')).version.startsWith('0.3.')?5:4,'2030-01-01T00:00:00Z','unknown-test-version')
    db.close()
    const before=sha(incompatible)
    assert.throws(()=>current({demo:true,dbPath:incompatible}),/schema migration/i)
    assert.equal(sha(incompatible),before)
  })
}catch(e){fail++;cases.push({id:'SETUP',detail:'旧源码或迁移启动/生命周期前提异常',state:'FAIL',error:e.message})}
finally{
  try{await close()}finally{rmSync(tmp,{recursive:true,force:true})}
}
for(const c of cases)console.log(JSON.stringify(c))
console.log(JSON.stringify({summary:{passed:pass,failed:fail,total:cases.length},legacyCommit,environment:{node:process.version,scope:'exact tagged v0.1.1 HTTP-generated synthetic fixture → candidate migration'}}))
process.exitCode=fail?1:0
