import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../backend/server.mjs'
const app=createApp({demo:true,dbPath:':memory:'})
await new Promise((r,j)=>{app.server.once('error',j);app.server.listen(0,'127.0.0.1',r)})
const base='http://127.0.0.1:'+app.server.address().port,db=app.db
const rows=[];let passed=0,failed=0
async function run(id,detail,fn){try{await fn();passed++;rows.push({id,detail,state:'PASS'})}catch(e){failed++;rows.push({id,detail,state:'FAIL',error:e.message})}}
const day=(n=0)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+n*86400000))
const now=()=>new Date().toISOString()
const sha=x=>createHash('sha256').update(x).digest('hex')
function png(){
 const crc=x=>{let c=0xffffffff;for(const b of x){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0)}return (c^0xffffffff)>>>0}
 const chunk=(type,data)=>{const h=Buffer.alloc(4),tail=Buffer.alloc(4),body=Buffer.concat([Buffer.from(type),data]);h.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([h,body,tail])}
 const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(2,4);header[8]=8;header[9]=2
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,1,2,3,4,5,6,0,7,8,9,10,11,12]))),chunk('IEND',Buffer.alloc(0))])
}
const bytes=png(),digest=sha(bytes)
async function req(path,{s,role,yard,method='GET',body,binary=false}={}){
 const headers={}
 if(s?.token)headers.Authorization='Bearer '+s.token
 if(role)headers['X-Role']=role
 if(yard)headers['X-Yard-Id']=yard
 if(body!==undefined){headers['Content-Type']='application/json';body=JSON.stringify(body)}
 const res=await fetch(base+path,{method,headers,body,signal:AbortSignal.timeout(5000)})
 assert.match(res.headers.get('cache-control')||'',/no-store/)
 const data=binary&&res.ok?Buffer.from(await res.arrayBuffer()):await res.json()
 return {status:res.status,data,headers:res.headers}
}
function ok(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r.data));else assert.ok(r.status>=200&&r.status<300,JSON.stringify(r.data));return r.data}
function deny(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r.data));else assert.ok(r.status>=400&&r.status<500,JSON.stringify(r.data));return r.data}
const ctx=(s,yard,role)=>({s,yard,role})
const login=async id=>ok(await req('/api/demo/session',{method:'POST',body:{identityId:id}}))
const post=(path,c,body={})=>req(path,{...c,method:'POST',body:{clientRequestId:randomUUID(),...body}})
const get=(path,c,extra={})=>req(path,{...c,...extra})
const transition=(kind,id,op,c,body={})=>post('/api/'+kind+'/'+id+'/'+op,c,body)
const manager=await login('demo-manager'),owner=await login('demo-owner'),other=await login('demo-owner-other'),dual=await login('demo-dual')


let a,b,first,second,body,ownerView
async function openYard(name,s){
 const yard=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name,ownerId:s.identity.id})).yard.id,mc=ctx(manager,yard,'manager'),oc=ctx(s,yard,'owner')
 const zone=ok(await post('/api/zones',mc,{name:'QA 分区'})).zone
 const point=ok(await post('/api/points',mc,{zoneId:zone.id,name:'QA 中性点位',shortNo:'QA1',type:'building'})).point
 return{yard,mc,oc,point,items:[{pointId:point.id,kind:'normal',note:''}]}
}
const hand=(y,v)=>post('/api/handover',y.mc,v)
const state=(y,id,action,expectedContentRevision,c=y.mc,b={})=>post('/api/handover/'+id+'/'+action,c,{expectedContentRevision,...b})

let old,workPhoto,photoA,version,returned,otherManager
const photoBody=(y,point=y.point.id)=>({items:y.items,custodyDeclaration:'none',custodyReason:'',custody:[],photos:[{pointId:point,sha256:digest,mimeType:'image/png',base64:bytes.toString('base64'),captureSource:'camera'}]})
const original=(y,v,id,c=y.mc)=>get('/api/handover/'+v.id+'/evidence/'+id+'/original',c,{binary:true})
try{
 await run('P01','实际旧工单附件、通用原件路径与当前交接照片严格隔离，不用伪造ID',async()=>{
  old=await openYard('QA 已启用院',owner);a=await openYard('QA 待交接甲',owner);b=await openYard('QA 待交接乙',other)
  const h=ok(await hand(old,{items:old.items,custodyDeclaration:'none',custodyReason:'',custody:[]})).version
  ok(await state(old,h.id,'submit',1));ok(await state(old,h.id,'confirm',1,old.oc))
  const m=ok(await post('/api/mandates',old.mc,{effectiveFrom:day(-1),effectiveTo:day(30),items:[{pointId:old.point.id,serviceCode:'clean',scopeDescription:'QA 清洁',frequency:'共2次',pricingKind:'included',feeLimitMinor:10000,acceptanceMode:'owner'}]})).version
  ok(await transition('mandates',m.id,'submit',old.mc));ok(await transition('mandates',m.id,'confirm',old.oc));ok(await post('/api/onboarding/activate',old.mc))
  const d=ok(await post('/api/observation-drafts',old.mc,{pointId:old.point.id,source:'manual'})).draft
  const pic=ok(await post('/api/attachments',old.mc,{pointId:old.point.id,draftId:d.id,mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  const issue=ok(await post('/api/observations',old.mc,{pointId:old.point.id,draftId:d.id,result:'abnormal',note:'QA 异常',observedAt:now(),attachmentIds:[pic.id]})).issue
  const w=ok(await post('/api/issues/'+issue.id+'/to-work-order',old.mc,{responsibleId:manager.identity.id,scope:[{code:'clean',description:'QA 清洁'}]})).receipt.order
  const base='/api/work-orders/'+w.id,ed=ok(await post(base+'/evidence/drafts',old.mc,{kind:'before',title:'QA 工单照片',expectedVersion:w.version})).draft
  const uploaded=ok(await post(base+'/evidence-upload/'+ed.id,old.mc,{mimeType:'image/png',sha256:digest,base64:bytes.toString('base64'),captureSource:'unknown'})).receipt
  workPhoto=ok(await post(base+'/evidence-finalize/'+ed.id,old.mc,{attachmentId:uploaded.id,expectedVersion:w.version})).receipt.attachmentId
  assert.deepEqual(ok(await get(base+'/evidence/'+workPhoto+'/original',old.oc,{binary:true})),bytes)
  deny(await original(old,h,workPhoto,old.oc),404)
  const bad=photoBody(a);bad.photos[0]={...bad.photos[0],attachmentId:workPhoto}
  deny(await hand(a,bad),400)
  deny(await hand(a,photoBody(a,b.point.id)),400)
  assert.equal(ok(await get('/api/handover',a.mc)).versions.length,0)
 })
 await run('P02','首次草稿仅指定管家私有读，兼任业主或普通同院管家不越权',async()=>{
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(manager.identity.id,a.yard,'owner')
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,a.yard,'manager')
  const bdy=photoBody(a);bdy.clientRequestId=randomUUID()
  version=ok(await hand(a,bdy)).version;photoA=version.evidence[0].id
  assert.equal(version.evidence[0].pointId,a.point.id);assert.equal(version.evidence[0].sha256,digest)
  assert.equal(ok(await get('/api/handover',a.oc)).versions.length,0)
  deny(await original(a,version,photoA,a.oc),404)
  deny(await original(a,version,photoA,ctx(manager,a.yard,'owner')),403)
  deny(await original(a,version,photoA,ctx(dual,a.yard,'manager')),403)
  deny(await original(b,version,photoA,b.oc),404)
  const r=await original(a,version,photoA);assert.deepEqual(ok(r),bytes);assert.match(r.headers.get('cache-control'),/private, no-store/)
  deny(await get('/api/attachments/'+photoA+'/original',a.mc),404)
  deny(await state(a,version.id,'submit',1,a.mc,{expectedEvidenceIds:[workPhoto]}),409)
  ok(await state(a,version.id,'submit',1,a.mc,{expectedEvidenceIds:[photoA]}))
  assert.deepEqual(ok(await original(a,version,photoA,a.oc)),bytes)
 })
 await run('P03','原件损坏阻断确认和退回；恢复真实字节后退回、历史独立保存',async()=>{
  const raw=db.prepare('SELECT o.* FROM attachments a JOIN attachment_originals o ON o.storage_key=a.storage_key WHERE a.id=?').get(photoA)
  db.prepare('UPDATE attachment_originals SET data=? WHERE storage_key=?').run(Buffer.alloc(bytes.length),raw.storage_key)
  assert.equal((await state(a,version.id,'confirm',1,a.oc,{expectedEvidenceIds:[photoA]})).status,500)
  assert.equal((await state(a,version.id,'return',1,a.oc,{expectedEvidenceIds:[photoA],reason:'QA 损坏待核'})).status,500)
  assert.equal(ok(await get('/api/handover',a.oc)).versions[0].state,'submitted')
  db.prepare('UPDATE attachment_originals SET data=? WHERE storage_key=?').run(raw.data,raw.storage_key)
  returned=ok(await state(a,version.id,'return',1,a.oc,{expectedEvidenceIds:[photoA],reason:'QA 需新版'})).version
  const next=ok(await hand(a,photoBody(a))).version;assert.notEqual(next.evidence[0].id,photoA)
  deny(await original(a,next,photoA),404);assert.deepEqual(ok(await original(a,returned,photoA,a.oc)),bytes)
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='owner'").run(a.yard,owner.identity.id)
  deny(await original(a,returned,photoA,a.oc))
 })
}finally{await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual synthetic loopback handover evidence and separate workorder evidence'}))
process.exitCode=failed?1:0
