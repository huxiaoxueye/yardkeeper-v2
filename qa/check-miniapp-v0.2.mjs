import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { createApp } from '../backend/server.mjs'

// Mini-program page JS handlers exercised through a deliberately small wx shim
// which forwards wx.request to the actual isolated local HTTP server.
// NOT WeChat DevTools, native rendering, QR camera, login, notification, or real-device evidence.
const require=createRequire(import.meta.url)
const root=fileURLToPath(new URL('../miniapp/',import.meta.url))
const routes=[],posts=[],modals=[],pending=new Set()
let app,pageDef,dropPath=null,failBefore=null,holdPath=null,releaseHold=null
let passed=0,failed=0,rows=[]
const srv=createApp({demo:true,dbPath:':memory:'})
const state=await new Promise((resolve,reject)=>{srv.server.once('error',reject);srv.server.listen(0,'127.0.0.1',()=>resolve(srv.server.address()))})
const origin='http://127.0.0.1:'+state.port
globalThis.App=d=>{app=d}
globalThis.Page=d=>{pageDef=d}
globalThis.getApp=()=>app
globalThis.wx={
  getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),
  hideShareMenu(){},stopPullDownRefresh(){},showModal(x){modals.push(x);x.complete?.()},
  navigateTo(x){routes.push(x.url)},reLaunch(x){routes.push(x.url)},navigateBack(){routes.push('back')},
  request(x){
    const path=new URL(x.url).pathname
    const p=(async()=>{
      try{
        const method=x.method||'GET'
        if(method==='POST')posts.push({path,body:x.data})
        if(failBefore===path){failBefore=null;x.fail({errMsg:'synthetic offline before send'});return}
        const res=await fetch(origin+path,{method,headers:x.header,body:x.data===undefined?undefined:JSON.stringify(x.data),signal:AbortSignal.timeout(5000)})
        const data=await res.json()
        if(holdPath===path){holdPath=null;await new Promise(r=>{releaseHold=r})}
        if(dropPath===path&&method==='POST'&&res.ok){dropPath=null;x.fail({errMsg:'synthetic lost receipt'})}
        else x.success({statusCode:res.status,data})
      }catch(e){x.fail({errMsg:String(e.message)})}
    })()
    pending.add(p);p.finally(()=>pending.delete(p))
  },
  scanCode(){throw Error('This shim cannot scan a real camera')}
}
function newPage(route){
  const p=join(root,route+'.js')
  delete require.cache[require.resolve(p)]
  pageDef=null;require(p)
  assert.ok(pageDef,route+' did not register a Page')
  return {...pageDef,data:structuredClone(pageDef.data),setData(value){Object.assign(this.data,value)}}
}
async function idle(){
  for(let k=0;k<30;k++){
    if(pending.size)await Promise.all([...pending])
    await new Promise(r=>setImmediate(r))
    if(!pending.size)return
  }
  throw Error('wx.request shim did not drain')
}
async function call(p,event,...args){assert.equal(typeof p[event],'function',event);await p[event](...args);await idle()}
const data=(d,v)=>({currentTarget:{dataset:d},detail:{value:v}})
async function run(id,detail,fn){try{await fn();passed++;rows.push({id,detail,state:'PASS'})}catch(e){failed++;rows.push({id,detail,state:'FAIL',error:e.message})}}
async function signIn(id){
  app.session.reset();const p=newPage('pages/entry/index');await call(p,'onLoad',{})
  assert.equal(p.data.demo,true);assert.ok(p.data.identities.some(x=>x.id===id));await call(p,'signIn',data({id}));assert.equal(app.session.snapshot().identity.id,id);return p
}
async function scan(code){const p=newPage('pages/scan/index');await call(p,'onLoad',{code});await call(p,'onShow');return p}
async function loadHome(){const p=newPage('pages/home/index');await call(p,'onLoad');await call(p,'onShow');return p}
let yardId,pointA,pointB,handId,mandateId,publicVersion,pointCode
const db=srv.db
async function pick(id,yard,role){
  await signIn(id)
  if(app.session.snapshot().context?.yardId!==yard||app.session.snapshot().context?.role!==role){
    const h=await loadHome();await call(h,'select',data({yard,role}))
  }
}
async function page(name,yard=yardId){
  const p=newPage('pages/'+name+'/index');await call(p,'onLoad',{yardId:yard});await call(p,'onShow');return p
}
async function edit(p,field,value){await call(p,'edit',data({field},value))}
async function transition(p,id,action){await call(p,'transition',data({id,action}))}
async function scanPage(code){const p=newPage('pages/scan/index');await call(p,'onLoad',{code});await call(p,'onShow');return p}
try{
 await run('S3-UI01','14个原生小程序页面文件、路径和事件绑定均存在',async()=>{
   const manifest=JSON.parse(readFileSync(join(root,'app.json'),'utf8'))
   const v=JSON.parse(readFileSync(join(root,'../package.json'),'utf8')).version
   const expected=['entry','home','scan','points','requests','request-edit','contact','today','request-detail','onboarding-create','onboarding','handover','mandates','public-intros'].map(x=>'pages/'+x+'/index')
   if(v.startsWith('0.2.'))assert.equal(manifest.pages.length,14)
   assert.ok(expected.every(x=>manifest.pages.includes(x)))
   for(const route of manifest.pages){
     for(const ext of ['js','json','wxml'])assert.ok(existsSync(join(root,route+'.'+ext)),route+'.'+ext)
     const p=newPage(route),wxml=readFileSync(join(root,route+'.wxml'),'utf8')
     for(const m of wxml.matchAll(/\b(?:bind|catch)\w+\s*=\s*["']([^"'{}]+)["']/g))assert.equal(typeof p[m[1]],'function',route+' missing '+m[1])
   }
 })
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('S3-UI02','全局演示管家建院，丢失回执同号重试仅一院；显式打开接手页',async()=>{
   await signIn('demo-manager');const p=newPage('pages/onboarding-create/index')
   await call(p,'onLoad',{});await call(p,'onShow')
   assert.equal(p.data.demo,true)
   const i=p.data.owners.findIndex(x=>x.id==='demo-owner');assert.ok(i>=0)
   assert.ok(!p.data.owners.some(x=>x.id==='demo-manager'))
   await edit(p,'name','QA 合成小程序新院');await call(p,'selectOwner',data({},String(i)))
   dropPath='/api/onboarding';await call(p,'submit')
   assert.equal(p.data.created,null);assert.equal(p.data.pending,true)
   const n=db.prepare("SELECT count(*) AS n FROM yards WHERE name='QA 合成小程序新院'").get().n;assert.equal(n,1)
   const original=posts.at(-1).body.clientRequestId
   await call(p,'retry');assert.equal(posts.at(-1).body.clientRequestId,original)
   assert.ok(p.data.created);yardId=p.data.created.id
   assert.equal(db.prepare("SELECT count(*) AS n FROM yards WHERE name='QA 合成小程序新院'").get().n,1)
   await call(p,'openYard');assert.equal(app.session.snapshot().context.yardId,yardId);assert.equal(app.session.snapshot().context.role,'manager')
   assert.match(routes.at(-1),/pages\/onboarding\/index\?yardId=/)
 })
 await run('S3-UI03','接手草稿建立分区两个不同点位且无随机码/启用；跨院路由被阻止',async()=>{
   const p=await page('onboarding');assert.equal(p.data.canActivate,false);assert.equal(p.data.canEdit,true)
   await edit(p,'zoneName','合成分区');await call(p,'addZone');assert.equal(p.data.zones.length,1)
   for(const [name,type,code] of [['QA 私有花架','garden','P1'],['QA 受限门锁','lock','P2']]){
     await call(p,'chooseZone',data({},'0'));await edit(p,'pointName',name);await edit(p,'pointType',type);await edit(p,'pointShortNo',code);await call(p,'addPoint')
   }
   assert.equal(p.data.points.length,2)
   pointA=p.data.points.find(x=>x.shortNo==='P1');pointB=p.data.points.find(x=>x.shortNo==='P2')
   assert.equal(p.data.canActivate,false)
   const n=posts.length;await call(p,'activate');assert.equal(posts.length,n)
   const wrong=await page('onboarding','yard-b');assert.equal(wrong.data.blocked,true);assert.equal(wrong.data.onboarding,null)
 })
 await run('S3-UI04','交接现状不预选正常；旧损与未检各填原因，形成待确认版',async()=>{
   const p=await page('handover');assert.equal(p.data.canEdit,true);assert.equal(p.data.items.length,2)
   assert.ok(p.data.items.every(x=>x.kind===''))
   const n=posts.length;await call(p,'create');assert.equal(posts.length,n)
   await call(p,'mark',data({id:pointA.id,kind:'existing-damage'}));await call(p,'note',data({id:pointA.id},'QA 合成接手前旧损'))
   await call(p,'declaration',data({value:'listed'}));await call(p,'addCustody')
   for(const [field,value] of Object.entries({pointId:0,kind:0,reference:'KEY-1',custodianId:0,status:'verified',amount:'0'}))await call(p,'custodyEdit',data({index:0,field,value},value))
   await call(p,'mark',data({id:pointB.id,kind:'not-inspected'}));await call(p,'note',data({id:pointB.id},'QA 当次未检查原因'))
   await call(p,'create');assert.equal(p.data.versions[0].state,'draft');handId=p.data.versions[0].id
   await transition(p,handId,'submit');assert.equal(p.data.versions[0].state,'submitted')
   assert.ok(!p.data.versions[0].canDecide)
   const n2=posts.length;await transition(p,handId,'confirm');assert.equal(posts.length,n2)
 })
 await run('S3-UI05','指定业主单独确认交接，不自动授权、不能启用或复写委托',async()=>{
   await pick('demo-owner',yardId,'owner')
   const p=await page('handover');assert.equal(p.data.canConfirm,true);assert.ok(p.data.versions[0].canDecide)
   assert.equal(p.data.versions[0].custody[0].amount,'0');assert.ok(p.data.versions[0].custody[0].custodianName)
   await transition(p,handId,'confirm');assert.equal(p.data.versions[0].state,'confirmed')
   assert.ok(p.data.versions[0].items.some(x=>x.kind==='not-inspected'))
   const o=await page('onboarding');assert.equal(o.data.onboarding.authorizationEffective,false);assert.equal(o.data.canActivate,false)
   const m=await page('mandates');assert.equal(m.data.versions.length,0)
 })
 await run('F-UI01','指定星期保留原文，双方各自核对，业主无需勾选即可退回',async()=>{
   await pick('demo-manager',yardId,'manager')
   const p=await page('mandates')
   await call(p,'chooseDate',data({field:'effectiveFrom'},'2020-01-01'));await call(p,'chooseDate',data({field:'effectiveTo'},'2099-01-01'))
   for(const [point,frequency] of [[pointA,'每周三'],[pointB,'共2次']]){
     await call(p,'choosePoint',data({},String(p.data.points.findIndex(x=>x.id===point.id))))
     await edit(p,'serviceCode','clean');await edit(p,'scopeDescription','QA 合成清洁');await call(p,'choosePrice',data({id:'included'}))
     await edit(p,'frequency',frequency);await edit(p,'feeYuan','0');await call(p,'chooseAccept',data({id:'owner'}));await call(p,'add')
   }
   await call(p,'create')
   const v=p.data.versions[0],id=v.id
   assert.equal(v.needsArchive,true);assert.equal(v.acknowledged,false)
   assert.match(v.items.find(x=>x.pointId===pointA.id).reviewText,/频次无法识别/)
   assert.match(v.items.find(x=>x.pointId===pointB.id).reviewText,/不可排期.*共2次/)
   const n=posts.length;await transition(p,id,'submit');assert.equal(posts.length,n)
   await call(p,'archive',data({id},['archive']));await transition(p,id,'submit')
   assert.equal(p.data.versions[0].state,'submitted')
   await pick('demo-owner',yardId,'owner')
   const o=await page('mandates'),before=posts.length
   assert.equal(o.data.versions[0].acknowledged,false)
   assert.equal(o.data.versions[0].items.find(x=>x.pointId===pointA.id).frequency,'每周三')
   await transition(o,id,'confirm');assert.equal(posts.length,before)
   await call(o,'reason',data({id},'请核实星期'));await transition(o,id,'return')
   assert.equal(o.data.versions[0].state,'returned')
 })
 await run('WD-UI','指定星期双方独立勾选同一新版本',async()=>{
   await pick('demo-manager',yardId,'manager')
   const p=await page('mandates')
   await call(p,'chooseDate',data({field:'effectiveFrom'},'2020-01-01'));await call(p,'chooseDate',data({field:'effectiveTo'},'2099-01-01'))
   for(const [point,frequency] of [[pointA,'每周三'],[pointB,'共2次']]){
     await call(p,'choosePoint',data({},String(p.data.points.findIndex(x=>x.id===point.id))))
     await edit(p,'serviceCode','clean');await edit(p,'scopeDescription','QA 合成清洁');await call(p,'choosePrice',data({id:'included'}))
     await edit(p,'frequency',frequency);await edit(p,'feeYuan','0');await call(p,'chooseAccept',data({id:'owner'}));await call(p,'add')
   }
   await call(p,'createWeekday')
   const {id,weekdayDigest}=p.data.versions[0]
   assert.match(weekdayDigest,/^[a-f0-9]{64}$/)
   for(const [view,action] of [[p,'submit'],[null,'confirm']]){
     if(!view)await pick('demo-owner',yardId,'owner')
     const v=view||await page('mandates'),n=posts.length
     assert.equal(v.data.versions[0].weekdayDigest,weekdayDigest)
     assert.equal(v.data.versions[0].weekdayAck,false)
     await transition(v,id,action);assert.equal(posts.length,n)
     await call(v,'weekdayChange',data({id},['weekday']));await transition(v,id,action)
     assert.equal(v.data.versions[0].state,view?'submitted':'confirmed')
   }
 })
 await run('S3-UI06','管家从委托页逐点登记套餐/不委托，金额元转分；提交后需业主确认',async()=>{
   await pick('demo-manager',yardId,'manager')
   const p=await page('mandates')
   await call(p,'chooseDate',data({field:'effectiveFrom'},'2020-01-01'));await call(p,'chooseDate',data({field:'effectiveTo'},'2099-01-01'))
   for(const [point,service,pricing,fee,frequency] of [[pointA,'garden','included','120.35','每周一次'],[pointB,'security','excluded','0','']]){
     const idx=p.data.points.findIndex(x=>x.id===point.id);assert.ok(idx>=0);await call(p,'choosePoint',data({},String(idx)))
     await edit(p,'serviceCode',service);await edit(p,'scopeDescription','QA 合成委托边界');await call(p,'choosePrice',data({id:pricing}))
     if(frequency)await edit(p,'frequency',frequency)
     await edit(p,'feeYuan',fee);await call(p,'chooseAccept',data({id:'owner'}));await call(p,'add')
   }
   assert.equal(p.data.rows.length,2);assert.equal(p.data.rows.find(x=>x.pointId===pointA.id).feeLimitMinor,12035)
   await call(p,'create');assert.equal(p.data.versions[0].state,'draft');mandateId=p.data.versions[0].id
   await transition(p,mandateId,'submit');assert.equal(p.data.versions[0].state,'submitted');assert.equal(p.data.versions[0].canDecide,false)
 })
 await run('S3-UI07','业主确认委托后独立等待管家启用；管家启用才有真实随机入口',async()=>{
   await pick('demo-owner',yardId,'owner');let p=await page('mandates');await transition(p,mandateId,'confirm');assert.equal(p.data.versions[0].state,'confirmed')
   let o=await page('onboarding');assert.equal(o.data.onboarding.status,'ready');assert.equal(o.data.onboarding.authorizationEffective,false);assert.equal(o.data.canActivate,false)
   await pick('demo-manager',yardId,'manager');o=await page('onboarding');assert.equal(o.data.canActivate,true)
   await call(o,'activate');assert.equal(o.data.onboarding.status,'active');assert.equal(o.data.onboarding.authorizationEffective,true);assert.equal(o.data.canEdit,false)
   pointCode=db.prepare('SELECT code FROM scan_codes WHERE point_id=? AND active=1').get(pointA.id).code
   assert.match(pointCode,/^[A-Za-z0-9_-]{20}$/)
 })
 await run('S3-UI08','管家可以拟稿预览但不能发布；公开默认关闭，游客无私有名',async()=>{
   let p=await page('public-intros');assert.equal(p.data.canDraft,true);assert.equal(p.data.canPublish,false);assert.equal(p.data.publicEnabled,false)
   const idx=p.data.targets.findIndex(x=>x.id===pointA.id);assert.ok(idx>=0)
   await call(p,'chooseTarget',data({},String(idx)));await edit(p,'title','QA 独立公开花架');await edit(p,'summary','QA 独立公开介绍');await call(p,'save')
   publicVersion=p.data.versions.find(x=>x.pointId===pointA.id).id
   await call(p,'preview',data({id:publicVersion}));assert.ok(p.data.preview)
   const n=posts.length;await call(p,'publish');assert.equal(posts.length,n)
   app.session.reset();const anon=await scanPage(pointCode);assert.equal(anon.data.result,null)
 })
 await run('S3-UI09','业主全院开启、本人成稿预览及明确隐私确认后发布；同码显示公开和私有不同名',async()=>{
   await pick('demo-owner',yardId,'owner');const p=await page('public-intros')
   assert.equal(p.data.canPublish,true);await call(p,'settings',data({},['setting']));await call(p,'settingsToggle');assert.equal(p.data.publicEnabled,true)
   await call(p,'preview',data({id:publicVersion}));assert.equal(p.data.preview.id,publicVersion);assert.equal(p.data.privacyConfirmed,false)
   const n=posts.length;await call(p,'publish');assert.equal(posts.length,n)
   await call(p,'privacy',data({},['privacy']));await call(p,'publish');assert.equal(p.data.versions.find(v=>v.id===publicVersion).state,'published')
   const privatePoint=await scanPage(pointCode);assert.equal(privatePoint.data.result.point.name,'QA 私有花架')
   app.session.reset();const anon=await scanPage(pointCode);assert.equal(anon.data.result.title,'QA 独立公开花架');assert.equal(anon.data.result.visibility,'public');assert.equal(anon.data.result.point,undefined)
 })
 await run('S3-UI10','业主关闭全院并重开不复活历史公开；原关联点位仍私有可查',async()=>{
   await pick('demo-owner',yardId,'owner');let p=await page('public-intros')
   await call(p,'settings',data({},['setting']));await call(p,'settingsToggle');assert.equal(p.data.publicEnabled,false)
   assert.ok(p.data.versions.every(v=>v.state!=='published'))
   await call(p,'settings',data({},['setting']));await call(p,'settingsToggle');assert.equal(p.data.publicEnabled,true)
   const priv=await scanPage(pointCode);assert.equal(priv.data.result.visibility,'private');assert.equal(priv.data.result.point.id,pointA.id)
   app.session.reset();const anon=await scanPage(pointCode);assert.equal(anon.data.result,null)
 })
 await run('S3-UI12','未开始接手的旧合成院，已授权业主仍能关闭公开并阻止历史复活',async()=>{
   await pick('demo-owner','yard-a','owner')
   const code=db.prepare("SELECT code FROM scan_codes WHERE yard_id='yard-a' AND point_id IS NULL AND active=1").get().code
   const p=await page('public-intros','yard-a');assert.equal(p.data.publicEnabled,true)
   await call(p,'settings',data({},['setting']));await call(p,'settingsToggle');assert.equal(p.data.publicEnabled,false)
   await call(p,'settings',data({},['setting']));await call(p,'settingsToggle');assert.equal(p.data.publicEnabled,true)
   app.session.reset();const anon=await scanPage(code);assert.equal(anon.data.result,null)
 })
 await run('S3-UI11','接手页跨院或身份变化的迟到响应不能展示旧院或继续写入',async()=>{
   await pick('demo-manager',yardId,'manager');const p=newPage('pages/onboarding/index')
   await call(p,'onLoad',{yardId});holdPath='/api/onboarding';p.onShow()
   for(let i=0;i<60&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
   assert.ok(releaseHold);app.session.select('yard-b','manager');p.onHide();releaseHold();releaseHold=null;await idle()
   assert.equal(p.data.onboarding,null);assert.equal(p.data.points.length,0)
   const n=posts.length;await call(p,'activate');assert.equal(posts.length,n)
 })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{if(releaseHold)releaseHold();await idle();await srv.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'Node wx shim → actual isolated HTTP backend',nativeWeChatVerified:false}}))
if(failed)process.exitCode=1
