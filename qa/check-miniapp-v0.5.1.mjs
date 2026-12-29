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
let tamperToday=false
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
        const data=x.responseType==='arraybuffer'?await res.arrayBuffer():await res.json();if(tamperToday&&path==='/api/today'){tamperToday=false;if(data.fieldTasks?.length)data.fieldTasks[0].yard.id='unknown-qa-yard'}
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


let ay,by,pa,pb,pause,issue,order,owner,manager,other
const load=async(route,query={})=>{const p=newPage('pages/'+route+'/index');await call(p,'onLoad',query);await call(p,'onShow');return p}
const M=(path,body,yard)=>direct(path,manager,'manager',yard,body)
async function yard(name,o){
 const y=(await M('/api/onboarding',{name,ownerId:o.identity.id},null)).yard.id
 const m=(path,b)=>M(path,b,y),ow=(path,b)=>direct(path,o,'owner',y,b)
 const z=(await m('/api/zones',{name:'QA 分区'})).zone,p=(await m('/api/points',{zoneId:z.id,name:'QA 点位',type:'garden',shortNo:'P01'})).point
 const h=(await m('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:p.id,kind:'normal',note:''}]})).version;await m('/api/handover/'+h.id+'/submit',{expectedContentRevision:1});await ow('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1})
 const v=(await m('/api/mandates',{effectiveFrom:day(-1),effectiveTo:day(20),items:['daily','paused','work'].map(serviceCode=>({pointId:p.id,serviceCode,scopeDescription:'QA '+serviceCode,pricingKind:'included',frequency:'每日',feeLimitMinor:0,acceptanceMode:'manager'}))})).version
 await m('/api/mandates/'+v.id+'/submit',{});await ow('/api/mandates/'+v.id+'/confirm',{});await m('/api/onboarding/activate',{})
 async function plan(service,date){const c=(await m('/api/configs',{pointId:p.id,serviceCode:service,frequency:'daily',photoRule:'required-on-abnormal',problemOptions:['QA 异常'],assigneeId:'demo-manager',enabled:true})).config;const preview=(await m('/api/plans/preview',{configId:c.id,dates:[date],time:'23:59'})).preview;return m('/api/plans/'+preview.id+'/publish',{})}
 return {y,p,m,ow,plan}
}
try{
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('T-UI01','真实两院、角色与待执行计划；暂停项仅核对',async()=>{
  await signIn('demo-manager');manager=app.session.snapshot();await signIn('demo-owner');owner=app.session.snapshot();await signIn('demo-owner-other');other=app.session.snapshot()
  ay=await yard('QA 甲',owner);by=await yard('QA 乙',other);yardId=ay.y;pa=ay.p;pb=by.p
  taskA=(await ay.plan('daily',day())).occurrences[0];taskB=(await by.plan('daily',day())).occurrences[0]
  const z=await by.plan('paused',day(1));pause=z.occurrences[0]
  const pv=await by.m('/api/plans/'+z.plan.id+'/pause-preview');await by.m('/api/plans/'+z.plan.id+'/pause',{previewToken:pv.previewToken,reason:'QA 暂停'})
  await pick('demo-manager','manager',ay.y);const p=await load('today')
  const rows=p.data.fieldGroups.flatMap(x=>x.items);assert.ok(rows.some(x=>x.id===taskA.id));assert.ok(rows.some(x=>x.id===taskB.id));assert.ok(rows.some(x=>x.id===pause.id&&x.readOnly))
 })
 await run('T-UI02','跨院点击先确认，错误院号不跳转；明确任务选择后切院并导航',async()=>{
  const p=await load('today'),prior=routes.length
  await call(p,'chooseField',data({id:taskB.id,yard:ay.y}));assert.equal(p.data.confirm,null);assert.equal(routes.length,prior)
  await call(p,'chooseField',data({id:taskB.id,yard:by.y}));assert.equal(p.data.confirm.yardId,by.y);assert.equal(app.session.snapshot().context.yardId,ay.y);assert.equal(routes.length,prior)
  await call(p,'open');assert.equal(app.session.snapshot().context.yardId,by.y);assert.ok(routes.at(-1).includes('inspection/index?yardId='+by.y));assert.ok(routes.at(-1).includes('taskId='+taskB.id))
  const v=await load('today');await call(v,'chooseField',data({id:pause.id,yard:by.y}));await call(v,'open');assert.ok(routes.at(-1).includes('plans/index?yardId='+by.y))
 })
 await run('T-UI03','错误服务器院号返回整组停止展示，撤权院任务消失',async()=>{
  tamperToday=true;let p=await load('today');assert.ok(p.data.error);assert.deepEqual(p.data.fieldGroups,[]);assert.deepEqual(p.data.groups,[])
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(by.y)
  await pick('demo-manager','manager',ay.y);p=await load('today');assert.ok(!p.data.fieldGroups.flatMap(x=>x.items).some(x=>x.yardId===by.y))
 })
 await run('T-UI04','实际问题对应工单，页面显示工作状态且跳转保持同院及原问题',async()=>{
  const d=(await ay.m('/api/observation-drafts',{pointId:pa.id,source:'manual'})).draft
  const a=(await ay.m('/api/attachments',{pointId:pa.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  issue=(await ay.m('/api/observations',{pointId:pa.id,draftId:d.id,result:'abnormal',serviceCode:'daily',problemOption:'QA 异常',note:'QA 问题',observedAt:new Date().toISOString(),attachmentIds:[a.id]})).issue
  order=(await ay.m('/api/issues/'+issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:[{code:'work',description:'QA work'}]})).receipt.order
  const p=await load('inspection',{yardId:ay.y,pointId:pa.id,source:'manual'})
  const i=p.data.issues.find(x=>x.id===issue.id);assert.equal(i.orderLink.id,order.id);assert.equal(i.status,issue.status)
  await call(p,'openLinkedOrder',data({id:issue.id,order:order.id}));assert.ok(routes.at(-1).includes('workorder-detail/index?yardId='+ay.y));assert.ok(routes.at(-1).includes('id='+order.id))
 })
}finally{await idle();await srv.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual loopback native Page JS via wx shim; no true device/rendering'}))
process.exitCode=failed?1:0
