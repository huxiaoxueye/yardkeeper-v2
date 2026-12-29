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
const requests=[],routes=[],posts=[],modals=[],pending=new Set()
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
        const method=x.method||'GET';requests.push(path)
        if(method==='POST')posts.push({path,body:x.data})
        if(failBefore===path){failBefore=null;x.fail({errMsg:'synthetic offline before send'});return}
        const res=await fetch(origin+path+requested.search,{method,headers:x.header,body:x.data===undefined?undefined:JSON.stringify(x.data),signal:AbortSignal.timeout(5000)})
        const data=x.responseType==='arraybuffer'?await res.arrayBuffer():await res.json()
        if(holdPath===path){holdPath=null;await new Promise(r=>{releaseHold=r})}
        if((dropPath===path||(typeof dropPath==='function'&&dropPath(path)))&&method==='POST'&&res.ok){dropPath=null;x.fail({errMsg:'synthetic lost receipt'})}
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

const scope=[{code:'clean',description:'QA 清洁'}]
let point,issue,photo,order,quoteId,owner,manager
const load=async(route,query={})=>{const p=newPage('pages/'+route+'/index');await call(p,'onLoad',{yardId,...query});await call(p,'onShow');return p}
const M=(path,body)=>direct(path,manager,'manager',yardId,body),O=(path,body)=>direct(path,owner,'owner',yardId,body)
try{
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('W-UI01','页面注册22项、真实服务创建有效样本和问题',async()=>{
  const cfg=JSON.parse(readFileSync(join(root,'app.json'),'utf8'));assert.ok(cfg.pages.length>=22)
  for(const route of ['workorders','workorder-create','workorder-detail','workorder-quote'])assert.ok(cfg.pages.includes('pages/'+route+'/index'))
  await signIn('demo-manager');manager=app.session.snapshot()
  await signIn('demo-owner');owner=app.session.snapshot()
  const y=await direct('/api/onboarding',manager,'manager',null,{name:'QA 工单界面',ownerId:owner.identity.id});yardId=y.yard.id
  const z=(await M('/api/zones',{name:'QA 分区'})).zone
  point=(await M('/api/points',{zoneId:z.id,name:'QA 点位',type:'garden',shortNo:'UI1'})).point
  let h=(await M('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:point.id,kind:'normal',note:''}]})).version
  await M('/api/handover/'+h.id+'/submit',{expectedContentRevision:1});await O('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1})
  let m=(await M('/api/mandates',{effectiveFrom:day(-1),effectiveTo:day(40),items:[{pointId:point.id,serviceCode:'clean',scopeDescription:scope[0].description,pricingKind:'included',frequency:'共2次',feeLimitMinor:40000,acceptanceMode:'owner'}]})).version
  await M('/api/mandates/'+m.id+'/submit',{});await O('/api/mandates/'+m.id+'/confirm',{});await M('/api/onboarding/activate',{})
  const d=(await M('/api/observation-drafts',{pointId:point.id,source:'manual'})).draft
  photo=(await M('/api/attachments',{pointId:point.id,draftId:d.id,mimeType:'image/png',base64:bytes.toString('base64'),sha256:digest,captureSource:'unknown'})).receipt
  issue=(await M('/api/observations',{pointId:point.id,draftId:d.id,result:'abnormal',note:'QA 异常',observedAt:new Date().toISOString(),attachmentIds:[photo.id]})).issue
 })
 await run('W-UI02','管家从真实问题建立工单；未勾选不发，已提交一次不重复',async()=>{
  await pick('demo-manager')
  const list=await load('workorders');assert.ok(list.data.canCreate)
  const p=await load('workorder-create',{issueId:issue.id});assert.equal(p.data.issue.id,issue.id)
  await call(p,'chooseManager',data({},String(p.data.managers.findIndex(x=>x.id==='demo-manager'))))
  await call(p,'chooseContract',data({code:scope[0].code}));assert.deepEqual(p.data.scopeRows,scope)
  const prior=posts.length;await call(p,'submit');assert.equal(posts.length,prior)
  await call(p,'confirm',data({},['yes']));await call(p,'submit')
  const list2=await M('/api/work-orders');order=list2.orders.find(x=>x.issueId===issue.id);assert.ok(order);assert.equal(list2.orders.length,1)
 })
 await run('W-UI03','管家原生报价页金额180.00转换整数分，草稿和提交都不授权',async()=>{
  const p=await load('workorder-quote',{id:order.id})
  assert.ok(p.data.canCreate);await call(p,'chooseCategory',data({id:'labor'}))
  await call(p,'change',data({field:'lineDescription'},'QA 人工'));await call(p,'change',data({field:'lineYuan'},'180.00'));await call(p,'addLine');assert.equal(p.data.totalMinor,18000)
  await call(p,'expDate',data({},day(3)));await call(p,'expTime',data({},'12:00'));await call(p,'change',data({field:'reason'},'QA 具体报价'))
  await call(p,'confirmDraft',data({},['yes']));await call(p,'draft')
  let d=await M('/api/work-orders/'+order.id);assert.equal(d.order.authorization,null);quoteId=d.quotes[0].id
  const q=await load('workorder-quote',{id:order.id});await call(q,'choose',data({id:quoteId,action:'submit'}));await call(q,'confirmDecision',data({},['yes']));await call(q,'submitDecision')
  d=await M('/api/work-orders/'+order.id);assert.equal(d.quotes[0].state,'pending');assert.equal(d.order.authorization,null)
 })
 await run('W-UI04','指定业主问询不是批准，明确勾选才真正批准180',async()=>{
  await pick('demo-owner','owner')
  const home=await loadHome();assert.ok(home.data.sections.some(x=>x.key==='pending'&&x.items.some(y=>y.workOrderId===order.id&&y.decisionType==='quote')));await call(home,'openWorkDecision',data({id:order.id,type:'quote'}));assert.ok(routes.at(-1).includes('workorder-detail/index?yardId='))
  let p=await load('workorder-quote',{id:order.id})
  assert.equal(p.data.quotes[0].canDecide,true)
  await call(p,'choose',data({id:quoteId,action:'ask'}));await call(p,'question',data({},'QA 请解释'));await call(p,'confirmDecision',data({},['yes']));await call(p,'submitDecision')
  assert.equal((await O('/api/work-orders/'+order.id)).order.authorization,null)
  p=await load('workorder-quote',{id:order.id});await call(p,'choose',data({id:quoteId,action:'approved'}))
  const prior=posts.length;await call(p,'submitDecision');assert.equal(posts.length,prior)
  await call(p,'confirmDecision',data({},['yes']));await call(p,'submitDecision')
  assert.equal((await O('/api/work-orders/'+order.id)).order.authorization.limitMinor,18000)
  const cleared=await loadHome();assert.ok(!cleared.data.sections.some(x=>x.key==='pending'&&x.items.some(y=>y.workOrderId===order.id&&y.decisionType==='quote')))
 })
 await run('W-UI05','业主私有原件走工单专属路径；无关院身份不可复用页面记录',async()=>{
  const p=await load('workorder-detail',{id:order.id})
  assert.ok(p.data.evidenceOptions.some(x=>x.id===photo.id));assert.ok(!p.data.allowedActions.includes('start'))
  await call(p,'openOriginal',data({id:photo.id}))
  assert.ok(requests.includes('/api/work-orders/'+order.id+'/evidence/'+photo.id+'/original'));assert.equal(privateFiles.size,1);assert.deepEqual([...privateFiles.values()][0],bytes)
  if(p.onHide)await call(p,'onHide')
  assert.equal(privateFiles.size,0)
  await pick('demo-owner-other','owner','yard-b')
  const stale=await load('workorder-detail',{id:order.id})
  assert.ok(!stale.data.order);assert.equal((stale.data.evidenceOptions||[]).length,0)
 })

 await run('W-UI06','真实证据上传丢失回执，按原草稿恢复，不重复传；明确关联后才成为本单证据',async()=>{
  await pick('demo-manager');let p=await load('workorder-detail',{id:order.id})
  await call(p,'choose',data({id:'start'}));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  const info=await M('/api/work-orders/'+order.id);assert.equal(info.order.state,'in-progress')
  p=await load('workorder-detail',{id:order.id})
  assert.ok(p.data.evidenceKinds.some(x=>x.id==='progress'))
  await call(p,'evidenceKind',data({id:'progress'}));await call(p,'evidenceTitle',data({},'QA 进展证据'))
  dropPath=x=>x.includes('/evidence-upload/')
  await call(p,'captureEvidence');assert.equal(p.data.evidencePending,true)
  const uploadPosts=posts.filter(x=>x.path.includes('/evidence-upload/'));assert.equal(uploadPosts.length,1)
  await call(p,'retryEvidence');assert.equal(p.data.evidenceDraftView.status,'uploaded')
  assert.equal(posts.filter(x=>x.path.includes('/evidence-upload/')).length,1)
  assert.ok(!(await M('/api/work-orders/'+order.id)).evidenceOptions.some(x=>x.kind==='progress'))
  await call(p,'finalizeEvidence');const result=await M('/api/work-orders/'+order.id)
  assert.equal(result.evidenceOptions.filter(x=>x.kind==='progress').length,1);assert.equal(p.data.evidencePending,false)
 })

 await run('W-UI07','旧证据草稿版本冲突明确复核后放弃，不换版本重发或公开留存原件',async()=>{
  const p=await load('workorder-detail',{id:order.id});await call(p,'evidenceKind',data({id:'progress'}));await call(p,'evidenceTitle',data({},'QA 旧草稿'))
  await call(p,'captureEvidence');assert.equal(p.data.evidenceDraftView.status,'uploaded')
  const old=p.data.evidenceDraftView.draftId,base='/api/work-orders/'+order.id,version=(await M(base)).order.version
  const d=(await M(base+'/evidence/drafts',{kind:'progress',title:'QA 另一设备证据',expectedVersion:version})).draft
  const a=(await M(base+'/evidence-upload/'+d.id,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  await M(base+'/evidence-finalize/'+d.id,{attachmentId:a.id,expectedVersion:version})
  await call(p,'finalizeEvidence');assert.equal(p.data.evidenceDraftView.status,'conflict')
  await call(p,'reviewEvidenceConflict');assert.equal(p.data.evidenceDraftView.status,'conflict-abandon')
  await call(p,'abandonEvidence');assert.equal(p.data.evidencePending,false)
  const state=(await M(base+'/evidence-drafts/'+old)).draft;assert.equal(state.state,'abandoned');assert.equal(state.canWrite,false)
  assert.equal((await M(base)).evidenceOptions.filter(x=>x.kind==='progress').length,2)
  assert.equal(posts.filter(x=>x.path===base+'/evidence-finalize/'+old).length,1)
 })

 if(supported)await run('PV-UI02','同单明确处理前后逐张选择、缺侧不猜、失败清除两侧、原件可独立打开',()=>enabled(async()=>{
  const base='/api/work-orders/'+order.id
  async function add(kind){
   const version=(await M(base)).order.version
   const d=(await M(base+'/evidence/drafts',{kind,title:'合成'+kind,expectedVersion:version})).draft
   const a=(await M(base+'/evidence-upload/'+d.id,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
   await M(base+'/evidence-finalize/'+d.id,{attachmentId:a.id,expectedVersion:version})
   return a.id
  }
  const before=await add('before'),first=await load('workorder-detail',{id:order.id})
  assert.equal(first.data.hasBefore,true);assert.equal(first.data.hasAfter,false)
  const after=await add('after'),p=await load('workorder-detail',{id:order.id}),n=posts.length
  assert.equal(p.data.hasAfter,true)
  await call(p,'openPreview',data({id:after}));assert.equal(p.data.previewImages.length,1,p.data.previewError)
  await call(p,'openPreview',data({id:before}))
  assert.deepEqual(p.data.previewImages.map(x=>x.id),[before,after])
  assert.equal(privateFiles.size,2)
  assert.ok(requests.includes(base+'/evidence/'+before+'/preview'))
  assert.ok(!requests.includes('/api/attachments/'+before+'/preview'))
  failBefore=base+'/evidence/'+after+'/preview'
  await call(p,'openPreview',data({id:before}))
  assert.ok(p.data.previewError);assert.equal(privateFiles.size,0)
  await call(p,'openOriginal',data({id:after}));assert.deepEqual(privateFiles.get(p.data.privateOriginal.path),bytes)
  await call(p,'onHide');assert.equal(privateFiles.size,0);assert.equal(posts.length,n)
  const late=await load('workorder-detail',{id:order.id})
  await call(late,'openPreview',data({id:before}))
  releaseHold=null;holdPath=base+'/evidence/'+after+'/preview'
  const pendingPreview=late.openPreview(data({id:after}))
  try{
   for(let i=0;i<200&&!releaseHold;i++)await new Promise(r=>setTimeout(r,10))
   assert.ok(releaseHold);assert.equal(privateFiles.size,1)
   late.onHide();assert.equal(privateFiles.size,0)
  }finally{releaseHold?.();releaseHold=null;await pendingPreview;await idle()}
  assert.equal(privateFiles.size,0);assert.equal(late.data.previewImages.length,0)
 }))
 await run('W-UI08','增项报价变为230总上限，审批后才继续，实支210只登记一次',async()=>{
  const p=await load('workorder-quote',{id:order.id})
  await call(p,'change',data({field:'newScope'},'QA 增项材料'));await call(p,'addScope')
  for(const [cat,desc,amount] of [['labor','原人工','180'],['material','新增材料','50']]){
   await call(p,'chooseCategory',data({id:cat}));await call(p,'change',data({field:'lineDescription'},desc));await call(p,'change',data({field:'lineYuan'},amount));await call(p,'addLine')
  }
  assert.equal(p.data.totalMinor,23000)
  await call(p,'expDate',data({},day(3)));await call(p,'expTime',data({},'12:00'));await call(p,'change',data({field:'reason'},'QA 增项报价'));await call(p,'confirmDraft',data({},['yes']));await call(p,'draft')
  let d=await M('/api/work-orders/'+order.id);const q=d.quotes.find(x=>x.state==='draft');assert.equal(q.totalMinor,23000)
  let page=await load('workorder-quote',{id:order.id});await call(page,'choose',data({id:q.id,action:'submit'}));await call(page,'confirmDecision',data({},['yes']));await call(page,'submitDecision')
  assert.equal((await M('/api/work-orders/'+order.id)).order.authorization.limitMinor,18000)
  await pick('demo-owner','owner');page=await load('workorder-quote',{id:order.id});await call(page,'choose',data({id:q.id,action:'approved'}));await call(page,'confirmDecision',data({},['yes']));await call(page,'submitDecision')
  assert.equal((await O('/api/work-orders/'+order.id)).order.authorization.limitMinor,23000)
  await pick('demo-manager');page=await load('workorder-detail',{id:order.id});await call(page,'choose',data({id:'start'}));await call(page,'confirm',data({},['yes']));await call(page,'submit')
  for(const [cat,amount,code] of [['labor','180','clean'],['material','30','extra-1']]){
   page=await load('workorder-detail',{id:order.id})
   await call(page,'evidenceKind',data({id:'expense'}));await call(page,'evidenceTitle',data({},'QA 实际费用'));await call(page,'captureEvidence');assert.equal(page.data.evidenceDraftView.status,'uploaded');await call(page,'finalizeEvidence')
   page=await load('workorder-detail',{id:order.id});await call(page,'choose',data({id:'record-expense'}));await call(page,'chooseScope',data({},String(page.data.scopeOptions.findIndex(x=>x.code===code))));await call(page,'chooseCategory',data({id:cat}));await call(page,'edit',data({field:'expenseYuan'},amount))
   const beginning=Date.now();await call(page,'expenseNow');const end=Date.now()
   await call(page,'chooseEvidence',data({id:page.data.evidenceList.at(-1).id}));await call(page,'confirm',data({},['yes']));await call(page,'submit')
   const sent=posts.filter(x=>x.path==='/api/work-orders/'+order.id+'/expenses').at(-1);assert.ok(Date.parse(sent.body.incurredAt)>=beginning&&Date.parse(sent.body.incurredAt)<=end)
  }
  d=await M('/api/work-orders/'+order.id);assert.equal(d.order.actualMinor,21000);assert.equal(d.order.expenseCount,2);assert.equal(d.order.authorization.reservedMinor,2000)
 })
 await run('W-UI09','质量确认不等于费用认可，真实费用异议核账后双方确认并释放20关单',async()=>{
  async function photoFor(kind){const p=await load('workorder-detail',{id:order.id});await call(p,'evidenceKind',data({id:kind}));await call(p,'evidenceTitle',data({},'QA '+kind));await call(p,'captureEvidence');assert.equal(p.data.evidenceDraftView.status,'uploaded');const id=p.data.evidenceDraftView.attachmentId;await call(p,'finalizeEvidence');return id}
  const id=await photoFor('completion')
  let p=await load('workorder-detail',{id:order.id});await call(p,'choose',data({id:'complete'}));await call(p,'edit',data({field:'summary'},'QA 完工'));await call(p,'completionRefs',data({},[id]));await call(p,'noFee',data({id:'no'}));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  assert.equal((await M('/api/work-orders/'+order.id)).order.quality,'review-required')
  await pick('demo-owner','owner');let home=await loadHome();assert.ok(home.data.sections.some(x=>x.key==='pending'&&x.items.some(y=>y.workOrderId===order.id&&y.decisionType==='quality')));p=await load('workorder-detail',{id:order.id});await call(p,'choose',data({id:'review-quality'}));await call(p,'quality',data({id:'accepted'}));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  p=await load('workorder-detail',{id:order.id});assert.ok(!p.data.actionItems.some(x=>x.id==='close'));await call(p,'choose',data({id:'dispute-fee'}));await call(p,'edit',data({field:'reason'},'QA 费用争议'));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  let d=await O('/api/work-orders/'+order.id);assert.equal(d.order.quality,'accepted');assert.equal(d.order.finance,'disputed')
  await pick('demo-manager');const r=await photoFor('reconciliation'),res=await photoFor('dispute-resolution')
  p=await load('workorder-detail',{id:order.id});await call(p,'choose',data({id:'reconcile'}));await call(p,'chooseEvidence',data({id:r}));await call(p,'chooseResolution',data({id:res}));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  d=await M('/api/work-orders/'+order.id);assert.equal(d.order.finance,'reconciled');assert.equal(d.order.authorization.reservedMinor,2000)
  await pick('demo-owner','owner');home=await loadHome();assert.ok(home.data.sections.some(x=>x.key==='pending'&&x.items.some(y=>y.workOrderId===order.id&&y.decisionType==='settlement')));p=await load('workorder-detail',{id:order.id});await call(p,'choose',data({id:'confirm-settlement'}));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  d=await O('/api/work-orders/'+order.id);assert.equal(d.order.finance,'settled');assert.equal(d.order.authorization.releasedMinor,2000)
  await pick('demo-manager');p=await load('workorder-detail',{id:order.id});await call(p,'choose',data({id:'close'}));await call(p,'confirm',data({},['yes']));await call(p,'submit');assert.equal((await M('/api/work-orders/'+order.id)).order.state,'closed')
 })

 await run('W-UI10','历史手填分钟保留原值，确实早于授权的费用保留未批准事实，不自动后移',async()=>{
  const draft=(await M('/api/observation-drafts',{pointId:point.id,source:'manual'})).draft
  const photo=(await M('/api/attachments',{pointId:point.id,draftId:draft.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  const issue=(await M('/api/observations',{pointId:point.id,draftId:draft.id,result:'abnormal',note:'QA 历史实支反例',observedAt:new Date().toISOString(),attachmentIds:[photo.id]})).issue
  const w=(await M('/api/issues/'+issue.id+'/to-work-order',{responsibleId:'demo-manager',scope})).receipt.order,base='/api/work-orders/'+w.id
  const act=async(path,b={},owner=false)=>{const v=(await M(base)).order.version;return (owner?O:M)(base+'/'+path,{expectedVersion:v,...b})}
  const q=(await act('quotes',{scope,lines:[{category:'labor',description:'QA 人工',amountMinor:10000}],expiresAt:new Date(Date.now()+86400000).toISOString(),reason:'QA 历史实支反例'})).receipt
  await act('quotes/'+q.quoteId+'/submit',{revision:q.revision});await act('quotes/'+q.quoteId+'/decide',{revision:q.revision,decision:'approved'},true);await act('start',{scope})
  let p=await load('workorder-detail',{id:w.id});await call(p,'evidenceKind',data({id:'expense'}));await call(p,'evidenceTitle',data({},'QA 历史凭据'));await call(p,'captureEvidence');await call(p,'finalizeEvidence')
  p=await load('workorder-detail',{id:w.id});await call(p,'choose',data({id:'record-expense'}));await call(p,'chooseScope',data({},'0'));await call(p,'chooseCategory',data({id:'labor'}));await call(p,'edit',data({field:'expenseYuan'},'30'))
  await call(p,'expenseNow');assert.ok(p.data.expenseExactAt)
  await call(p,'expenseDate',data({},day(-1)));await call(p,'expenseTime',data({},'11:12'));assert.equal(p.data.expenseExactAt,'');assert.equal(p.data.expenseTimeMode,'history')
  await call(p,'chooseEvidence',data({id:p.data.evidenceList[0].id}));await call(p,'confirm',data({},['yes']));await call(p,'submit')
  const actual=await M(base),sent=posts.filter(x=>x.path===base+'/expenses').at(-1)
  assert.equal(sent.body.incurredAt,new Date(day(-1)+'T11:12:00+08:00').toISOString());assert.equal(actual.order.actualMinor,3000);assert.equal(actual.order.unapprovedMinor,3000);assert.equal(actual.order.authorization.consumedMinor,0)
 })
}finally{await idle();await srv.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'real loopback native Page JS via wx shim; no native rendering or physical device'}))
process.exitCode=failed?1:0
