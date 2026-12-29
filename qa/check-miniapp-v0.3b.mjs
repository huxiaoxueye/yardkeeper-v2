import {enabled,supported} from './private-preview.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {deflateSync} from 'node:zlib'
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
const sha=x=>createHash('sha256').update(x).digest('hex')
function png(){
 const crc=x=>{let c=0xffffffff;for(const b of x){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0)}return (c^0xffffffff)>>>0}
 const chunk=(type,data)=>{const h=Buffer.alloc(4),tail=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]);h.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([h,body,tail])}
 const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(2,4);header[8]=8;header[9]=2
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,1,2,3,4,5,6,0,7,8,9,10,11,12]))),chunk('IEND',Buffer.alloc(0))])
}
const bytes=png(),digest=sha(bytes)

let rejectCamera=false
const captureCalls=[],privateFiles=new Map()
globalThis.wx={
  getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),
  chooseMedia(o){captureCalls.push({sourceType:o.sourceType,count:o.count});if(rejectCamera){rejectCamera=false;o.fail({errMsg:'synthetic denied camera'})}else o.success({tempFiles:[{tempFilePath:'qa-generated.png',size:bytes.length}]})},
  env:{USER_DATA_PATH:'/synthetic-qa-private'},
  getFileSystemManager:()=>({stat(o){o.success({stats:{size:bytes.length}})},readFile(o){o.success({data:Uint8Array.from(bytes).buffer})},writeFile(o){privateFiles.set(o.filePath,Buffer.from(o.data));o.success()},unlink(o){privateFiles.delete(o.filePath);o.success()},readdir(o){o.success({files:[...privateFiles.keys()].map(x=>x.split('/').at(-1))})}}),
  arrayBufferToBase64:a=>Buffer.from(a).toString('base64'),
  hideShareMenu(){},stopPullDownRefresh(){},showModal(x){modals.push(x);x.complete?.()},
  navigateTo(x){routes.push(x.url)},reLaunch(x){routes.push(x.url)},navigateBack(){routes.push('back')},
  request(x){
    const requested=new URL(x.url),path=requested.pathname
    const p=(async()=>{
      try{
        const method=x.method||'GET'
        if(method==='POST')posts.push({path,body:x.data})
        if(failBefore===path){failBefore=null;x.fail({errMsg:'synthetic offline before send'});return}
        const res=await fetch(origin+path+requested.search,{method,headers:x.header,body:x.data===undefined?undefined:JSON.stringify(x.data),signal:AbortSignal.timeout(5000)})
        const data=x.responseType==='arraybuffer'?await res.arrayBuffer():await res.json()
        if(holdPath===path){holdPath=null;await new Promise(r=>{releaseHold=r})}
        if(dropPath===path&&method==='POST'&&res.ok){dropPath=null;x.fail({errMsg:'synthetic lost receipt'})}
        else x.success({statusCode:res.status,data,header:Object.fromEntries(res.headers.entries())})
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
const day=(n=0)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+n*86400000))
let yardId,pA,pB,pC,pD,taskA,taskB,taskC,codeA,codeC,firstObs,issueId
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
 const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify({clientRequestId:'qa-ui-'+crypto.randomUUID(),...body})})
 const d=await r.json();assert.ok(r.ok,JSON.stringify(d));return d
}
async function inspection(p,source='manual',scanCode=undefined){
 const page=newPage('pages/inspection/index')
 await call(page,'onLoad',{yardId,pointId:p.id,source,...(scanCode?{scanCode}:{})});await call(page,'onShow');return page
}
const set=(p,field,value)=>call(p,'edit',data({field},value))
const selectService=(p,s)=>call(p,'chooseService',data({},String(p.data.configs.findIndex(c=>c.serviceCode===s)+1)))
const choice=(p,id)=>call(p,'chooseResult',data({id}))
const taskRow=id=>db.prepare('SELECT * FROM task_occurrences WHERE id=?').get(id)
const count=(table)=>db.prepare('SELECT count(*) AS n FROM '+table+' WHERE yard_id=?').get(yardId).n
try{
 await run('S4B-UI01','新检查页及既有原生页面文件/事件绑定有效',async()=>{
  const manifest=JSON.parse(readFileSync(join(root,'app.json'),'utf8'));assert.ok(manifest.pages.includes('pages/inspection/index'))
  for(const route of manifest.pages){const p=newPage(route);for(const ext of ['js','json','wxml'])assert.ok(existsSync(join(root,route+'.'+ext)))
   const wxml=readFileSync(join(root,route+'.wxml'),'utf8')
   for(const m of wxml.matchAll(/\b(?:bind|catch)\w+\s*=\s*["']([^"'{}]+)["']/g))assert.equal(typeof p[m[1]],'function',route+' missing '+m[1])
  }
 })
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('S4B-UI02','实际 HTTP 建院、确认委托、启用、配置及发布现场任务作为隔离夹具',async()=>{
  await signIn('demo-manager');const manager=app.session.snapshot()
  await signIn('demo-owner');const owner=app.session.snapshot()
  yardId=(await direct('/api/onboarding',manager,'manager',null,{name:'QA 现场页合成院',ownerId:'demo-owner'})).yard.id
  const z=(await direct('/api/zones',manager,'manager',yardId,{name:'QA 现场分区'})).zone
  const ps=[]
  for(const [name,shortNo,service] of [['QA 单任务必图读数点','A1','one'],['QA 一键正常点','B1','fast'],['QA 临时风险点','C1','risk'],['QA 未检点','D1','not-inspected']]){
   const p=(await direct('/api/points',manager,'manager',yardId,{zoneId:z.id,name,type:'garden',shortNo})).point;ps.push({...p,service})
  }
  ;[pA,pB,pC,pD]=ps
  const h=(await direct('/api/handover',manager,'manager',yardId,{custodyDeclaration:'none',custodyReason:'',custody:[],items:ps.map(p=>({pointId:p.id,kind:'normal',note:''}))})).version
  await direct('/api/handover/'+h.id+'/submit',manager,'manager',yardId,{expectedContentRevision:1});await direct('/api/handover/'+h.id+'/confirm',owner,'owner',yardId,{expectedContentRevision:1})
  const m=(await direct('/api/mandates',manager,'manager',yardId,{effectiveFrom:day(-10),effectiveTo:day(200),items:ps.map(p=>({pointId:p.id,serviceCode:p.service,scopeDescription:'QA 巡查授权',pricingKind:'included',frequency:'每周一次',feeLimitMinor:0,acceptanceMode:'manager'}))})).version
  await direct('/api/mandates/'+m.id+'/submit',manager,'manager',yardId,{});await direct('/api/mandates/'+m.id+'/confirm',owner,'owner',yardId,{})
  await direct('/api/onboarding/activate',manager,'manager',yardId,{})
  const config=async(p,photoRule,readingRule)=>(await direct('/api/configs',manager,'manager',yardId,{pointId:p.id,serviceCode:p.service,frequency:'weekly',photoRule,problemOptions:['QA 损坏','其他'],readingRule,assigneeId:'demo-manager',enabled:true})).config
  const cA=await config(pA,'always',{label:'QA 实际读数',unit:'cm'})
  const cB=await config(pB,'none',null)
  await config(pC,'always',{label:'QA 危险无需冒险读数',unit:'cm'})
  const cD=await config(pD,'always',null)
  const plan=async(config)=>{
   let pre
   try{pre=(await direct('/api/plans/preview',manager,'manager',yardId,{configId:config.id,dates:[day()],time:'23:59'})).preview}
   catch{pre=(await direct('/api/plans/preview',manager,'manager',yardId,{configId:config.id,dates:[day(7)],time:'12:00'})).preview}
   const t=(await direct('/api/plans/'+pre.id+'/publish',manager,'manager',yardId,{})).occurrences[0]
   if(t.date!==day())db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(day()+'T09:00',t.id)
   return t
  }
  taskA=await plan(cA);taskB=await plan(cB);taskC=await plan(cD)
  const all=(await direct('/api/points',manager,'manager',yardId)).points;codeA=all.find(p=>p.id===pA.id).code;codeC=all.find(p=>p.id===pC.id).code
  assert.equal(count('inspection_observations'),0)
  await pick('demo-manager')
 })
 await run('IP-UI01','本院首页选日，打开真实单项不签到、不创建草稿、不提交',async()=>{
  const home=await loadHome()
  await call(home,'inspectionProgress')
  assert.equal(routes.at(-1),'/pages/inspection-progress/index?yardId='+yardId)
  const p=newPage('pages/inspection-progress/index'),n=posts.length
  await call(p,'onLoad',{yardId});await call(p,'onShow');assert.equal(p.data.error,'')
  assert.equal(p.data.result.counts.total,3);assert.match(p.data.result.breakdown,/未开始 3/)
  await call(p,'chooseDate',data({},day(1)));assert.equal(p.data.result.items.length,0)
  await call(p,'today');assert.equal(p.data.result.date,day())
  await call(p,'open',data({id:taskB.id}))
  const nav=new URL(routes.at(-1),'http://localhost')
  assert.equal(nav.pathname,'/pages/inspection/index')
  const query=Object.fromEntries(nav.searchParams)
  assert.deepEqual(query,{yardId,pointId:pB.id,source:'manual',taskId:taskB.id})
  await call(p,'onHide');assert.equal(p.data.result,null)
  const point=newPage('pages/inspection/index')
  await call(point,'onLoad',query);await call(point,'onShow')
  assert.equal(point.data.tasks[0].id,taskB.id);assert.equal(point.data.manualConfirmed,false)
  assert.equal(posts.length,n);assert.equal(count('observation_drafts'),0)
 })
 await run('S4B-UI03','扫码检查现场页正确点位和唯一任务、状态不预选；无读数/照片不写',async()=>{
  const p=await inspection(pA,'scan',codeA)
  assert.equal(p.data.form.result,'');assert.equal(p.data.point.id,pA.id);assert.equal(p.data.candidates.length,1);assert.equal(p.data.candidates[0].id,taskA.id)
  await choice(p,'normal');await call(p,'submit')
  assert.equal(p.data.receipt,null);assert.equal(count('inspection_observations'),0);assert.equal(taskRow(taskA.id).state,'scheduled')
 })
 await run('S4B-UI04','相机拒绝保留草稿；生成PNG单张成功回执丢失，原编号/字节SHA重试不重复',async()=>{
  const p=await inspection(pA,'scan',codeA)
  await set(p,'reading','0')
  rejectCamera=true;await call(p,'takePhoto')
  assert.match(p.data.error,/相机/);assert.equal(p.data.photoRows.length,0)
  dropPath='/api/attachments';await call(p,'takePhoto')
  assert.equal(p.data.photoRows.length,1);assert.equal(p.data.photoRows[0].status,'failed')
  const req=posts.filter(x=>x.path==='/api/attachments').at(-1).body
  assert.equal(req.sha256,sha(bytes));assert.equal(req.base64,bytes.toString('base64'))
  assert.equal(count('attachments'),1)
  assert.ok(captureCalls.every(x=>x.count===1&&JSON.stringify(x.sourceType)==='["camera"]'))
  await call(p,'uploadPhoto',data({id:p.data.photoRows[0].id}))
  assert.equal(p.data.photoRows[0].status,'uploaded');assert.equal(posts.filter(x=>x.path==='/api/attachments').at(-1).body.clientRequestId,req.clientRequestId)
  assert.equal(count('attachments'),1)
  // Explicit current status and reading; submit server-confirmed actual observation only after photo receipt.
  await choice(p,'normal');await call(p,'submit')
  assert.ok(p.data.receipt,p.data.error);firstObs=p.data.receipt.id
  assert.equal(count('inspection_observations'),1)
  assert.equal(taskRow(taskA.id).state,'review-pending')
  const stored=db.prepare('SELECT * FROM inspection_observations WHERE id=?').get(firstObs)
  assert.equal(stored.reading_value,0);assert.ok(stored.observed_at);assert.equal(stored.source,'scan')
 })
 await run('S4B-UI05','手工明确选点未确认不写；正常仅一键提交真实时刻、唯一同日任务仍待复核',async()=>{
  const p=await inspection(pB)
  assert.equal(p.data.manualConfirmed,false);const n=posts.length;await choice(p,'normal');assert.equal(posts.length,n)
  await call(p,'confirmManual');await choice(p,'normal')
  assert.ok(p.data.receipt,p.data.error);assert.equal(count('inspection_observations'),2)
  assert.equal(taskRow(taskB.id).state,'review-pending')
  const row=db.prepare('SELECT * FROM inspection_observations WHERE id=?').get(p.data.receipt.id);assert.ok(row.observed_at);assert.equal(row.source,'manual')
 })
 await run('S4B-UI12','显式复核实际关联任务才通过，业主查看授权私图原件字节一致且离页清理',async()=>{
  const p=await inspection(pA)
  await call(p,'confirmManual');assert.ok(p.data.tasks.some(t=>t.id===taskA.id&&t.canReview))
  await call(p,'chooseTaskReview',data({id:taskA.id,decision:'review'}));await call(p,'submitAux')
  assert.equal(taskRow(taskA.id).state,'reviewed')
  await pick('demo-owner','owner');const ownerPage=await inspection(pA)
  assert.equal(ownerPage.data.canObserve,false)
  const receiptId=ownerPage.data.latest.attachmentIds[0];assert.ok(receiptId)
  await call(ownerPage,'openOriginal',data({id:receiptId}))
  assert.ok(ownerPage.data.privateOriginal.path,ownerPage.data.error)
  assert.equal(ownerPage.data.privateOriginal.sha256,sha(bytes))
  assert.deepEqual(privateFiles.get(ownerPage.data.privateOriginal.path),bytes)
  assert.equal(ownerPage.data.privateOriginal.capturedAt,'未知')
  await call(ownerPage,'onHide');assert.equal(privateFiles.size,0);assert.equal(ownerPage.data.privateOriginal,null)
  await pick('demo-manager')
 })
 await run('IP-UI02','业主可见复核状态且无续查操作，撤权后禁用旧入口，跨院迟到响应不回填',async()=>{
  await pick('demo-owner','owner')
  const make=async()=>{const p=newPage('pages/inspection-progress/index');await call(p,'onLoad',{yardId});await call(p,'onShow');return p}
  const ownerPage=await make(),prior=routes.length
  assert.equal(ownerPage.data.result.counts.reviewedNormal,1)
  assert.equal(ownerPage.data.result.items.find(t=>t.id===taskB.id).status,'review-pending')
  assert.ok(ownerPage.data.result.items.every(t=>!t.canOpen));await call(ownerPage,'open',data({id:taskB.id}));assert.equal(routes.length,prior)
  await pick('demo-manager');await call(ownerPage,'onShow');assert.equal(ownerPage.data.result,null)
  const p=await make(),n=posts.length,at=routes.length
  const membership=db.prepare("UPDATE memberships SET active=? WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'")
  membership.run(0,yardId)
  try{await call(p,'open',data({id:taskB.id}));assert.equal(p.data.result,null);assert.ok(p.data.error);assert.equal(routes.length,at)}
  finally{membership.run(1,yardId)}
  releaseHold=null;holdPath='/api/inspection-progress'
  const late=p.refresh()
  try{
   for(let i=0;i<120&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
   assert.ok(releaseHold);app.session.select('yard-b','manager')
  }finally{releaseHold?.();releaseHold=null;await late;await idle()}
  assert.equal(p.data.result,null);assert.equal(p.data.yardName,'');assert.equal(posts.length,n)
  await pick('demo-manager')
 })
 if(supported)await run('PV-UI01','观察预览禁用回退、派生图及原件分开、退出与迟到清理',async()=>{
  await pick('demo-owner','owner')
  const p=await inspection(pA),id=p.data.latest.attachmentIds[0],e=data({id}),n=posts.length
  await call(p,'openPreview',e);assert.ok(p.data.previewError);assert.equal(privateFiles.size,0)
  await enabled(async()=>{
   await call(p,'openPreview',e);assert.equal(p.data.previewError,'')
   const path=p.data.previewImages[0].path
   assert.equal(privateFiles.get(path)[0],255);assert.notDeepEqual(privateFiles.get(path),bytes)
   await call(p,'openOriginal',e);assert.equal(privateFiles.has(path),false)
   assert.deepEqual(privateFiles.get(p.data.privateOriginal.path),bytes)
   await call(p,'openPreview',e);assert.equal(privateFiles.size,1)
   await call(p,'onHide');assert.equal(privateFiles.size,0)
   await call(p,'onShow')
   releaseHold=null;holdPath='/api/attachments/'+id+'/preview'
   const late=p.openPreview(e)
   try{
    for(let i=0;i<150&&!releaseHold;i++)await new Promise(r=>setTimeout(r,10))
    assert.ok(releaseHold);app.session.select('yard-a','owner');p.onHide()
   }finally{releaseHold?.();releaseHold=null;await late;await idle()}
   assert.equal(privateFiles.size,0);assert.equal(p.data.previewImages.length,0)
  })
  assert.equal(posts.length,n)
  await pick('demo-manager')
 })
 await run('IP-UI03','照片退回后保留历史复核，清单提示证据待核且不开放操作',async()=>{
  const p=newPage('pages/inspection-progress/index')
  await call(p,'onLoad',{yardId});await call(p,'onShow')
  assert.equal(p.data.result.counts.reviewedNormal,1)
  const receipt=db.prepare("SELECT a.attachment_id FROM inspection_links l JOIN attachment_links a ON a.yard_id=l.yard_id AND a.object_type='observation' AND a.object_id=l.observation_id WHERE l.yard_id=? AND l.occurrence_id=? AND l.active=1").get(yardId,taskA.id)
  await direct('/api/attachments/'+receipt.attachment_id+'/review',app.session.snapshot(),'manager',yardId,{decision:'rejected',reason:'合成原件退回'})
  const n=posts.length,at=routes.length
  await call(p,'refresh')
  const item=p.data.result.items.find(t=>t.id===taskA.id)
  assert.equal(item.state,'reviewed');assert.equal(item.status,'evidence-check')
  assert.match(item.label,/历史已复核.*证据待核/);assert.match(item.detail,/不计入/)
  assert.equal(item.canOpen,false);assert.equal(p.data.result.counts.reviewedNormal,0)
  await call(p,'open',data({id:taskA.id}));assert.equal(routes.length,at);assert.equal(posts.length,n)
 })
 await run('S4B-UI06','零候选临时异常先写真实说明与照片，不自动关闭；已有问题需要明确补进展',async()=>{
  const p=await inspection(pC)
  await call(p,'confirmManual');await choice(p,'abnormal');await set(p,'note','QA 临时实际损坏')
  await call(p,'submit');assert.equal(p.data.receipt,null)
  await call(p,'takePhoto');assert.equal(p.data.photoRows[0].status,'uploaded')
  await call(p,'submit');assert.ok(p.data.receipt,p.data.error);issueId=p.data.receipt.issueId;assert.ok(issueId)
  assert.ok(p.data.issues.some(x=>x.id===issueId&&x.status==='open'))
  await call(p,'changeMode',data({mode:'progress',id:issueId}));await set(p,'progressText','QA 现场新增实际进展')
  await call(p,'submit');assert.ok(p.data.receipt,p.data.error);assert.equal(p.data.receipt.kind,'progress')
  assert.equal(db.prepare('SELECT status FROM issues WHERE id=?').get(issueId).status,'open')
 })
 await run('S4B-UI07','危险紧急可先避险无需冒险照片和读数，明确原因、复查日期后保存事实',async()=>{
  const p=await inspection(pC)
  await call(p,'confirmManual');await selectService(p,'risk');await choice(p,'urgent');await call(p,'newProblem')
  await call(p,'chooseProblem',data({id:'QA 损坏'}));await set(p,'safeReason','QA 危险先离开，不能读数或拍照');await set(p,'recheckDate',day(2))
  await call(p,'submit');assert.ok(p.data.receipt,p.data.error)
  const r=db.prepare('SELECT * FROM inspection_observations WHERE id=?').get(p.data.receipt.id);assert.equal(r.result,'urgent');assert.equal(r.reading_value,null);assert.ok(r.safe_reason)
 })
 await run('S4B-UI08','无法检查需要原因和复查、不能默认为完成',async()=>{
  const p=await inspection(pD)
  await call(p,'confirmManual');await choice(p,'not-inspected');await set(p,'note','QA 未能安全进入');await call(p,'submit');assert.equal(p.data.receipt,null)
  await set(p,'recheckDate',day(3));await call(p,'submit');assert.ok(p.data.receipt,p.data.error)
  assert.equal(taskRow(taskC.id).state,'not-inspected')
 })
 await run('S4B-UI09','跨日补录明确真实时刻、原因并保留唯一旧候选；不自动完成任务',async()=>{
  const p=await inspection(pB)
  // Return the existing task to an open state through an explicit test repair fixture, then move its current slot to two days ago.
  const old=taskRow(taskB.id)
  db.prepare("UPDATE inspection_links SET active=0 WHERE occurrence_id=?").run(taskB.id)
  db.prepare("UPDATE task_occurrences SET state='scheduled',current_slot=? WHERE id=?").run(day(-2)+'T09:00',taskB.id)
  await p.load();await idle()
  await call(p,'confirmManual');await call(p,'backfill',data({},['backfill']));await set(p,'observedDate',day(-2));await set(p,'observedTime','09:30');await set(p,'backfillReason','QA 昨日断网')
  await choice(p,'normal');await call(p,'submit');assert.ok(p.data.receipt,p.data.error)
  const r=db.prepare('SELECT * FROM inspection_observations WHERE id=?').get(p.data.receipt.id);assert.equal(r.business_date,day(-2));assert.equal(r.backfill_reason,'QA 昨日断网')
  assert.equal(taskRow(taskB.id).state,'scheduled')
  assert.match(p.data.receipt.matchingText,/候选|待明确/)
 })
 await run('S4B-UI10','扫码位置不符阻断现场提交；旧码失效不能新写，手工入口明确另走',async()=>{
  const p=await inspection(pC,'scan',codeC);assert.equal(p.data.point.id,pC.id)
  await call(p,'mismatch');const n=posts.length;await choice(p,'normal');await call(p,'submit');assert.equal(posts.length,n)
  const m=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})}).then(r=>r.json())
  const label=(await direct('/api/labels',m,'manager',yardId)).labels.find(x=>x.code===codeC)
  await direct('/api/labels/'+label.id+'/disable',m,'manager',yardId,{reason:'QA 停用'})
  const stale=await inspection(pC,'scan',codeC);assert.equal(stale.data.blocked,true)
  const countBefore=count('inspection_observations');await choice(stale,'normal');await call(stale,'submit');assert.equal(count('inspection_observations'),countBefore)
  const manual=await inspection(pC);assert.equal(manual.data.manualConfirmed,false)
 })
 await run('S4B-UI13','上传成功回执丢失后标签停用，旧照片原号只能核对历史并阻断新观察',async()=>{
  await pick('demo-manager')
  const p=await inspection(pA,'scan',codeA)
  const before=count('inspection_observations'),photosBefore=count('attachments')
  dropPath='/api/attachments';await call(p,'takePhoto')
  assert.equal(p.data.photoRows[0].status,'failed');assert.equal(count('attachments'),photosBefore+1)
  const key=posts.filter(x=>x.path==='/api/attachments').at(-1).body.clientRequestId
  const m=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})}).then(r=>r.json())
  const label=(await direct('/api/labels',m,'manager',yardId)).labels.find(x=>x.code===codeA)
  await direct('/api/labels/'+label.id+'/disable',m,'manager',yardId,{reason:'QA 回执丢失后停码'})
  await call(p,'uploadPhoto',data({id:p.data.photoRows[0].id}))
  assert.equal(posts.filter(x=>x.path==='/api/attachments').at(-1).body.clientRequestId,key)
  assert.equal(count('attachments'),photosBefore+1)
  assert.ok(p.data.blocked||p.data.replayOnly,'历史照片回执不可继续新写')
  const n=posts.length;await choice(p,'normal');await call(p,'submit')
  assert.equal(posts.length,n);assert.equal(count('inspection_observations'),before)
 })
 await run('S4B-UI11','切院后旧点位请求迟到不能展示或补交私人事实',async()=>{
  const p=newPage('pages/inspection/index');await call(p,'onLoad',{yardId,pointId:pA.id,source:'manual'})
  holdPath='/api/points/'+pA.id;p.onShow()
  for(let i=0;i<80&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
  assert.ok(releaseHold);app.session.select('yard-b','manager');p.onHide();releaseHold();releaseHold=null;await idle()
  assert.equal(p.data.point,null);assert.equal(p.data.photoRows.length,0);const n=posts.length;await call(p,'submit');assert.equal(posts.length,n)
 })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{if(releaseHold)releaseHold();await idle();await srv.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'Node synthetic camera/FS/wx shim → actual isolated HTTP backend; not native device/camera'}}))
if(failed)process.exitCode=1
