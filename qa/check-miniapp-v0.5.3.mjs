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


let point,manager,owner,version
const load=async()=>{const p=newPage('pages/handover/index');await call(p,'onLoad',{yardId});await call(p,'onShow');return p}
const M=(path,body)=>direct(path,manager,'manager',yardId,body),O=(path,body)=>direct(path,owner,'owner',yardId,body)
try{
 require(join(root,'app.js'));await call(app,'onLaunch',{})
 await run('CU-UI01','真实接手页面初始没有默认声明，照片需显式选择，初始不调用相机或上传',async()=>{
  await signIn('demo-manager');manager=app.session.snapshot();await signIn('demo-owner');owner=app.session.snapshot()
  yardId=(await direct('/api/onboarding',manager,'manager',null,{name:'QA 交接院',ownerId:owner.identity.id})).yard.id
  const z=(await M('/api/zones',{name:'QA 分区'})).zone
  point=(await M('/api/points',{zoneId:z.id,name:'QA 中性点位',type:'building',shortNo:'P01'})).point
  await pick('demo-manager','manager',yardId)
  const p=await load();assert.equal(p.data.custodyDeclaration,'');assert.equal(p.data.custodyReady,true)
  const before=posts.length;await call(p,'mark',data({id:point.id,kind:'normal'}));await call(p,'create');assert.equal(posts.length,before)
  const xml=readFileSync(join(root,'pages/handover/index.wxml'),'utf8');assert.match(xml,/交接照片上传未开放/);assert.equal(p.data.photoReady,true);assert.match(xml,/bindtap="takePhoto"/);assert.equal(p.data.items.some(i=>i.localPath),false);assert.equal(captureCalls.length,0)
 })
 await run('CU-UI02','真实0与未核空值分离、精确小数，丢回执重试同号',async()=>{
  const p=await load();await call(p,'mark',data({id:point.id,kind:'normal'}));await call(p,'declaration',data({value:'listed'}))
  const row=async(index,kind,ref,status,amount,reason='')=>{
   await call(p,'addCustody')
   for(const [field,val] of [['pointId','0'],['kind',String(p.data.kinds.findIndex(k=>k.id===kind))],['reference',ref],['custodianId',String(p.data.managers.findIndex(x=>x.id===manager.identity.id))]])await call(p,'custodyEdit',data({index,field},val))
   await call(p,'custodyEdit',data({index,field:'status',value:status}));if(status==='verified')await call(p,'custodyEdit',data({index,field:'amount'},amount));else await call(p,'custodyEdit',data({index,field:'reason'},reason))
  }
  await row(0,'key','KEY-1','verified','0')
  await row(1,'electric-meter','METER-2','verified','12.345')
  await row(2,'access-card','CARD-3','unverified','','QA 尚未核实')
  dropPath='/api/handover';await call(p,'create');assert.equal(p.data.pending,true)
  assert.ok(!p.data.versions.length)
  await call(p,'retry');assert.equal(p.data.pending,false)
  const requests=posts.filter(x=>x.path==='/api/handover');assert.equal(requests.length,2);assert.deepEqual(requests[0].body,requests[1].body)
  version=(await M('/api/handover')).versions[0];assert.equal(version.custody.find(x=>x.reference==='KEY-1').amount,'0');assert.equal(version.custody.find(x=>x.reference==='METER-2').amount,'12.345');assert.equal(version.custody.find(x=>x.reference==='CARD-3').amount,null);assert.deepEqual(version.evidence,[])
 })
 await run('CU-UI03','业主草稿不可见，管家提交真实contentRevision后业主独立确认但未授权',async()=>{
  await pick('demo-owner','owner',yardId);let p=await load();assert.equal(p.data.versions.length,0)
  await pick('demo-manager','manager',yardId);p=await load();await call(p,'transition',data({id:version.id,action:'submit'}))
  const submit=posts.filter(x=>x.path==='/api/handover/'+version.id+'/submit').at(-1);assert.equal(submit.body.expectedContentRevision,1)
  await pick('demo-owner','owner',yardId);p=await load();assert.ok(p.data.versions[0].canDecide);assert.equal(p.data.versions[0].custody.find(x=>x.reference==='KEY-1').amount,'0')
  await call(p,'transition',data({id:version.id,action:'confirm'}))
  const conf=posts.filter(x=>x.path==='/api/handover/'+version.id+'/confirm').at(-1);assert.equal(conf.body.expectedContentRevision,1)
  assert.equal((await O('/api/handover')).versions[0].state,'confirmed');assert.equal((await O('/api/onboarding')).onboarding.authorizationEffective,false)
  await pick('demo-owner-other','owner','yard-b');await call(p,'onShow');assert.ok(p.data.blocked);assert.equal(p.data.versions.length,0)
 })
}finally{await idle();await srv.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual candidate HTTP through native Page wx shim; no real physical inventory or platform'}))
process.exitCode=failed?1:0
