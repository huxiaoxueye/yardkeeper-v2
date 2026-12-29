import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApp } from '../backend/server.mjs'

// Direct loopback tests only; fresh synthetic database for each execution.
const dir=mkdtempSync(join(tmpdir(),'yardkeeper-v2-qa-'))
let app,port
let passed=0,failed=0
const rows=[]
async function start(demo,path) {
  app=createApp({demo,dbPath:path})
  await new Promise((resolve,reject)=>{
    app.server.once('error',reject)
    app.server.listen(0,'127.0.0.1',resolve)
  })
  port=app.server.address().port
}
async function stop() {if(app) {await app.close();app=null}}
async function req(path,{s,role,yard,method='GET',body}={}) {
  const headers={}
  if(s?.token) headers.Authorization='Bearer '+s.token
  if(role)headers['X-Role']=role
  if(yard)headers['X-Yard-Id']=yard
  if(body!==undefined) {headers['Content-Type']='application/json';body=JSON.stringify(body)}
  const res=await fetch('http://127.0.0.1:'+port+path,{method,headers,body,signal:AbortSignal.timeout(5000)})
  assert.equal(res.headers.get('cache-control'),'no-store')
  return {status:res.status,data:await res.json()}
}
function ok(r,status=200) {assert.equal(r.status,status,JSON.stringify(r.data));return r.data}
function denied(r,status) {
  if(status) assert.equal(r.status,status,JSON.stringify(r.data))
  else assert.ok(r.status>=400&&r.status<500,JSON.stringify(r.data))
  assert.equal(typeof r.data.error.code,'string')
  return r.data
}
async function run(id,detail,fn) {
  try{await fn();passed++;rows.push({id,detail,state:'PASS'})}
  catch(e){failed++;rows.push({id,detail,state:'FAIL',error:String(e.message)})}
}
async function login(id){const r=await req('/api/demo/session',{method:'POST',body:{identityId:id}});return ok(r,201)}
const scan=(code,opts={})=>req('/api/scan/'+encodeURIComponent(code),opts)
const act=(s,yard,role)=>({s,yard,role})
const keys=(o,expected)=>assert.deepEqual(Object.keys(o).sort(),expected.slice().sort())
const make=(pointId,opts={})=>({title:'QA 合成养护',description:'QA 不构成授权',pointId,clientRequestId:randomUUID(),desiredDate:'2030-01-15',...opts})
const verifyPublic=(r)=>{
  const o=ok(r)
  keys(o,['visibility','title','summary'])
  assert.equal(o.visibility,'public')
  assert.ok(o.title && o.summary)
}
const verifyPrivate=(r,yard,point)=>{
  const o=ok(r);assert.equal(o.visibility,'private');assert.equal(o.yard.id,yard)
  assert.equal(o.point?.id??null,point)
}
const dbPath=join(dir,'demo.sqlite')
let owner,manager,dual,guest,other,third
let a,b,p1,p2,pb,old,ownerA,managerA,managerB,dualOwner,dualManager,otherB
let data,receipt,collision,contact
try {
  await start(true,dbPath)
  await run('S2-01a','演示健康检查与微信未配置',async()=>{const h=ok(await req('/api/health'));assert.equal(h.ok,true);assert.equal(h.version,process.env.QA_EXPECTED_VERSION||JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version);assert.equal(h.demo,true);assert.equal(h.wechatConfigured,false)})
  await run('S2-01b','合成身份列表与六名演示身份',async()=>{const d=ok(await req('/api/demo/identities'));assert.equal(d.identities.length,6)})
  owner=await login('demo-owner'); manager=await login('demo-manager'); dual=await login('demo-dual'); guest=await login('demo-visitor');other=await login('demo-owner-other');third=await login('demo-owner-third')
  a=owner.yards[0];b=other.yards[0]
  ownerA=act(owner,a.id,'owner');managerA=act(manager,a.id,'manager');managerB=act(manager,b.id,'manager')
  dualOwner=act(dual,a.id,'owner');dualManager=act(dual,a.id,'manager');otherB=act(other,b.id,'owner')
  const ap=ok(await req('/api/points',ownerA)).points,bp=ok(await req('/api/points',otherB)).points
  p1=ap.find(p=>p.id==='point-a1');p2=ap.find(p=>p.id==='point-a2');pb=bp[0]
  // Explicitly selected inactive record from our own isolated fixture, not a real production identifier.
  old=app.db.prepare('SELECT code FROM scan_codes WHERE active=0').get().code
  await run('S2-01c','未登录拒绝私有首页',async()=>denied(await req('/api/home'),401))
  await run('S2-01d','未知演示身份拒绝',async()=>denied(await req('/api/demo/session',{method:'POST',body:{identityId:'not-present'}}),400))
  await run('S2-05a','业主甲院和乙院业主完全分离',async()=>{const x=ok(await req('/api/yards',{s:owner}));assert.deepEqual(x.yards.map(x=>x.id),[a.id]);assert.deepEqual(ok(await req('/api/yards',{s:other})).yards.map(x=>x.id),[b.id])})
  await run('S2-05b','多院管家只见授权两院；同人双角色须显式选择',async()=>{const m=ok(await req('/api/me',{s:manager}));assert.equal(m.yards.length,2);assert.deepEqual(new Set(dual.yards[0].roles),new Set(['owner','manager']));assert.equal(guest.yards.length,0)})
  await run('S2-05c','缺当前身份与院号不泄露首页',async()=>denied(await req('/api/home',{s:owner}),400))
  await run('S2-05d','未获目标院身份不得读取',async()=>{denied(await req('/api/points',act(owner,b.id,'owner')),403);denied(await req('/api/home',act(owner,a.id,'manager')),403)})
  await run('S2-05e','游客没有私有院落权限',async()=>denied(await req('/api/home',act(guest,a.id,'owner')),403))
  await run('S2-03a','业主首页上下文和未记录不称正常',async()=>{const h=ok(await req('/api/home',ownerA));assert.equal(h.yard.id,a.id);assert.equal(h.role,'owner');for(const k of ['risks','pending','recentResults','nextArrangements','todos'])assert.ok(Array.isArray(h[k]));assert.match(h.message,/不代表现场正常/)})
  await run('S2-04a','管家切院读取各自上下文，无误串资料',async()=>{assert.equal(ok(await req('/api/home',managerA)).yard.id,a.id);assert.equal(ok(await req('/api/home',managerB)).yard.id,b.id)})
  await run('S2-05f','双角色分别读取真实角色',async()=>{assert.equal(ok(await req('/api/home',dualOwner)).role,'owner');assert.equal(ok(await req('/api/home',dualManager)).role,'manager')})
  await run('S2-06a','匿名已发布总码最小资料',async()=>verifyPublic(await scan(a.code)))
  await run('S2-06b','匿名已发布点位最小资料',async()=>verifyPublic(await scan(p1.code)))
  await run('S2-06c','未公开点位、停码、未知码一致通用失败',async()=>{
    const x=denied(await scan(p2.code),404),y=denied(await scan(old),404),z=denied(await scan('00000000000000000000'),404)
    assert.deepEqual(x,y);assert.deepEqual(x,z)
  })
  await run('S2-06d','默认未公开乙院总码及点位',async()=>{denied(await scan(b.code),404);denied(await scan(pb.code),404)})
  await run('S2-07a','业主总码与点位精确定位',async()=>{verifyPrivate(await scan(a.code,ownerA),a.id,null);verifyPrivate(await scan(p1.code,ownerA),a.id,p1.id)})
  await run('S2-07b','业主可读取本院未公开点位',async()=>verifyPrivate(await scan(p2.code,ownerA),a.id,p2.id))
  await run('S2-08a','管家同码与业主定位同一设施',async()=>verifyPrivate(await scan(p1.code,managerA),a.id,p1.id))
  await run('S2-08b','授权管家跨院扫码需先确认院身份，禁止直接带错点位',async()=>{const x=ok(await scan(pb.code,managerA));keys(x,['visibility','yard','roles']);assert.equal(x.visibility,'select-context');assert.equal(x.yard.id,b.id);assert.deepEqual(x.roles,['manager']);verifyPrivate(await scan(pb.code,managerB),b.id,pb.id)})
  await run('S2-08c','外院登录身份仅见公开资料或通用失败',async()=>{verifyPublic(await scan(p1.code,otherB));denied(await scan(p2.code,otherB),404);denied(await scan(pb.code,ownerA),404)})
  await run('S2-08d','双角色无上下文只返回可选院与角色',async()=>{const x=ok(await scan(p1.code,{s:dual}));keys(x,['visibility','yard','roles']);assert.equal(x.visibility,'select-context');assert.deepEqual(new Set(x.roles),new Set(['owner','manager']))})
  await run('S2-08e','停码即使有本院权限也不可读取',async()=>denied(await scan(old,ownerA),404))
  await run('S2-07c','扫码本身无请求生成',async()=>{
    assert.equal(ok(await req('/api/requests',ownerA)).requests.length,0)
    assert.equal(ok(await req('/api/requests',otherB)).requests.length,0)
  })
  await run('S2-10a','业主带点位发起，并返回真实编号及非授权状态',async()=>{data=make(p1.id);receipt=ok(await req('/api/requests',{...ownerA,method:'POST',body:data}),201);assert.equal(receipt.replayed,false);assert.equal(receipt.request.pointId,p1.id);assert.equal(receipt.request.status,'awaiting-reply');assert.equal(receipt.request.authorization,false);assert.ok(receipt.request.id);assert.equal(receipt.request.createdBy,owner.identity.id)})
  await run('S2-10b','业主回查同编号、管家待办对应',async()=>{const x=ok(await req('/api/requests',ownerA)).requests;assert.equal(x.length,1);assert.equal(x[0].id,receipt.request.id);const m=ok(await req('/api/home',managerA));assert.equal(m.todos.filter(y=>y.id===receipt.request.id).length,1);assert.equal(m.requestCount,1)})
  await run('S2-10c','乙院请求、待办均不混入甲院',async()=>{assert.deepEqual(ok(await req('/api/requests',otherB)).requests,[]);assert.deepEqual(ok(await req('/api/home',managerB)).todos,[])})
  await run('S2-11a','原内容重试返回原编号且仅一笔',async()=>{const r=ok(await req('/api/requests',{...ownerA,method:'POST',body:data}));assert.equal(r.replayed,true);assert.equal(r.request.id,receipt.request.id);assert.equal(ok(await req('/api/requests',ownerA)).requests.length,1)})
  await run('S2-11b','原提交编号不能写入另一内容',async()=>{denied(await req('/api/requests',{...ownerA,method:'POST',body:{...data,title:'QA 修改内容'}}),409);assert.equal(ok(await req('/api/requests',ownerA)).requests.length,1)})
  await run('S2-10d','外院点位写入拒绝且零新增',async()=>{denied(await req('/api/requests',{...ownerA,method:'POST',body:make(pb.id)}),400);assert.equal(ok(await req('/api/requests',ownerA)).requests.length,1)})
  await run('S2-10e','空标题/无效日期/额外授权字段不入库',async()=>{
    for(const body of [make(p1.id,{title:'  '}),make(p1.id,{desiredDate:'2030-02-31'}),make(p1.id,{authorization:true})])denied(await req('/api/requests',{...ownerA,method:'POST',body}),400)
    assert.equal(ok(await req('/api/requests',ownerA)).requests.length,1)
  })
  await run('S2-10f','管家身份不得替业主发起安排',async()=>{denied(await req('/api/requests',{...managerA,method:'POST',body:make(p1.id)}),403);denied(await req('/api/requests',{...dualManager,method:'POST',body:make(p1.id)}),403);assert.equal(ok(await req('/api/requests',ownerA)).requests.length,1)})
  await run('S2-11c','两并发同一请求只写一次',async()=>{
    collision=make(p2.id)
    const responses=await Promise.all([req('/api/requests',{...ownerA,method:'POST',body:collision}),req('/api/requests',{...ownerA,method:'POST',body:collision})])
    assert.deepEqual(responses.map(x=>x.status).sort(),[200,201])
    assert.equal(responses[0].data.request.id,responses[1].data.request.id)
    assert.equal(ok(await req('/api/requests',ownerA)).requests.length,2)
  })
  await run('S2-09a','联系留言与安排独立，回查沟通记录但不发起请求',async()=>{
    contact={body:'QA 沟通留言，不构成安排',clientRequestId:randomUUID()}
    const c=ok(await req('/api/contact',{...ownerA,method:'POST',body:contact}),201)
    assert.ok(c.message.id);assert.equal(c.replayed,false)
    assert.equal(ok(await req('/api/contact',managerA)).messages[0].id,c.message.id)
    assert.equal(ok(await req('/api/requests',ownerA)).requests.length,2)
    assert.equal(ok(await req('/api/contact',managerB)).messages.length,0)
  })
  await run('S2-09b','联系重试一次；编号改内容拒绝',async()=>{
    const c=ok(await req('/api/contact',{...ownerA,method:'POST',body:contact}))
    assert.equal(c.replayed,true)
    denied(await req('/api/contact',{...ownerA,method:'POST',body:{...contact,body:'QA 修改沟通'}}),409)
    assert.equal(ok(await req('/api/contact',ownerA)).messages.length,1)
  })
  await run('S2-18a','合成 fixture 撤角色旧登录立即失权（非管理界面实测）',async()=>{
    // Direct edit only against the local synthetic fixture to exercise the server's current-membership check.
    app.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run(third.identity.id,a.id,'owner')
    denied(await req('/api/home',act(third,a.id,'owner')),403)
    denied(await req('/api/requests',{...act(third,a.id,'owner'),method:'POST',body:make(p1.id)}),403)
    assert.deepEqual(ok(await req('/api/yards',{s:third})).yards,[])
  })
  await run('S3-07a','合成 fixture 整院撤回优先于已发布点位（非发布 UI 实测）',async()=>{
    app.db.prepare('UPDATE yards SET public_enabled=0 WHERE id=?').run(a.id)
    try{denied(await scan(a.code),404);denied(await scan(p1.code),404);verifyPrivate(await scan(p1.code,ownerA),a.id,p1.id)}
    finally{app.db.prepare('UPDATE yards SET public_enabled=1 WHERE id=?').run(a.id)}
  })
  await run('S2-01e','退出后旧登录失效',async()=>{ok(await req('/api/logout',{s:guest,method:'POST'}));denied(await req('/api/me',{s:guest}),401)})
  await run('S2-17a','服务重启仍查到两笔原请求，幂等键及二维码持久化',async()=>{
    await stop();await start(true,dbPath)
    owner=await login('demo-owner');ownerA=act(owner,a.id,'owner')
    assert.equal(owner.yards[0].code,a.code)
    const x=ok(await req('/api/requests',ownerA)).requests
    assert.equal(x.length,2);assert.ok(x.some(y=>y.id===receipt.request.id))
    const r=ok(await req('/api/requests',{...ownerA,method:'POST',body:data}))
    assert.equal(r.request.id,receipt.request.id);assert.equal(r.replayed,true)
  })
  await stop()
  await run('S2-16a','非演示库拒绝演示数据模式复用',async()=>{
    assert.throws(()=>createApp({demo:false,dbPath}),/mode mismatch/i)
  })
  await start(false,join(dir,'production-fixture.sqlite'))
  await run('S2-16b','非 demo 环境健康状态及真实微信尚未配置',async()=>{
    const h=ok(await req('/api/health'));assert.equal(h.demo,false);assert.equal(h.wechatConfigured,false)
    denied(await req('/api/wechat/session',{method:'POST',body:{code:'synthetic-not-live'}}),503)
  })
  await run('S2-16c','非 demo 模式不可枚举或登录演示身份',async()=>{
    denied(await req('/api/demo/identities'),404)
    denied(await req('/api/demo/session',{method:'POST',body:{identityId:'demo-owner'}}),404)
  })
} catch(e){failed++;rows.push({id:'SETUP',detail:'测试运行前提或生命周期失败',state:'FAIL',error:String(e.message)})}
finally{
  try{await stop()}finally{rmSync(dir,{recursive:true,force:true})}
}
for(const row of rows) console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,platform:process.platform,scope:'synthetic isolated loopback HTTP',wechatDeviceVerified:false}}))
if(failed)process.exitCode=1
