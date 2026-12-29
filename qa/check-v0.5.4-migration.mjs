import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createBackup,restoreBackup} from '../backend/backup.mjs'
import {historicalBackend} from './history-source.mjs'
import {createApp as current} from '../backend/server.mjs'
const repo=fileURLToPath(new URL('../',import.meta.url)),dir=mkdtempSync(join(tmpdir(),'yk-old-archive-ack-')),oldDir=join(dir,'old'),dbPath=join(dir,'old.sqlite')
mkdirSync(oldDir)
const source=historicalBackend(repo,'v0.5.3')
execFileSync('tar',['-xf','-','-C',oldDir],{input:source.archive})
const {createApp:legacy}=await import(pathToFileURL(join(oldDir,'backend/server.mjs')).href)
let app,base,manager,owner,count=0,fail=0
const rows=[]
const run=async(id,detail,f)=>{try{await f();count++;rows.push({id,detail,state:'PASS'})}catch(e){fail++;rows.push({id,detail,state:'FAIL',error:e.message})}}
async function start(factory,target=dbPath){app=factory({demo:true,dbPath:target});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port}
async function req(path,token,yard,role,body){
 const h={};if(token)h.Authorization='Bearer '+token;if(yard)h['X-Yard-Id']=yard;if(role)h['X-Role']=role;if(body!==undefined)h['Content-Type']='application/json'
 const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:h,body:body===undefined?undefined:JSON.stringify(path==='/api/demo/session'?body:{clientRequestId:randomUUID(),...body})});return {status:r.status,data:await r.json()}
}
const ok=r=>{assert.ok(r.status<300&&r.status>=200,JSON.stringify(r.data));return r.data}
const login=async id=>ok(await req('/api/demo/session',null,null,null,{identityId:id})).token
const m=(y,p,b)=>req(p,manager,y,'manager',b),o=(y,p,b)=>req(p,owner,y,'owner',b)
async function make(name,activate,ack={},frequency='每周三'){
 const yard=ok(await req('/api/onboarding',manager,null,'manager',{name,ownerId:'demo-owner'})).yard.id
 const zone=ok(await m(yard,'/api/zones',{name:'QA 分区'})).zone
 const point=ok(await m(yard,'/api/points',{zoneId:zone.id,name:'QA 点位',type:'garden',shortNo:'P01'})).point
 const h=ok(await m(yard,'/api/handover',{items:[{pointId:point.id,kind:'normal',note:''}],custodyDeclaration:'none',custodyReason:'',custody:[]})).version
 ok(await m(yard,'/api/handover/'+h.id+'/submit',{expectedContentRevision:1}));ok(await o(yard,'/api/handover/'+h.id+'/confirm',{expectedContentRevision:1}))
 const payload={effectiveFrom:'2020-01-01',effectiveTo:'2099-12-31',items:[{pointId:point.id,serviceCode:'clean',scopeDescription:'QA 委托范围',pricingKind:'included',frequency,feeLimitMinor:0,acceptanceMode:'owner'}]}
 const v=ok(await m(yard,'/api/mandates',payload)).version
 const submitted=ok(await m(yard,'/api/mandates/'+v.id+'/submit',ack)).version
 const version=activate?ok(await o(yard,'/api/mandates/'+v.id+'/confirm',ack)).version:submitted
 if(activate)ok(await m(yard,'/api/onboarding/activate',{}))
 return {yard,point,version,payload,raw:app.db.prepare('SELECT * FROM mandate_versions WHERE id=?').get(v.id),items:app.db.prepare('SELECT * FROM mandate_items WHERE mandate_id=?').all(v.id)}
}
// Native Page JS executed against the same actual upgraded HTTP instance, no rendering or device.
const require=createRequire(import.meta.url),mini=join(repo,'miniapp'),pending=new Set(),posts=[]
let appDef,pageDef
globalThis.App=d=>{appDef=d};globalThis.Page=d=>{pageDef=d};globalThis.getApp=()=>appDef
globalThis.wx={getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),hideShareMenu(){},navigateTo(){},reLaunch(){},navigateBack(){},showModal(x){x.complete?.()},
 request(x){const url=new URL(x.url),method=x.method||'GET';if(method==='POST')posts.push({path:url.pathname,body:x.data})
  const p=(async()=>{try{const r=await fetch(base+url.pathname+url.search,{method,headers:x.header,body:x.data===undefined?undefined:JSON.stringify(x.data)});x.success({statusCode:r.status,data:await r.json(),header:Object.fromEntries(r.headers.entries())})}catch(e){x.fail({errMsg:e.message})}})()
  pending.add(p);p.finally(()=>pending.delete(p))
 }}
function page(name){const p=join(mini,'pages',name,'index.js');delete require.cache[require.resolve(p)];pageDef=null;require(p);assert.ok(pageDef);return {...pageDef,data:structuredClone(pageDef.data),setData(v){Object.assign(this.data,v)}}}
async function idle(){for(let i=0;i<20;i++){if(pending.size)await Promise.all([...pending]);await new Promise(r=>setImmediate(r));if(!pending.size)return}throw Error('pending wx HTTP did not drain')}
async function call(p,n,...args){assert.equal(typeof p[n],'function',n);await p[n](...args);await idle()}
const evt=(d,v)=>({currentTarget:{dataset:d},detail:{value:v}})
try{
 await start(legacy);manager=await login('demo-manager');owner=await login('demo-owner')
 const active=await make('QA 旧已生效',true),waiting=await make('QA 旧待确认',false)
 await app.close();app=null
 await start(current);manager=await login('demo-manager');owner=await login('demo-owner')
 await run('F-M01','真实旧已生效委托原文、原授权状态和审核历史不变；每周三不自动排期',async()=>{
  const read=ok(await o(active.yard,'/api/mandates'))
  assert.deepEqual(read.versions[0],active.version);assert.deepEqual(app.db.prepare('SELECT * FROM mandate_versions WHERE id=?').get(active.version.id),active.raw);assert.deepEqual(app.db.prepare('SELECT * FROM mandate_items WHERE mandate_id=?').all(active.version.id),active.items)
  assert.equal(ok(await m(active.yard,'/api/onboarding')).onboarding.authorizationEffective,true)
  assert.equal(read.frequencyReviews[0].managerArchiveAcknowledged,false);assert.equal(read.frequencyReviews[0].items[0].planningEligible,false)
  assert.equal((await m(active.yard,'/api/configs',{pointId:active.point.id,serviceCode:'clean',photoRule:'none',problemOptions:['QA'],assigneeId:'demo-manager',enabled:true})).status,409)
 })
 await run('F-M02','真实旧待确认版本缺管家声明，即便业主勾选也不能确认；真实Page阻止单方面提交',async()=>{
  const id=waiting.version.id,path='/api/mandates/'+id
  const read=ok(await o(waiting.yard,'/api/mandates'));assert.equal(read.frequencyReviews[0].managerArchiveAcknowledged,false)
  assert.equal((await o(waiting.yard,path+'/confirm',{})).status,409)
  assert.equal((await o(waiting.yard,path+'/confirm',{archiveUnrecognized:true})).status,409)
  assert.equal((await m(waiting.yard,'/api/onboarding/activate',{})).status,409)
  assert.deepEqual(app.db.prepare('SELECT * FROM mandate_versions WHERE id=?').get(id),waiting.raw)
  require(join(mini,'app.js'));await call(appDef,'onLaunch',{})
  const entry=page('entry');await call(entry,'onLoad',{});await call(entry,'signIn',evt({id:'demo-owner'}));appDef.session.select(waiting.yard,'owner')
  const p=page('mandates');await call(p,'onLoad',{yardId:waiting.yard});await call(p,'onShow')
  const v=p.data.versions.find(x=>x.id===id);assert.equal(v.legacyArchiveBlocked,true);assert.equal(v.canDecide,true)
  const before=posts.length;await call(p,'archive',evt({id},['archive']));assert.equal(p.data.versions.find(x=>x.id===id).acknowledged,false)
  await call(p,'transition',evt({id,action:'confirm'}));assert.equal(posts.length,before);assert.match(p.data.error,/退回/)
  assert.match(readFileSync(join(mini,'pages/mandates/index.wxml'),'utf8'),/历史待确认版本缺少管家明确仅存档确认/)
  await call(p,'reason',evt({id},'QA 请管家重新明确存档'));await call(p,'transition',evt({id,action:'return'}))
  assert.equal(ok(await o(waiting.yard,'/api/mandates')).versions[0].state,'returned')
 })
 await run('F-M03','退回后新版双方分别明确存档，审计事件两条，旧版及院级业务边界保留',async()=>{
  const v=ok(await m(waiting.yard,'/api/mandates',waiting.payload)).version,id=v.id,path='/api/mandates/'+id
  assert.notEqual(id,waiting.version.id)
  assert.equal((await m(waiting.yard,path+'/submit',{})).status,409)
  ok(await m(waiting.yard,path+'/submit',{archiveUnrecognized:true}))
  assert.equal(ok(await o(waiting.yard,'/api/mandates')).frequencyReviews.find(x=>x.versionId===id).managerArchiveAcknowledged,true)
  assert.equal((await o(waiting.yard,path+'/confirm',{})).status,409)
  ok(await o(waiting.yard,path+'/confirm',{archiveUnrecognized:true}));ok(await m(waiting.yard,'/api/onboarding/activate',{}))
  const events=app.db.prepare("SELECT operation,actor_id,role FROM v02_events WHERE object_id=? AND operation LIKE 'mandate:archive-only:%' ORDER BY operation").all(id)
  assert.deepEqual(events.map(x=>({...x})),[{operation:'mandate:archive-only:confirm',actor_id:'demo-owner',role:'owner'},{operation:'mandate:archive-only:submit',actor_id:'demo-manager',role:'manager'}])
  assert.equal(ok(await o(waiting.yard,'/api/mandates')).versions.find(x=>x.id===waiting.version.id).state,'returned')
  assert.equal(ok(await m(waiting.yard,'/api/onboarding')).onboarding.authorizationEffective,true)
  assert.equal((await m(waiting.yard,'/api/configs',{pointId:waiting.point.id,serviceCode:'clean',photoRule:'none',problemOptions:['QA'],assigneeId:'demo-manager',enabled:true})).status,409)
 })
 await run('WD-old','精确 v0.6.5 备份恢复，已签与待签档案、旧周计划无升级授权',async()=>{
  await app.close();app=null
  const old=historicalBackend(repo,'v0.6.5'),tree=join(dir,'v065'),file=join(dir,'v065.sqlite')
  mkdirSync(tree);execFileSync('tar',['-xf','-','-C',tree],{input:old.archive})
  await start((await import(pathToFileURL(join(tree,'backend/server.mjs')).href)).createApp,file)
  manager=await login('demo-manager');owner=await login('demo-owner')
  const ack={archiveUnrecognized:true}
  const a=await make('QA 已签',true,ack),b=await make('QA 待签',false,ack),c=await make('QA 原周计划',true,{},'每周一次')
  const config=x=>m(x.yard,'/api/configs',{pointId:x.point.id,serviceCode:'clean',photoRule:'none',problemOptions:['QA'],assigneeId:'demo-manager',enabled:true})
  const configId=ok(await config(c)).config.id
  const date=new Date(Date.now()+864000000).toISOString().slice(0,10)
  const plan=ok(await m(c.yard,'/api/plans/preview',{configId,dates:[date],time:'08:00'})).preview
  ok(await m(c.yard,'/api/plans/'+plan.id+'/publish',{}))
  const snapshot=()=>['mandate_versions','mandate_items','v02_events','service_configs','task_occurrences','onboarding_yards'].map(t=>app.db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all())
  const before=snapshot()
  await app.close();app=null
  const save=join(dir,'saved'),backup=await createBackup(file,save)
  const restored=restoreBackup(save,join(dir,'restore'),backup.manifestSha256)
  await start(current,join(restored.directory,'database.sqlite'))
  manager=await login('demo-manager');owner=await login('demo-owner')
  for(const x of [a,b]){
   const r=ok(await o(x.yard,'/api/mandates')).frequencyReviews[0]
   assert.equal(r.weekdayDigest,undefined);assert.equal(r.items[0].archiveOnly,true)
  }
  assert.equal((await config(a)).status,409)
  const path='/api/mandates/'+b.version.id+'/confirm'
  assert.equal((await o(b.yard,path,{...ack,weekdayDigest:'fake'})).status,409)
  assert.deepEqual(snapshot(),before)
  ok(await o(b.yard,path,ack));ok(await m(b.yard,'/api/onboarding/activate',{}))
  assert.equal((await config(b)).status,409)
  assert.deepEqual(snapshot()[4],before[4])
 })
 await run('TH-old','精确 v0.6.6 任务升级，不回填，待接收和已接收两次备份恢复',async()=>{
  await app.close();app=null
  const old=historicalBackend(repo,'v0.6.6'),tree=join(dir,'v066'),file=join(dir,'v066.sqlite')
  mkdirSync(tree);execFileSync('tar',['-xf','-','-C',tree],{input:old.archive})
  const previous=(await import(pathToFileURL(join(tree,'backend/server.mjs')).href)).createApp
  await start(previous,file)
  manager=await login('demo-manager');owner=await login('demo-owner')
  const {yard,point}=await make('QA 原任务',true,{},'每周一次')
  app.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(yard)
  const configId=ok(await m(yard,'/api/configs',{pointId:point.id,serviceCode:'clean',photoRule:'none',problemOptions:['QA'],assigneeId:'demo-manager',backupId:'demo-dual',enabled:true})).config.id
  const date=new Date(Date.now()+864000000).toISOString().slice(0,10)
  const plan=ok(await m(yard,'/api/plans/preview',{configId,dates:[date],time:'08:00'})).preview
  const [task]=ok(await m(yard,'/api/plans/'+plan.id+'/publish',{})).occurrences
  const snap=()=>['task_occurrences','plan_previews','service_configs','planning_events','v03a_receipts','mandate_versions','memberships'].map(t=>app.db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all())
  const before=snap(),path='/api/tasks/'+task.id+'/handoff'
  await app.close();app=null;await start(current,file);manager=await login('demo-manager')
  const read=async()=>ok(await m(yard,'/api/plans')).occurrences[0]
  assert.equal((await read()).handoff.state,'none');assert.deepEqual(snap(),before)
  ok(await m(yard,path,{action:'offer',reason:'QA 交给替补',expectedVersion:1}))
  const restore=async(src,name)=>{
   const data=snap(),backup=join(dir,name)
   await app.close();app=null
   const saved=await createBackup(src,backup)
   const out=restoreBackup(backup,backup+'-restore',saved.manifestSha256)
   const target=join(out.directory,'database.sqlite')
   await start(current,target);manager=await login('demo-manager');assert.deepEqual(snap(),data)
   return target
  }
  const pending=await restore(file,'offered')
  assert.equal((await read()).handoff.state,'pending')
  const body={action:'accept',reason:'QA 明确接收',expectedVersion:2,clientRequestId:randomUUID()}
  const accept=async()=>req(path,await login('demo-dual'),yard,'manager',body)
  ok(await accept())
  const accepted=await restore(pending,'accepted')
  assert.equal(ok(await accept()).replayed,true)
  assert.equal((await read()).assigneeId,'demo-dual')
  const final=snap()
  await app.close();app=null;await start(previous,accepted);manager=await login('demo-manager')
  assert.equal((await read()).assigneeId,'demo-dual');assert.deepEqual(snap(),final)
 })
}finally{if(app)await app.close();rmSync(dir,{recursive:true,force:true})}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed:count,failed:fail,total:rows.length},legacyCommit:source.commit,legacyTree:source.tree,weekdayTree:'87482f45d898f44c3b0c023cbaccb42951a7df5b',handoffTree:'f05b449ad855e27f01dff07615b671aa7c4064df',scope:'exact v0.6.6, v0.6.5 and v0.5.3 local HTTP database, current candidate and native Page shim'}))
process.exitCode=fail?1:0
