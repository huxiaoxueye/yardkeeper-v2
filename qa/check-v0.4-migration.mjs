import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, copyFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL,fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import {deflateSync} from 'node:zlib'
function png(){
 const crc=x=>{let c=0xffffffff;for(const b of x){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0)}return (c^0xffffffff)>>>0}
 const chunk=(type,data)=>{const h=Buffer.alloc(4),tail=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]);h.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([h,body,tail])}
 const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(2,4);header[8]=8;header[9]=2
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,1,2,3,4,5,6,0,7,8,9,10,11,12]))),chunk('IEND',Buffer.alloc(0))])
}

import { DatabaseSync } from 'node:sqlite'
import {expectedSchema,unknownSchema} from './schema-version.mjs'
import { createApp as current } from '../backend/server.mjs'

const repo=fileURLToPath(new URL('../',import.meta.url))
const legacyCommit='29f79b0944e99dc0c30e08a955c9cf0156c9e625'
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
let owner,manager,guest,ownerOther,ctx,otherCtx,pt,oldCode,oldData,oldContact,oldYards,oldPoints,oldPublic,oldRequest,newRequest,preHash,oldEvents,oldSchedule,onboardSample,planningSample
let observationSample
const requestBody={title:'QA archived v0.3.1 历史请求',description:'旧版真实接口创建合成记录',clientRequestId:'qa-legacy-request',desiredDate:'2030-03-17',pointId:'point-a1'}
const contactBody={body:'QA archived v0.3.1 历史留言',clientRequestId:'qa-legacy-contact'}
const login=async id=>ok(await req('/api/demo/session',{method:'POST',body:{identityId:id}}),201)
try{
  await run('L-20a','从精确 v0.3.1 Git tag 导出源码而非手造旧库',async()=>{
    const currentTag=execFileSync('git',['-C',repo,'rev-list','-n','1','v0.3.1'],{encoding:'utf8'}).trim()
    assert.equal(currentTag,legacyCommit)
    const tarball=execFileSync('git',['-C',repo,'archive','--format=tar',legacyCommit,'backend'],{maxBuffer:32*1024*1024})
    execFileSync('tar',['-xf','-','-C',old],{input:tarball})
    const version=JSON.parse(readFileSync(join(old,'backend','package.json'),'utf8')).version
    assert.equal(version,'0.3.1')
  })
  const legacy=await import(pathToFileURL(join(old,'backend','server.mjs')).href)
  await listen(legacy.createApp)
  await run('L-20b','旧 tag 实际 HTTP 创建历史请求和留言，同时读取随机码与身份',async()=>{
    assert.equal(ok(await req('/api/health')).version,'0.3.1')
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
  await run('S4-M03','旧 v0.3.1 tag 实际 HTTP 建院、现状及委托分别确认、启用后独立发布和扫码',async()=>{
    const post=async(path,c,body)=>ok(await req(path,{...c,method:'POST',body:{clientRequestId:'qa-migration-'+Math.random().toString(36).slice(2),...body}}),201)
    const made=await post('/api/onboarding',{token:manager.token,role:'manager'},{name:'QA v0.3.1 archived active yard',ownerId:owner.identity.id})
    const yard=made.yard.id,mc={token:manager.token,role:'manager',yard},oc={token:owner.token,role:'owner',yard}
    const z=(await post('/api/zones',mc,{name:'QA 分区'})).zone
    const p=(await post('/api/points',mc,{zoneId:z.id,name:'QA 私有历史点位',type:'garden',shortNo:'P01'})).point
    let h=(await post('/api/handover',mc,{items:[{pointId:p.id,kind:'existing-damage',note:'QA 合成既有损坏'}]})).version
    h=(await post('/api/handover/'+h.id+'/submit',mc,{})).version
    h=(await post('/api/handover/'+h.id+'/confirm',oc,{})).version
    let m=(await post('/api/mandates',mc,{effectiveFrom:'2020-01-01',effectiveTo:'2099-01-01',items:[{pointId:p.id,serviceCode:'weekly-inspection',scopeDescription:'QA 原委托巡查',pricingKind:'included',frequency:'每周一次',feeLimitMinor:100,acceptanceMode:'manager'}]})).version
    m=(await post('/api/mandates/'+m.id+'/submit',mc,{})).version
    m=(await post('/api/mandates/'+m.id+'/confirm',oc,{})).version
    const active=await post('/api/onboarding/activate',mc,{})
    assert.equal(active.onboarding.authorizationEffective,true)
    const yardRow=ok(await req('/api/yards',{token:manager.token})).yards.find(x=>x.id===yard)
    const pt=ok(await req('/api/points',mc)).points.find(x=>x.id===p.id)
    await post('/api/public-settings',oc,{enabled:true})
    let pub=(await post('/api/public-intros',oc,{pointId:p.id,title:'QA 独立公开旧介绍',summary:'QA 公开旧文字'})).version
    pub=(await post('/api/public-intros/'+pub.id+'/preview',oc,{})).version
    pub=(await post('/api/public-intros/'+pub.id+'/publish',oc,{privacyConfirmed:true})).version
    const scanned=ok(await req('/api/scan/'+pt.code))
    assert.equal(scanned.visibility,'public');assert.equal(scanned.title,pub.title)
    onboardSample={yard,mc,oc,h,m,p,pt,yardRow,pub,scanned,overview:active.onboarding}
  })
  await run('S4-M05','旧 v0.3.1 实际 HTTP 为有效委托配置、演示标签核对并手选计划发布',async()=>{
    const x=onboardSample,post=async(path,c,body)=>ok(await req(path,{...c,method:'POST',body:{clientRequestId:'qa-old-plan-'+Math.random().toString(36).slice(2),...body}}),201)
    const config=(await post('/api/configs',x.mc,{pointId:x.p.id,serviceCode:'weekly-inspection',frequency:'weekly',photoRule:'required-on-abnormal',problemOptions:['QA 旧异常'],readingRule:null,assigneeId:manager.identity.id,enabled:true})).config
    const label=ok(await req('/api/labels',x.mc)).labels.find(l=>l.code===x.pt.code)
    const verified=(await post('/api/labels/'+label.id+'/verify',x.mc,{scannedCode:x.pt.code})).label
    assert.equal(verified.state,'demo-verified');assert.equal(verified.physicalVerification,false)
    const future=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10)
    const dates=[future(14),future(21)]
    const preview=(await post('/api/plans/preview',x.mc,{configId:config.id,dates,time:'10:00'})).preview
    const made=await post('/api/plans/'+preview.id+'/publish',x.mc,{})
    assert.equal(made.plan.state,'published');assert.equal(made.occurrences.length,2)
    // Retain source opportunity and history through real old API.
    const first=made.occurrences[0],moved=(await post('/api/tasks/'+first.id+'/reschedule',x.mc,{date:future(28),time:'13:00',expectedVersion:first.version,reason:'QA 原版本真实改期'})).occurrence
    assert.equal(moved.originSlot,first.originSlot);assert.notEqual(moved.slot,moved.originSlot)
    planningSample={config,verified,plans:ok(await req('/api/plans',x.mc)).plans,occurrences:ok(await req('/api/tasks',x.mc)).occurrences,events:app.db.prepare('SELECT * FROM planning_events WHERE yard_id=? ORDER BY id').all(x.yard)}
  })
  await run('S5-M01','真实旧 tag 通过 HTTP 观察异常、附原件及问题，不手造业务事实',async()=>{
    const x=onboardSample,post=async(path,body)=>ok(await req(path,{...x.mc,method:'POST',body:{clientRequestId:'qa-observation-'+Math.random().toString(36).slice(2),...body}}),201)
    const body=png()
    const digest=createHash('sha256').update(body).digest('hex')
    const draft=(await post('/api/observation-drafts',{pointId:x.p.id,source:'scan',scanCode:x.pt.code})).draft
    const photo=(await post('/api/attachments',{pointId:x.p.id,draftId:draft.id,mimeType:'image/png',sha256:digest,base64:body.toString('base64'),captureSource:'unknown'})).receipt
    const obs=await post('/api/observations',{pointId:x.p.id,draftId:draft.id,result:'abnormal',problemOption:'QA 旧异常',note:'QA 原异常事实',serviceCode:'weekly-inspection',observedAt:new Date().toISOString(),attachmentIds:[photo.id]})
    assert.ok(obs.issue.id);assert.ok(obs.observation.id)
    const original=await fetch(base+'/api/attachments/'+photo.id+'/original',{headers:{Authorization:'Bearer '+x.mc.token,'X-Yard-Id':x.yard,'X-Role':'manager'}})
    assert.equal(original.status,200);assert.deepEqual(Buffer.from(await original.arrayBuffer()),body)
    observationSample={photo,obs,body,digest,draft}
  })
  await close()
  copyFileSync(dbPath,oldBackup)
  preHash=sha(oldBackup)
  await listen(current)
  await run('L-20c','新版实际升级旧文件，旧 token/身份/随机码保留',async()=>{
    assert.equal(ok(await req('/api/health')).version,JSON.parse(readFileSync(join(repo,'package.json'),'utf8')).version)
    assert.deepEqual(ok(await req('/api/me',{token:owner.token})).identity,owner.identity)
    const newYards=ok(await req('/api/yards',{token:manager.token})).yards
    assert.deepEqual(newYards.filter(x=>oldYards.some(y=>y.id===x.id)),oldYards);assert.ok(newYards.some(x=>x.id===onboardSample.yard))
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
    assert.deepEqual(rows.map(x=>x.version),expectedSchema())
    assert.equal(new Set(rows.map(x=>x.version)).size,rows.length)
    assert.ok(rows.every(x=>typeof x.checksum==='string'&&x.checksum.length>0))
    assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(),[])
  })
  await run('S4-M04','新 schema6 保留旧授权、事实、公开版本与目标码',async()=>{
    const x=onboardSample
    assert.deepEqual(ok(await req('/api/onboarding',x.oc)).onboarding,x.overview)
    assert.deepEqual(ok(await req('/api/handover',x.oc)).versions.find(v=>v.id===x.h.id),{...x.h,custodyDeclaration:null,custodyReason:"",custody:[],contentRevision:0,evidence:[],allowedActions:[]})
    assert.deepEqual(ok(await req('/api/mandates',x.oc)).versions.find(v=>v.id===x.m.id),x.m)
    assert.deepEqual(ok(await req('/api/public-intros',x.oc)).versions.find(v=>v.id===x.pub.id),x.pub)
    assert.deepEqual(ok(await req('/api/scan/'+x.pt.code)),x.scanned)
    const pt=ok(await req('/api/points',x.mc)).points.find(p=>p.id===x.p.id)
    assert.equal(pt.code,x.pt.code)
    assert.deepEqual(ok(await req('/api/configs',x.mc)).configs,[planningSample.config])
    assert.deepEqual(ok(await req('/api/labels',x.mc)).labels.find(l=>l.id===planningSample.verified.id),planningSample.verified)
    assert.deepEqual(ok(await req('/api/plans',x.mc)).plans,planningSample.plans)
    const tasks=ok(await req('/api/tasks',x.mc)).occurrences
    for(const old of planningSample.occurrences){const real=tasks.find(r=>r.id===old.id);for(const [k,v] of Object.entries(old))assert.deepEqual(real[k],v,k)}
    assert.equal(tasks.length,2)
    assert.deepEqual(app.db.prepare('SELECT * FROM planning_events WHERE yard_id=? ORDER BY id').all(x.yard),planningSample.events)
  })
  await run('S5-M02','升级后历史观察、问题、照片原件和真实读权限不变',async()=>{
    const x=onboardSample,o=observationSample
    const observations=ok(await req('/api/observations?pointId='+x.p.id,x.mc)).observations
    const old=observations.find(i=>i.id===o.obs.observation.id)
    for(const [k,v] of Object.entries(o.obs.observation))if(k!=='allowedActions')assert.deepEqual(old[k],v,k)
    const issues=ok(await req('/api/issues?pointId='+x.p.id,x.mc)).issues;const i=issues.find(i=>i.id===o.obs.issue.id)
    for(const [k,v] of Object.entries(o.obs.issue))if(k!=='allowedActions')assert.deepEqual(i[k],v,k)
    for(const c of [x.mc,x.oc,otherCtx]){
      const response=await fetch(base+'/api/attachments/'+o.photo.id+'/original',{headers:{Authorization:'Bearer '+c.token,'X-Yard-Id':c.yard,'X-Role':c.role}})
      if(c===otherCtx){assert.ok(response.status>=400&&response.status<500);continue}
      assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/);assert.deepEqual(Buffer.from(await response.arrayBuffer()),o.body)
    }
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
  await run('S3-M09','真实 v0.3.1 旧版打开 schema 6 副本失败，不改字节',async()=>{
    const copy=join(tmp,'candidate-v03b-copy.sqlite')
    copyFileSync(dbPath,copy);const before=sha(copy)
    assert.throws(()=>legacy.createApp({demo:true,dbPath:copy}),/schema migration/i)
    assert.equal(sha(copy),before)
  })
  await run('L-21c','未来未知 schema 冷副本启动被拒，字节保持不变',async()=>{
    const incompatible=join(tmp,'incompatible-test-copy.sqlite')
    copyFileSync(dbPath,incompatible)
    const db=new DatabaseSync(incompatible)
    db.prepare('INSERT INTO schema_migrations(version,applied_at,checksum) VALUES(?,?,?)').run(unknownSchema(),'2030-01-01T00:00:00Z','unknown-test-version')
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
console.log(JSON.stringify({summary:{passed:pass,failed:fail,total:cases.length},legacyCommit,environment:{node:process.version,scope:'exact tagged v0.3.1 HTTP-generated synthetic fixture → candidate migration'}}))
process.exitCode=fail?1:0
