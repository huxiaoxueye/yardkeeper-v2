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
const clip=[],requests=[],routes=[],posts=[],modals=[],pending=new Set()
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
  setClipboardData(x){clip.push(x.data);x.success?.()},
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
        const data=x.responseType==='arraybuffer'?await res.arrayBuffer():res.headers.get('content-type')?.includes('csv')?await res.text():await res.json()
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


let point,issue,photo,obs,owner,manager,report,wo,woPhoto
const load=async()=>{const p=newPage('pages/reports/index');await call(p,'onLoad',{yardId});await call(p,'onShow');return p}
const M=(path,body)=>direct(path,manager,'manager',yardId,body),O=(path,body)=>direct(path,owner,'owner',yardId,body)
try{
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('R-UI01','24页注册、真实院落、巡查事实及原件准备，月报首页入口',async()=>{
  const cfg=JSON.parse(readFileSync(join(root,'app.json'),'utf8'));assert.ok(cfg.pages.length>=24);assert.ok(cfg.pages.includes('pages/mandate-lifecycle/index'));assert.ok(cfg.pages.includes('pages/reports/index'))
  await signIn('demo-manager');manager=app.session.snapshot();await signIn('demo-owner');owner=app.session.snapshot()
  const y=await direct('/api/onboarding',manager,'manager',null,{name:'QA 月报原件',ownerId:owner.identity.id});yardId=y.yard.id
  const z=(await M('/api/zones',{name:'QA 分区'})).zone
  point=(await M('/api/points',{zoneId:z.id,name:'QA 点位',type:'garden',shortNo:'QA1'})).point
  const h=(await M('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:point.id,kind:'normal',note:''}]})).version
  await M('/api/handover/'+h.id+'/submit',{expectedContentRevision:1});await O('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1})
  const m=(await M('/api/mandates',{effectiveFrom:day(-1),effectiveTo:day(40),items:[{pointId:point.id,serviceCode:'clean',scopeDescription:'QA 清洁',pricingKind:'included',frequency:'共2次',feeLimitMinor:40000,acceptanceMode:'owner'}]})).version
  await M('/api/mandates/'+m.id+'/submit',{});await O('/api/mandates/'+m.id+'/confirm',{});await M('/api/onboarding/activate',{})
  const d=(await M('/api/observation-drafts',{pointId:point.id,source:'manual'})).draft
  photo=(await M('/api/attachments',{pointId:point.id,draftId:d.id,mimeType:'image/png',base64:bytes.toString('base64'),sha256:digest,captureSource:'unknown'})).receipt
  const fact=await M('/api/observations',{pointId:point.id,draftId:d.id,result:'abnormal',note:'QA 异常',observedAt:new Date().toISOString(),attachmentIds:[photo.id]});issue=fact.issue;obs=fact.observation
  const scope=[{code:'clean',description:'QA 清洁'}]
  wo=(await M('/api/issues/'+issue.id+'/to-work-order',{responsibleId:'demo-manager',scope})).receipt.order
  const base='/api/work-orders/'+wo.id,act=async(path,body,c=M)=>c(base+'/'+path,{expectedVersion:(await M(base)).order.version,...body})
  const q=(await act('quotes',{scope,lines:[{category:'labor',description:'QA 人工',amountMinor:21000}],expiresAt:new Date(Date.now()+86400000).toISOString(),reason:'QA 月报费用'})).receipt
  await act('quotes/'+q.quoteId+'/submit',{revision:q.revision});await act('quotes/'+q.quoteId+'/decide',{revision:q.revision,decision:'approved'},O);await act('start',{scope})
  const v=(await M(base)).order.version,ed=(await M(base+'/evidence/drafts',{kind:'expense',title:'QA 真实费用凭据',expectedVersion:v})).draft
  const ep=(await M(base+'/evidence-upload/'+ed.id,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  woPhoto=(await M(base+'/evidence-finalize/'+ed.id,{attachmentId:ep.id,expectedVersion:v})).receipt.attachmentId
  await act('expenses',{expenseKey:'ui-expense',category:'labor',scopeCode:'clean',amountMinor:21000,evidenceRef:woPhoto,incurredAt:new Date().toISOString()})
  await pick('demo-manager');const hpage=await loadHome();await call(hpage,'reports');assert.ok(routes.at(-1).includes('reports/index?yardId='))
 })
 await run('R-UI02','网络丢预览回执按原提交号恢复，无明确确认不发布',async()=>{
  const p=await load();dropPath='/api/reports/preview';await call(p,'preview')
  assert.equal(p.data.pending,true);assert.ok(!p.data.selected)
  await call(p,'retry');assert.equal(p.data.selected.state,'draft')
  const reqs=posts.filter(x=>x.path==='/api/reports/preview');assert.equal(reqs.length,2);assert.deepEqual(reqs[0].body,reqs[1].body)
  assert.equal(p.data.selected.content.counts.normal,0);assert.equal(p.data.selected.content.money.actualMinor,21000)
  const before=posts.length;await call(p,'publish');assert.equal(posts.length,before)
  await call(p,'confirmPublish',data({},['publish']));await call(p,'publish');assert.equal(p.data.selected.state,'published');report=p.data.selected
 })
 await run('R-UI03','业主只能查看已发布，原观察及照片实际字节读取并在隐藏时清空',async()=>{
  await pick('demo-owner','owner');const p=await load();assert.ok(p.data.reports.every(x=>x.state==='published'))
  await call(p,'openReport',data({id:report.id}));const ref=p.data.selected.content.sources.find(x=>x.type==='observation')
  assert.equal(ref.entityId,obs.id);await call(p,'openSource',data({ref:ref.ref}));assert.ok(p.data.source.photoIds.includes(photo.id))
  await call(p,'openOriginal');assert.equal(p.data.original.id,obs.id)
  await call(p,'openPhoto',data({id:photo.id}));assert.ok(p.data.photo.path);assert.deepEqual([...privateFiles.values()][0],bytes)
  const expense=p.data.selected.content.sources.find(x=>x.type==='expense');assert.equal(expense.entityId,wo.id)
  await call(p,'openSource',data({ref:expense.ref}));await call(p,'openPhoto',data({id:woPhoto}));assert.ok(p.data.photo.path)
  assert.ok(requests.includes('/api/work-orders/'+wo.id+'/evidence/'+woPhoto+'/original'));assert.ok(!requests.includes('/api/attachments/'+woPhoto+'/original'))
  assert.deepEqual([...privateFiles.values()][0],bytes)
  await call(p,'onHide');assert.equal(privateFiles.size,0)
 })
 await run('R-UI04','JSON、CSV真实下载接口内容只在明确点击时复制脱敏文本',async()=>{
  const p=await load();await call(p,'openReport',data({id:report.id}))
  await call(p,'exportReport',data({format:'json'}));assert.equal(p.data.exportComplete,true);assert.equal(clip.length,0)
  await call(p,'copyExport');assert.equal(clip.length,1);assert.ok(!clip[0].includes(obs.id));assert.ok(!clip[0].includes(photo.id))
  await call(p,'exportReport',data({format:'csv'}));assert.equal(p.data.exportComplete,true)
  await call(p,'copyExport');assert.match(clip.at(-1),/contentDigest/);assert.ok(!clip.at(-1).includes(point.id))
  await call(p,'onHide');assert.equal(p._exportText,null)
 })
 await run('LC-UI01','指定业主首页直达只读台账，核对日期和旧工单，迟到响应不跨院',async()=>{
  const n=posts.length,home=await loadHome()
  assert.equal(home.data.mandate.yardId,yardId)
  await call(home,'ledger');assert.equal(routes.at(-1),'/pages/mandate-lifecycle/index?yardId='+yardId)
  const p=newPage('pages/mandate-lifecycle/index')
  await call(p,'onLoad',{yardId});await call(p,'onShow')
  assert.equal(p.data.error,'');assert.equal(p.data.result.reports,1)
  assert.equal(p.data.result.orders[0].id,wo.id)
  assert.ok(p.data.result.orders[0].lines.some(x=>x.includes('210.00 元')))
  assert.ok(p.data.result.access.includes('标签状态仅指定管家可查'))
  await call(p,'chooseDate',data({},day(1)));assert.equal(p.data.result.cutoff,day(1))
  holdPath='/api/mandate-lifecycle/impact'
  const late=p.refresh()
  try{
   for(let i=0;i<200&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
   assert.ok(releaseHold)
   app.session.select('yard-a','owner')
  }finally{releaseHold?.();await late;await idle()}
  assert.equal(p.data.result,null)
  await call(p,'onShow');assert.ok(p.data.error);assert.equal(p.data.result,null)
  await call(home,'onHide');assert.equal(home.data.mandate,null)
  assert.equal(posts.length,n)
  app.session.select(yardId,'owner')
 })
 await run('R-UI05','跨院切换旧月报页不能复用来源、图片、报告',async()=>{
  const p=await load();await call(p,'openReport',data({id:report.id}));assert.ok(p.data.selected)
  await pick('demo-owner-other','owner','yard-b');await call(p,'onShow')
  assert.equal(p.data.blocked,true);assert.equal(p.data.selected,null);assert.deepEqual(p.data.reports,[])
 })
 await run('MI-UI01','台账进入意向，金额不默认，显式提交与异人阅核，迟到响应清空',async()=>{
  await pick('demo-owner','owner')
  const ledger=newPage('pages/mandate-lifecycle/index')
  await call(ledger,'onLoad',{yardId});await call(ledger,'onShow');await call(ledger,'intents')
  assert.equal(routes.at(-1),'/pages/mandate-intents/index?yardId='+yardId)
  const loadIntent=async()=>{
   const p=newPage('pages/mandate-intents/index')
   await call(p,'onLoad',{yardId});await call(p,'onShow');assert.ok(p.data.base,p.data.error)
   return p
  }
  const a=await loadIntent()
  await call(a,'edit',data({kind:'renew'}))
  assert.equal(a.data.form.p.items[0].amountMinor,'')
  for(const [key,v] of Object.entries({effectiveDate:day(41),endDate:day(91),reason:'合成续约'}))await call(a,'input',data({key},v))
  dropPath='/api/mandate-intents'
  await call(a,'save');assert.ok(a.data.error);assert.ok(a.data.form)
  const first=posts.at(-1).body.clientRequestId
  await call(a,'save');assert.equal(a.data.error,'')
  assert.equal(posts.at(-1).body.clientRequestId,first);assert.equal(a.data.list.length,1)
  const {id,state,revisions}=a.data.list[0]
  assert.equal(state,'draft');assert.equal(revisions[0].proposal.items[0].amountMinor,null)
  const n=posts.length
  await call(a,'choose',data({id,action:'submit'}));assert.equal(posts.length,n)
  await call(a,'save');assert.equal(a.data.list[0].state,'submitted')
  await pick('demo-manager')
  await call(a,'onShow');assert.equal(a.data.base,null);assert.deepEqual(a.data.list,[])
  const b=await loadIntent()
  assert.equal(b.data.list[0].state,'submitted')
  await call(b,'choose',data({id,action:'review'}));await call(b,'cancel')
  await call(b,'save');assert.equal(b.data.list[0].state,'submitted')
  await call(b,'choose',data({id,action:'review'}));await call(b,'save')
  assert.equal(b.data.list[0].state,'reviewed')
  releaseHold=null;holdPath='/api/mandate-intents'
  const late=b.refresh()
  try{
   for(let i=0;i<200&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
   assert.ok(releaseHold);app.session.select('yard-a','manager')
  }finally{releaseHold?.();await late;await idle()}
  assert.equal(b.data.base,null);assert.deepEqual(b.data.list,[])
  await call(b,'onHide');assert.equal(b.data.prompt,null)
 })

 await run('MI-UI02','未确认回执时不得以同一表单修改理由再生成第二个意向',async()=>{
  await pick('demo-owner','owner')
  const p=newPage('pages/mandate-intents/index')
  await call(p,'onLoad',{yardId});await call(p,'onShow')
  const before=p.data.list.length
  await call(p,'edit',data({kind:'change'}));for(const [key,v] of Object.entries({effectiveDate:day(1),endDate:day(91),reason:'QA 原稿待核'}))await call(p,'input',data({key},v))
  dropPath='/api/mandate-intents';await call(p,'save');assert.ok(p.data.error)
  const first=posts.at(-1).body
  await call(p,'input',data({key:'reason'},'QA 修改同一稿'))
  await call(p,'save')
  const second=posts.at(-1).body
  const read=await O('/api/mandate-intents')
  assert.deepEqual(second,first,'unconfirmed save must retry exact original body and key')
  assert.ok(read.intents.some(x=>x.revisions[0].proposal.reason==='QA 原稿待核'));assert.ok(!read.intents.some(x=>x.revisions[0].proposal.reason==='QA 修改同一稿'))
  assert.equal(read.intents.length,before+1,'unknown receipt should not mint a second draft when same form changes')
 })
 await run('MI-UI03','未知回执锁定编辑、取消及其他操作，重复断网仍仅重发原请求',async()=>{
  await pick('demo-owner','owner')
  const p=newPage('pages/mandate-intents/index'),path='/api/mandate-intents'
  await call(p,'onLoad',{yardId});await call(p,'onShow')
  const before=p.data.list.length
  await call(p,'edit',data({kind:'renew'}))
  for(const [key,v] of Object.entries({effectiveDate:day(1),endDate:day(90),reason:'合成锁定'}))await call(p,'input',data({key},v))
  failBefore=path;await call(p,'save');assert.equal(p.data.unknown,true)
  const first=structuredClone(posts.at(-1).body),n=posts.length
  await call(p,'cancel');await call(p,'edit',data({kind:'terminate'}))
  await call(p,'choose',data({id:p.data.list[0].id,action:'close'}))
  await call(p,'input',data({key:'reason'},'另一稿'));await call(p,'refresh')
  assert.equal(posts.length,n);assert.equal(p.data.form.p.reason,'合成锁定');assert.equal(p.data.prompt,null)
  dropPath=path;await call(p,'sendOriginal');assert.equal(p.data.unknown,true)
  assert.deepEqual(posts.at(-1).body,first)
  await call(p,'sendOriginal');assert.equal(p.data.unknown,false)
  assert.deepEqual(posts.at(-1).body,first);assert.equal(p.data.list.length,before+1)
  assert.equal(p.data.list[0].revisions[0].proposal.reason,'合成锁定')
 })
 await run('MI-UI04','离开清空未知请求，返回先读回，读取失败禁止新建，其他身份不复用编号',async()=>{
  await pick('demo-owner','owner')
  const p=newPage('pages/mandate-intents/index'),path='/api/mandate-intents'
  await call(p,'onLoad',{yardId});await call(p,'onShow')
  const before=p.data.list.length
  await call(p,'edit',data({kind:'change'}))
  await call(p,'save');assert.ok(p.data.error);assert.equal(p.data.unknown,false)
  for(const [key,v] of Object.entries({effectiveDate:day(1),endDate:day(90),reason:'合成离开'}))await call(p,'input',data({key},v))
  dropPath=path;await call(p,'save');assert.equal(p.data.unknown,true)
  const n=posts.length,first=posts.at(-1).body.clientRequestId
  await call(p,'onHide');assert.equal(p.retry,null);assert.equal(p.data.form,null);assert.deepEqual(p.data.list,[])
  failBefore=path;await call(p,'onShow');assert.ok(p.data.error)
  await call(p,'edit',data({kind:'renew'}));assert.equal(p.data.form,null)
  await call(p,'onShow');assert.equal(p.data.list.length,before+1)
  assert.equal(p.data.list[0].revisions[0].proposal.reason,'合成离开');assert.equal(posts.length,n)
  await pick('demo-manager')
  const m=newPage('pages/mandate-intents/index')
  await call(m,'onLoad',{yardId});await call(m,'onShow')
  assert.ok(!JSON.stringify(m.data).includes('合成离开'))
  await call(m,'edit',data({kind:'change'}))
  for(const [key,v] of Object.entries({effectiveDate:day(1),endDate:day(90),reason:'合成另人'}))await call(m,'input',data({key},v))
  await call(m,'save');assert.equal(m.data.error,'')
  assert.notEqual(posts.at(-1).body.clientRequestId,first)
 })
 await run('LC-UI02','管家只读页面刷新时撤权清空，无修改请求',async()=>{
  await pick('demo-manager')
  const n=posts.length,p=newPage('pages/mandate-lifecycle/index')
  await call(p,'onLoad',{yardId});await call(p,'onShow')
  assert.equal(p.data.error,'');assert.ok(p.data.result.access.some(x=>x.includes('院落总码')))
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(yardId)
  await call(p,'refresh');assert.equal(p.data.result,null);assert.ok(p.data.error)
  await call(p,'onHide');assert.equal(p.data.yardName,'');assert.equal(posts.length,n)
 })
}finally{await idle();await srv.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual loopback Page JS via wx shim; no native device/rendering'}))
process.exitCode=failed?1:0
