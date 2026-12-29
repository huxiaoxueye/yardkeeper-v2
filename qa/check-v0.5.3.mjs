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
try{
 await run('CU01','保管物明确声明，不得把未填写误认为无保管物；数量与读数准确',async()=>{
  a=await openYard('QA 甲',owner);b=await openYard('QA 乙',other)
  const common={pointId:a.point.id,kind:'key',reference:'KEY-1',unit:'把',status:'verified',amount:'0',reason:'',custodianId:manager.identity.id}
  const meter={...common,kind:'electric-meter',reference:'METER-1',unit:'kWh',amount:'12.345'}
  const unverified={...common,kind:'access-card',reference:'CARD-1',unit:'张',status:'unverified',amount:null,reason:'QA 未见实物'}
  body={items:a.items,custodyDeclaration:'listed',custodyReason:'',custody:[common,meter,unverified],clientRequestId:randomUUID()}
  for(const bad of [
   {items:a.items},
   {...body,custody:[]},
   {...body,custodyDeclaration:'none'},
   {...body,custody:[{...common,amount:''}]},
   {...body,custody:[{...common,amount:'-1'}]},
   {...body,custody:[{...common,amount:0}]},
   {...body,custody:[{...common,unit:'张'}]},
   {...body,custody:[{...meter,amount:'12.3456'}]},
   {...body,custody:[common,common]},
   {...body,custody:[{...common,reference:'1234567890'}]},
   {...body,custody:[{...common,reason:'门禁密码1234'}]},
   {...body,custody:[{...common,custodianId:owner.identity.id}]},
   {...body,custody:[{...common,pointId:b.point.id}]},
   {...body,custody:[{...unverified,amount:'0'}]},
   {...body,custody:[{...unverified,reason:''}]}
  ])deny(await hand(a,bad),400)
  first=ok(await hand(a,body),201).version;assert.equal(first.contentRevision,1);assert.equal(first.custody.find(r=>r.reference==='KEY-1').amount,'0')
  assert.equal(first.custody.find(r=>r.reference==='METER-1').amount,'12.345');assert.equal(first.custody.find(r=>r.reference==='CARD-1').amount,null)
  assert.deepEqual(first.evidence,[]);assert.equal(ok(await hand(a,body),200).version.id,first.id)
  deny(await hand(a,{...body,custody:[common]}),409)
 })
 await run('CU02','业主看不到草稿，照片仅随草稿原子创建，不能假关联独立附件；跨院/非指定身份拒写',async()=>{
  const v=ok(await get('/api/handover',a.mc));assert.equal(v.capabilities.custodyVersion,1);assert.equal(v.capabilities.evidenceVersion,1)
  assert.equal(ok(await get('/api/handover',a.oc)).versions.length,0)
  deny(await get('/api/handover',ctx(other,a.yard,'owner')))
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,a.yard,'manager')
  deny(await hand({...a,mc:ctx(dual,a.yard,'manager')},{items:a.items,custodyDeclaration:'none',custodyReason:'',custody:[]}))
  deny(await post('/api/handover/'+first.id+'/evidence/drafts',a.mc,{pointId:a.point.id,kind:'custody',expectedContentRevision:1}))
  deny(await state(a,first.id,'submit',0),409);ok(await state(a,first.id,'submit',1))
  deny(await state(a,first.id,'confirm',1,a.mc),403);deny(await state(a,first.id,'confirm',0,a.oc),409)
  const r=ok(await state(a,first.id,'confirm',1,a.oc))
  assert.equal(r.version.state,'confirmed');assert.equal(r.onboarding.authorizationEffective,false)
  ownerView=ok(await get('/api/handover',a.oc)).versions.find(x=>x.id===first.id);assert.deepEqual(ownerView.custody,first.custody)
  deny(await post('/api/onboarding/activate',a.mc),409)
  assert.equal(db.prepare('SELECT count(*) n FROM mandate_versions WHERE yard_id=?').get(a.yard).n,0)
 })
 await run('CU03','明确责任人失效阻止提交/确认；退回后只能新版本，历史不改',async()=>{
  db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(dual.identity.id,b.yard,'manager')
  const row={pointId:b.point.id,kind:'remote',reference:'REMOTE-2',unit:'个',status:'verified',amount:'2',reason:'',custodianId:dual.identity.id}
  const v=ok(await hand(b,{items:b.items,custodyDeclaration:'listed',custodyReason:'',custody:[row]})).version
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(b.yard,dual.identity.id)
  deny(await state(b,v.id,'submit',1),409)
  db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='manager'").run(b.yard,dual.identity.id)
  ok(await state(b,v.id,'submit',1))
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='manager'").run(b.yard,dual.identity.id)
  deny(await state(b,v.id,'confirm',1,b.oc),409);ok(await state(b,v.id,'return',1,b.oc,{reason:'QA 责任人需核对'}))
  second=ok(await hand(b,{items:b.items,custodyDeclaration:'unverified',custodyReason:'QA 整体尚未核实',custody:[]})).version
  assert.notEqual(second.id,v.id);assert.equal(second.revision,2)
  const history=ok(await get('/api/handover',b.mc)).versions.find(x=>x.id===v.id)
  assert.equal(history.custody[0].amount,'2')
  ok(await state(b,second.id,'submit',1));const confirm=ok(await state(b,second.id,'confirm',1,b.oc))
  assert.equal(confirm.version.custodyDeclaration,'unverified');assert.equal(confirm.onboarding.authorizationEffective,false)
 })
}finally{await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},scope:'actual isolated local custody declarations and authorization'}))
process.exitCode=failed?1:0
