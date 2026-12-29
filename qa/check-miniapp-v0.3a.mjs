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
const db=srv.db
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10)
const dates=[day(14),day(21),day(28)],moved=day(35)
let yardId,point,oldLabel,newLabel,config,planId,taskIds,oldCode
async function page(name,yard=yardId){
 const p=newPage('pages/'+name+'/index');await call(p,'onLoad',{yardId:yard});await call(p,'onShow');return p
}
async function edit(p,field,value){await call(p,'edit',data({field},value))}
async function pick(id,role='manager',yard=yardId){
 await signIn(id)
 if(app.session.snapshot().context?.yardId!==yard||app.session.snapshot().context?.role!==role){
  const h=await loadHome();await call(h,'select',data({yard,role}))
 }
}
const direct=async(path,s,role,yard,body)=>{
 const headers={Authorization:'Bearer '+s.token,'X-Role':role}
 if(yard)headers['X-Yard-Id']=yard
 if(body!==undefined)headers['Content-Type']='application/json'
 const method=body===undefined?'GET':'POST'
 const r=await fetch(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify({clientRequestId:'qa-ui-'+crypto.randomUUID(),...body})})
 const d=await r.json();assert.ok(r.ok,JSON.stringify(d));return d
}
try{
 await run('S4-UI01','新增配置、标签和计划页路由与原生事件绑定完整',async()=>{
  const mf=JSON.parse(readFileSync(join(root,'app.json'),'utf8'));assert.ok(mf.pages.length>=17)
  for(const name of ['service-config','labels','plans'])assert.ok(mf.pages.includes('pages/'+name+'/index'))
  for(const route of mf.pages){
   for(const ext of ['js','json','wxml'])assert.ok(existsSync(join(root,route+'.'+ext)),route+'.'+ext)
   const p=newPage(route),wxml=readFileSync(join(root,route+'.wxml'),'utf8')
   for(const m of wxml.matchAll(/\b(?:bind|catch)\w+\s*=\s*["']([^"'{}]+)["']/g))assert.equal(typeof p[m[1]],'function',route+' missing '+m[1])
  }
 })
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('S4-UI02','通过实际 HTTP 生成有效已确认委托与实体点位合成前提',async()=>{
   await signIn('demo-manager');const manager=app.session.snapshot()
   await signIn('demo-owner');const owner=app.session.snapshot()
   const a=await direct('/api/onboarding',manager,'manager',null,{name:'QA 计划页面院',ownerId:'demo-owner'});yardId=a.yard.id
   const z=(await direct('/api/zones',manager,'manager',yardId,{name:'QA 计划分区'})).zone
   point=(await direct('/api/points',manager,'manager',yardId,{zoneId:z.id,name:'QA 页面点位',type:'garden',shortNo:'P-1'})).point
   const h=(await direct('/api/handover',manager,'manager',yardId,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:point.id,kind:'normal',note:''}]})).version
   await direct('/api/handover/'+h.id+'/submit',manager,'manager',yardId,{expectedContentRevision:1})
   await direct('/api/handover/'+h.id+'/confirm',owner,'owner',yardId,{expectedContentRevision:1})
   const m=(await direct('/api/mandates',manager,'manager',yardId,{effectiveFrom:day(-10),effectiveTo:day(200),items:[
    {pointId:point.id,serviceCode:'weekly-inspection',scopeDescription:'QA 包含观察',pricingKind:'included',frequency:'每周一次',feeLimitMinor:100,acceptanceMode:'manager'},
    {pointId:point.id,serviceCode:'extra',scopeDescription:'QA 另报',pricingKind:'quoted',frequency:'每周一次',feeLimitMinor:100,acceptanceMode:'owner'}
   ]})).version
   await direct('/api/mandates/'+m.id+'/submit',manager,'manager',yardId,{})
   await direct('/api/mandates/'+m.id+'/confirm',owner,'owner',yardId,{})
   const a2=await direct('/api/onboarding/activate',manager,'manager',yardId,{});assert.equal(a2.onboarding.authorizationEffective,true)
   await pick('demo-manager')
 })
 await run('S4-UI03','配置页只允许套餐项、显式规则及负责人并确认后实际保存',async()=>{
   const p=await page('service-config')
   assert.ok(p.data.eligible.some(x=>x.serviceCode==='weekly-inspection'&&x.planningEligible))
   assert.ok(p.data.eligible.some(x=>x.serviceCode==='extra'&&!x.planningEligible))
   const i=p.data.eligible.findIndex(x=>x.serviceCode==='weekly-inspection');await call(p,'chooseService',data({},String(i)))
   await call(p,'chooseTemplate',data({},'0'));await call(p,'choosePhoto',data({id:'required-on-abnormal'}))
   await call(p,'chooseManager',data({},String(p.data.managers.findIndex(x=>x.id==='demo-manager'))))
   const count=posts.length;await call(p,'save');assert.equal(posts.length,count)
   await call(p,'confirm',data({},['yes']));await call(p,'save')
   assert.equal(p.data.configs.length,1);config=p.data.configs[0]
   assert.equal(config.pointId,point.id);assert.equal(config.enabled,true)
 })
 await run('S4-UI04','标签页仅本地入口，错误字符串不能核对；显式位置不符停旧再换发',async()=>{
   let p=await page('labels');oldLabel=p.data.labels.find(x=>x.pointId===point.id);assert.equal(oldLabel.state,'pending-check');oldCode=oldLabel.code
   await call(p,'select',data({id:oldLabel.id}));await call(p,'action',data({action:'verify'}));await edit(p,'scannedCode','00000000000000000000');await call(p,'confirm',data({},['yes']))
   const n=posts.length;await call(p,'submit');assert.equal(posts.length,n);assert.ok(p.data.error)
   await edit(p,'scannedCode',oldLabel.code);await call(p,'confirm',data({},['yes']));await call(p,'submit')
   oldLabel=p.data.labels.find(x=>x.pointId===point.id);assert.equal(oldLabel.state,'demo-verified');assert.equal(oldLabel.physicalVerification,false)
   await call(p,'select',data({id:oldLabel.id}));await call(p,'action',data({action:'mismatch'}));await edit(p,'reason','QA 合成错贴');await call(p,'confirm',data({},['yes']));await call(p,'submit')
   oldLabel=p.data.labels.find(x=>x.pointId===point.id);assert.equal(oldLabel.state,'mismatch');assert.equal(oldLabel.active,false)
   await call(p,'select',data({id:oldLabel.id}));await call(p,'action',data({action:'reissue'}));await edit(p,'reason','QA 换发');await call(p,'confirm',data({},['yes']));await call(p,'submit')
   newLabel=p.data.labels.find(x=>x.pointId===point.id&&x.active)
   assert.ok(newLabel);assert.notEqual(newLabel.code,oldCode);assert.equal(newLabel.state,'pending-check')
   const old=p.data.labels.find(x=>x.code===oldCode);assert.equal(old.state,'reissued')
   const s=newPage('pages/scan/index');await call(s,'onLoad',{code:oldCode});await call(s,'onShow');assert.equal(s.data.result,null)
 })
 await run('S4-UI05','手选三日期、服务端预览零任务、确认发布唯一三项真实 scheduled',async()=>{
   const p=await page('plans');const i=p.data.configs.findIndex(x=>x.id===config.id);assert.ok(i>=0)
   await call(p,'chooseConfig',data({},String(i)))
   for(const d of dates){await call(p,'chooseDate',data({},d));await call(p,'addDate')}
   await call(p,'chooseTime',data({},'10:30'));await call(p,'previewPlan')
   assert.equal(p.data.preview.newCount,3);assert.equal(p.data.preview.conflicts.length,0);assert.equal(db.prepare('SELECT count(*) AS n FROM task_occurrences WHERE yard_id=?').get(yardId).n,0)
   const n=posts.length;await call(p,'publish');assert.equal(posts.length,n)
   await call(p,'confirmPreview',data({},['yes']));await call(p,'publish')
   assert.equal(p.data.occurrences.length,3);assert.ok(p.data.occurrences.every(x=>x.state==='scheduled'))
   planId=p.data.plans.find(x=>x.configId===config.id).id;taskIds=p.data.occurrences.map(x=>x.id)
 })
 await run('S4-UI06','重复预览显示已有，无法按原页面新建重复任务',async()=>{
   const p=await page('plans');await call(p,'chooseConfig',data({},'0'))
   for(const d of dates){await call(p,'chooseDate',data({},d));await call(p,'addDate')}
   await call(p,'chooseTime',data({},'10:30'));await call(p,'previewPlan')
   assert.equal(p.data.preview.newCount,0);assert.equal(p.data.preview.existingCount,3)
   await call(p,'confirmPreview',data({},['yes']))
   const n=posts.length;await call(p,'publish');assert.equal(posts.length,n)
   assert.equal(db.prepare('SELECT count(*) AS n FROM task_occurrences WHERE yard_id=?').get(yardId).n,3)
 })
 await run('S4-UI07','改单次明确版本和原因，仅该任务日期变更，历史 origin 不变',async()=>{
   const p=await page('plans');const old=p.data.occurrences[0],before=p.data.occurrences.slice()
   await call(p,'changeTask',data({id:old.id}));await call(p,'changeDate',data({},moved));await call(p,'changeTime',data({},'14:30'));await edit(p,'reason','QA 单次改期')
   await call(p,'confirmChange',data({},['yes']));await call(p,'submitChange')
   const r=p.data.occurrences.find(x=>x.id===old.id);assert.equal(r.date,moved);assert.equal(r.originSlot,old.originSlot);assert.equal(r.version,old.version+1)
   for(const x of before.filter(x=>x.id!==old.id))assert.equal(p.data.occurrences.find(t=>t.id===x.id).slot,x.slot)
 })
 await run('S4-UI08','暂停/恢复展示服务端 affected/retained，提交精确令牌，不生成任务、不称完成',async()=>{
   const p=await page('plans')
   await call(p,'changePlan',data({id:planId,action:'pause'}));assert.equal(p.data.editing.affected.length,3)
   await edit(p,'reason','QA 暂停');await call(p,'confirmChange',data({},['yes']));await call(p,'submitChange')
   assert.equal(p.data.occurrences.filter(x=>x.state==='paused').length,3)
   await call(p,'changePlan',data({id:planId,action:'resume'}));assert.equal(p.data.editing.affected.length,3)
   await edit(p,'reason','QA 恢复');await call(p,'confirmChange',data({},['yes']));await call(p,'submitChange')
   assert.equal(p.data.occurrences.filter(x=>x.state==='scheduled').length,3)
   assert.deepEqual(new Set(p.data.occurrences.map(x=>x.id)),new Set(taskIds))
 })
 await run('S4-UI10','扫码发起真实记录但回执丢失；原码随后停用，按原编号核验历史且不增记录',async()=>{
   await pick('demo-owner','owner')
   const scan=newPage('pages/scan/index');await call(scan,'onLoad',{code:newLabel.code});await call(scan,'onShow');assert.equal(scan.data.result.point.id,point.id)
   await call(scan,'request');const URL1=new URL(routes.at(-1),'https://local.invalid')
   assert.equal(URL1.searchParams.get('source'),'scan');assert.equal(URL1.searchParams.get('scanCode'),newLabel.code)
   const route=Object.fromEntries(URL1.searchParams)
   const form=newPage('pages/request-edit/index');await call(form,'onLoad',route);assert.match(form.data.sourceText,/扫码/)
   await edit(form,'title','QA 扫码原请求回执丢失');dropPath='/api/requests';await call(form,'submit')
   assert.equal(form.data.pending,true);assert.equal(form.data.receipt,null);assert.equal(db.prepare('SELECT count(*) AS n FROM requests WHERE yard_id=?').get(yardId).n,1)
   const original=posts.at(-1).body.clientRequestId;assert.equal(posts.at(-1).body.scanCode,newLabel.code)
   const m=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})}).then(r=>r.json())
   await direct('/api/labels/'+newLabel.id+'/disable',m,'manager',yardId,{reason:'QA 旧入口停止'})
   const reopened=newPage('pages/request-edit/index');await call(reopened,'onLoad',route)
   assert.equal(reopened.data.scanInvalid,true);assert.equal(reopened.data.pending,true);assert.equal(reopened.data.blocked,false)
   await call(reopened,'submit')
   assert.equal(posts.at(-1).body.clientRequestId,original);assert.equal(posts.at(-1).body.scanCode,newLabel.code);assert.ok(reopened.data.receipt)
   assert.equal(db.prepare('SELECT count(*) AS n FROM requests WHERE yard_id=?').get(yardId).n,1)
 })
 await run('S4-UI11','表单打开后码停用，原来源拒新写；明确手工定位另一路径且不继承草稿',async()=>{
   const m=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})}).then(r=>r.json())
   const newer=(await direct('/api/labels/'+newLabel.id+'/reissue',m,'manager',yardId,{reason:'QA 给新入口'})).label
   const scan=newPage('pages/scan/index');await call(scan,'onLoad',{code:newer.code});await call(scan,'onShow');await call(scan,'request')
   const route=Object.fromEntries(new URL(routes.at(-1),'https://local.invalid').searchParams)
   const form=newPage('pages/request-edit/index');await call(form,'onLoad',route);await edit(form,'title','QA 已停码未写入')
   await direct('/api/labels/'+newer.id+'/mismatch',m,'manager',yardId,{reason:'QA 开表单后发现错贴'})
   await call(form,'submit');assert.equal(form.data.receipt,null);assert.equal(form.data.blocked,true);assert.match(form.data.error,/拒绝新写入/)
   assert.equal(posts.at(-1).body.scanCode,newer.code);assert.equal(db.prepare('SELECT count(*) AS n FROM requests WHERE yard_id=?').get(yardId).n,1)
   const points=newPage('pages/points/index');await call(points,'onLoad');await call(points,'onShow')
   await call(points,'manualRequest',data({id:point.id}))
   const manual=Object.fromEntries(new URL(routes.at(-1),'https://local.invalid').searchParams);assert.equal(manual.source,'manual');assert.equal(manual.scanCode,undefined)
   const separate=newPage('pages/request-edit/index');await call(separate,'onLoad',manual);assert.equal(separate.data.title,'');assert.match(separate.data.sourceText,/手工/)
   await edit(separate,'title','QA 明确手工地点');await call(separate,'submit');assert.ok(separate.data.receipt);assert.equal(posts.at(-1).body.scanCode,undefined)
   assert.equal(db.prepare('SELECT count(*) AS n FROM requests WHERE yard_id=?').get(yardId).n,2)
 })
 await run('S4-UI12','业主本院未来计划只读展示真实点位/日期，暂停明确且外院无该计划',async()=>{
   await pick('demo-owner','owner')
   let h=await loadHome();assert.equal(h.data.planCount,3);assert.deepEqual(new Set(h.data.planItems.map(x=>x.id)),new Set(taskIds))
   assert.ok(h.data.planItems.every(x=>x.pointName==='QA 页面点位'&&x.statusText.includes('安排')))
   const n=routes.length;await call(h,'planning',data({page:'plans'}));assert.equal(routes.length,n)
   const m=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})}).then(r=>r.json())
   const pre=await direct('/api/plans/'+planId+'/pause-preview',m,'manager',yardId)
   await direct('/api/plans/'+planId+'/pause',m,'manager',yardId,{reason:'QA 业主只读暂停',previewToken:pre.previewToken})
   h=await loadHome();assert.equal(h.data.planCount,0);assert.equal(h.data.planItems.length,0);assert.equal(h.data.planPausedCount,3)
   const resume=await direct('/api/plans/'+planId+'/resume-preview',m,'manager',yardId)
   await direct('/api/plans/'+planId+'/resume',m,'manager',yardId,{reason:'QA 恢复',previewToken:resume.previewToken})
   await pick('demo-owner-other','owner','yard-b');h=await loadHome();assert.equal(h.data.planCount,0);assert.equal(h.data.planItems.length,0)
 })
 await run('S4-UI13','管家计划原逾期任务仍显示、明确标已逾期且不能改写过去事实',async()=>{
   await pick('demo-manager')
   db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(day(-1)+'T08:00',taskIds[0])
   const p=await page('plans');const row=p.data.occurrences.find(x=>x.id===taskIds[0]);assert.ok(row);assert.equal(row.overdue,true);assert.match(row.statusText,/已逾期/);assert.equal(row.canReschedule,false)
   const n=posts.length;await call(p,'changeTask',data({id:row.id}));assert.equal(p.data.editing,null);assert.equal(posts.length,n)
 })
 await run('S4-UI09','计划页切换院落后迟到结果被丢弃，禁止旧表写',async()=>{
   await pick('demo-manager')
   const p=newPage('pages/plans/index');await call(p,'onLoad',{yardId});holdPath='/api/plans';p.onShow()
   for(let i=0;i<80&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
   assert.ok(releaseHold);app.session.select('yard-b','manager');p.onHide();releaseHold();releaseHold=null;await idle()
   assert.equal(p.data.plans.length,0);assert.equal(p.data.occurrences.length,0)
   const n=posts.length;await call(p,'publish');assert.equal(posts.length,n)
 })
 await run('TH-UI','计划页原责任人和替补各自明确确认，仅一项改变',async()=>{
  await pick('demo-manager')
  db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(yardId)
  const request=(path,body)=>direct(path,app.session.snapshot(),'manager',yardId,body)
  const preview=(await request('/api/plans/preview',{configId:config.id,dates:[day(85)],time:'09:00',backupId:'demo-dual'})).preview
  const {id}=(await request('/api/plans/'+preview.id+'/publish',{})).occurrences[0]
  for(const action of ['offer','accept']){
   if(action==='accept')await pick('demo-dual')
   const p=await page('plans'),row=()=>p.data.occurrences.find(x=>x.id===id)
   assert.equal(row().assigneeId,'demo-manager');assert.ok(row().handoff.actions.includes(action))
   const n=posts.length
   await call(p,'transfer',data({id,action}));await edit(p,'reason','QA 单项交接')
   await call(p,'submitChange');assert.equal(posts.length,n)
   dropPath='/api/tasks/'+id+'/handoff'
   await call(p,'confirmChange',data({},['yes']));await call(p,'submitChange')
   assert.equal(p.data.pending,true)
   await call(p,'retry')
   assert.deepEqual(posts[n],posts[n+1]);assert.equal(posts.length,n+2)
   assert.equal(row().handoff.state,action==='offer'?'pending':'accept')
   assert.equal(row().assigneeId,action==='offer'?'demo-manager':'demo-dual')
   p.onHide();assert.equal(p.data.occurrences.length,0)
  }
 })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{if(releaseHold)releaseHold();await idle();await srv.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'Node wx shim → actual isolated HTTP backend',nativeWeChatVerified:false}}))
if(failed)process.exitCode=1
