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
const transition=(kind,id,op,c,body={})=>post('/api/'+kind+'/'+id+'/'+op,c,kind==='handover'?{expectedContentRevision:1,...body}:body)
const manager=await login('demo-manager'),owner=await login('demo-owner'),other=await login('demo-owner-other'),dual=await login('demo-dual')


let yard,mc,oc,point,obs,first,republished,managerOther
const month=day().slice(0,7)
const preview=(key=randomUUID())=>post('/api/reports/preview',mc,{month,clientRequestId:key})
const publish=(r,body={})=>post('/api/reports/'+r.id+'/publish',mc,{expectedDigest:r.contentDigest,confirm:true,...body})
async function addFact(result='normal'){
 const d=ok(await post('/api/observation-drafts',mc,{pointId:point.id,source:'manual'})).draft
 const a=ok(await post('/api/observations',mc,{pointId:point.id,draftId:d.id,result,note:'QA 实际事实',observedAt:now(),attachmentIds:[]}));return a.observation
}
try{
 await run('R01','实际院落委托开通；月报无记录不视为正常',async()=>{
  yard=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name:'QA 私有报告院',ownerId:owner.identity.id})).yard.id
  mc=ctx(manager,yard,'manager');oc=ctx(owner,yard,'owner')
  const z=ok(await post('/api/zones',mc,{name:'QA 分区'})).zone
  point=ok(await post('/api/points',mc,{zoneId:z.id,name:'QA 私有点位',type:'garden',shortNo:'QA1'})).point
  const h=ok(await post('/api/handover',mc,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:point.id,kind:'normal',note:''}]})).version
  ok(await transition('handover',h.id,'submit',mc));ok(await transition('handover',h.id,'confirm',oc))
  const m=ok(await post('/api/mandates',mc,{effectiveFrom:day(-1),effectiveTo:day(90),items:[{pointId:point.id,serviceCode:'inspect',scopeDescription:'QA 巡查',pricingKind:'included',frequency:'每日',feeLimitMinor:0,acceptanceMode:'manager'}]})).version
  ok(await transition('mandates',m.id,'submit',mc));ok(await transition('mandates',m.id,'confirm',oc));ok(await post('/api/onboarding/activate',mc))
  const p=ok(await preview()).report;assert.equal(p.content.counts.normal,0);assert.equal(p.content.counts.actuallyInspected,0);assert.equal(p.content.money.actualMinor,0)
  deny(await get('/api/reports/'+p.id,oc),404)
 })
 await run('R02','事实改变后旧摘要禁止发布，明确确认方可发布',async()=>{
  const stale=ok(await preview()).report;obs=await addFact();deny(await publish(stale),409)
  const key=randomUUID(),a=ok(await preview(key)).report
  deny(await publish(a,{confirm:false}));deny(await publish(a,{expectedDigest:'a'.repeat(64)}))
  first=ok(await publish(a)).report;assert.equal(first.content.counts.normal,1)
  const read=ok(await get('/api/reports/'+first.id,oc)).report;assert.deepEqual(read,first)
 })
 await run('R03','草稿同号回执不复活，旧发布历史快照不改',async()=>{
  const key=randomUUID(),a=ok(await preview(key)).report,b=ok(await preview()).report
  const r=ok(await preview(key));assert.equal(r.replayed,true);assert.equal(r.report.id,a.id);assert.equal(r.currentReport.state,'superseded')
  deny(await publish(a),409);republished=ok(await publish(b)).report;assert.equal((await get('/api/reports/'+republished.id,oc)).status,200)
  assert.deepEqual(ok(await get('/api/reports/'+first.id,oc)).report,first)
 })
 await run('R04','来源只回当前院内私有报告版本；脱敏JSON不含原编号',async()=>{
  const ref=first.content.sources.find(x=>x.type==='observation');assert.equal(ref.entityId,obs.id)
  assert.deepEqual(ok(await get('/api/reports/'+first.id+'/source/'+ref.ref,oc)).source,ref)
  deny(await get('/api/reports/'+first.id+'/source/'+'a'.repeat(64),oc))
  deny(await get('/api/reports/'+first.id,ctx(other,'yard-b','owner')),404)
  const exported=ok(await get('/api/reports/'+first.id+'/export?format=json',oc))
  const t=JSON.stringify(exported);assert.ok(!t.includes(obs.id));assert.ok(!t.includes(point.id));assert.ok(!t.includes(yard));assert.ok(!t.includes('QA 实际事实'))
 })
 await run('R05','普通管家及撤权业主拒读，撤权后原草稿不能发布',async()=>{
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,yard,'manager')
  deny(await get('/api/reports',ctx(dual,yard,'manager')),403)
  const a=ok(await preview()).report
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='owner'").run(yard,owner.identity.id)
  deny(await get('/api/reports/'+first.id,oc),403);deny(await publish(a),409)
 })
}finally{await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual synthetic loopback HTTP; report snapshots, private authority and export'}))
process.exitCode=failed?1:0
