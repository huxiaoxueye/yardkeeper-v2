import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createApp} from '../backend/server.mjs'
import {serviceAuthorization,serviceScope} from '../backend/onboarding.mjs'
const app=createApp({demo:true,dbPath:':memory:'})
await new Promise((r,j)=>{app.server.once('error',j);app.server.listen(0,'127.0.0.1',r)})
const base='http://127.0.0.1:'+app.server.address().port
const db=app.db,rows=[];let passed=0,failed=0
async function run(id,detail,fn){try{await fn();passed++;rows.push({id,detail,state:'PASS'})}catch(e){failed++;rows.push({id,detail,state:'FAIL',error:String(e.message)})}}
async function req(path,{s,role,yard,method='GET',body}={}){
  const headers={}
  if(s?.token)headers.Authorization='Bearer '+s.token
  if(role)headers['X-Role']=role
  if(yard)headers['X-Yard-Id']=yard
  if(body!==undefined){headers['Content-Type']='application/json';body=JSON.stringify(body)}
  const r=await fetch(base+path,{method,headers,body,signal:AbortSignal.timeout(5000)})
  assert.equal(r.headers.get('cache-control'),'no-store')
  return {status:r.status,data:await r.json()}
}
function ok(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r));else assert.ok(r.status>=200&&r.status<300,JSON.stringify(r));return r.data}
function deny(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r));else assert.ok(r.status>=400&&r.status<500,JSON.stringify(r));return r.data}
const ctx=(s,yard,role)=>({s,yard,role})
const login=async id=>ok(await req('/api/demo/session',{method:'POST',body:{identityId:id}}))
const post=(path,c,body={})=>req(path,{...c,method:'POST',body:{clientRequestId:randomUUID(),...body}})
const get=(path,c)=>req(path,c)
const current=async c=>ok(await get('/api/onboarding',c)).onboarding
const transition=(kind,id,op,c,body={})=>post('/api/'+kind+'/'+id+'/'+op,c,kind==='handover'?{expectedContentRevision:1,...body}:body)
const years={effectiveFrom:'2020-01-01',effectiveTo:'2099-01-01'}
const scan=(code,c)=>get('/api/scan/'+code,c)
let owner,other,manager,dual,visitor,yard1,yard2,ma,mb,oa,ob,z1,z2,p1,p2,q1,h1,h2,m,code1,pointCode,sensitiveCode,oldPub,newPub,settingsKey
function hitems(){return [{pointId:p1.id,kind:'existing-damage',note:'QA 合成接手前旧损'},{pointId:p2.id,kind:'not-inspected',note:'QA 未检查原因'}]}
function mitems(){return [{pointId:p1.id,serviceCode:'garden',scopeDescription:'合成约定观察服务',pricingKind:'included',frequency:'每周一次',feeLimitMinor:12000,acceptanceMode:'owner'},{pointId:p2.id,serviceCode:'security',scopeDescription:'合成安防排除项',pricingKind:'excluded',frequency:'',feeLimitMinor:0,acceptanceMode:'manager'}]}
const noAuth=y=>assert.equal(serviceAuthorization(db,y).effective,false)
function pub(o,t,s){assert.deepEqual(Object.keys(o).sort(),['summary','title','visibility']);assert.deepEqual(o,{visibility:'public',title:t,summary:s})}
try {
 owner=await login('demo-owner');other=await login('demo-owner-other');manager=await login('demo-manager');dual=await login('demo-dual');visitor=await login('demo-visitor')
 await run('S3-01a','管家全局接手建两独立演示院，业主/访客不能建院；同人自任确认业主拒绝',async()=>{
  deny(await post('/api/onboarding',{s:owner,role:'manager'},{name:'QA 不得建院',ownerId:'demo-owner-other'}))
  deny(await post('/api/onboarding',{s:visitor,role:'manager'},{name:'QA 访客',ownerId:'demo-owner'}))
  deny(await post('/api/onboarding',{s:dual,role:'manager'},{name:'QA 自任确认业主',ownerId:'demo-dual'}))
  const create={name:'QA 合成院落甲',ownerId:owner.identity.id,clientRequestId:'qa-create-a'}
  const a=ok(await post('/api/onboarding',{s:manager,role:'manager'},create),201)
  yard1=a.yard.id;ma=ctx(manager,yard1,'manager');oa=ctx(owner,yard1,'owner')
  const b=ok(await post('/api/onboarding',{s:manager,role:'manager'},{name:'QA 合成院落乙',ownerId:other.identity.id}),201)
  yard2=b.yard.id;mb=ctx(manager,yard2,'manager');ob=ctx(other,yard2,'owner')
  assert.notEqual(yard1,yard2);assert.equal(a.onboarding.status,'draft');assert.equal(a.onboarding.authorizationEffective,false)
  const replay=ok(await post('/api/onboarding',{s:manager,role:'manager'},create),200);assert.equal(replay.yard.id,yard1);assert.equal(replay.replayed,true)
  deny(await post('/api/onboarding',{s:manager,role:'manager'},{...create,name:'QA 改原内容'}),409)
  assert.equal(ok(await get('/api/yards',{s:owner})).yards.filter(x=>x.id===yard1).length,1)
  assert.ok(!ok(await get('/api/yards',{s:owner})).yards.some(x=>x.id===yard2))
  deny(await get('/api/onboarding',ctx(owner,yard2,'owner')))
 })
 await run('S3-01a2','可选演示业主名单按全局及本院有效身份过滤，不泄露无权限人员',async()=>{
  const list=ok(await get('/api/onboarding/demo-owners',{s:manager,role:'manager'})).owners
  assert.ok(list.some(x=>x.id===owner.identity.id));assert.ok(!list.some(x=>x.id===manager.identity.id||x.id===visitor.identity.id))
  const inA=ok(await get('/api/onboarding/eligible-owners',ma));assert.equal(inA.yardId,yard1);assert.deepEqual(inA.owners.map(x=>x.id),[owner.identity.id])
  deny(await get('/api/onboarding/eligible-owners',oa));deny(await get('/api/onboarding/eligible-owners',ctx(other,yard1,'manager')))
 })
 await run('S3-01b','草稿阶段全院不能直接启用，无服务授权及随机码',async()=>{
  deny(await post('/api/onboarding/activate',ma),409)
  noAuth(yard1)
  const y=ok(await get('/api/yards',{s:manager})).yards.find(y=>y.id===yard1);assert.equal(y.code,null)
  assert.equal(ok(await get('/api/public-intros',oa)).publicEnabled,false)
 })
 await run('S3-01c','两院分区点位分别登记，同名短号跨院独立、院内重复拒绝',async()=>{
  z1=ok(await post('/api/zones',ma,{name:'合成花园'})).zone
  z2=ok(await post('/api/zones',mb,{name:'合成花园'})).zone
  assert.notEqual(z1.id,z2.id)
  p1=ok(await post('/api/points',ma,{zoneId:z1.id,name:'QA 私有花架名',type:'garden',shortNo:'P1'})).point
  p2=ok(await post('/api/points',ma,{zoneId:z1.id,name:'QA 受限门锁',type:'lock',shortNo:'P2'})).point
  q1=ok(await post('/api/points',mb,{zoneId:z2.id,name:'QA 乙院点位',type:'garden',shortNo:'P1'})).point
  assert.equal(p1.code,null);assert.equal(p2.code,null);assert.equal(p1.status,'not-recorded')
  deny(await post('/api/points',ma,{zoneId:z2.id,name:'错误院',type:'garden',shortNo:'P3'}),404)
  deny(await post('/api/points',ma,{zoneId:z1.id,name:'重复短号',type:'garden',shortNo:'P1'}),409)
  assert.deepEqual(new Set(ok(await get('/api/zones',ma)).points.map(x=>x.id)),new Set([p1.id,p2.id]))
  assert.deepEqual(ok(await get('/api/zones',mb)).points.map(x=>x.id),[q1.id])
 })
 await run('S3-02a','现状损坏和未检查必须有事实原因；跨院点位拒绝并不生成新版本',async()=>{
  deny(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:p1.id,kind:'existing-damage',note:''}]}),400)
  deny(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:q1.id,kind:'normal',note:''}]}),404)
  assert.equal(ok(await get('/api/handover',ma)).versions.length,0)
 })
 await run('S3-02b','现状部分草稿可以保存，但遗漏点位不能提交；后续版本替代草稿',async()=>{
  const old=ok(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:p1.id,kind:'normal',note:''}]})).version
  deny(await transition('handover',old.id,'submit',ma),409)
  h1=ok(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:hitems()})).version
  assert.equal(h1.revision,old.revision+1)
  const list=ok(await get('/api/handover',ma)).versions;assert.equal(list.find(x=>x.id===old.id).state,'superseded')
  deny(await transition('handover',old.id,'submit',ma),409)
 })
 await run('S3-02c','指定业主只能对提交版决定，管家不能自批；退回保留原事实',async()=>{
  deny(await transition('handover',h1.id,'confirm',oa),409)
  h1=ok(await transition('handover',h1.id,'submit',ma)).version
  deny(await transition('handover',h1.id,'confirm',ma))
  deny(await transition('handover',h1.id,'confirm',ob))
  deny(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:hitems()}),409)
  deny(await transition('handover',h1.id,'return',oa),400)
  const result=ok(await transition('handover',h1.id,'return',oa,{reason:'QA 请核实旧损'}))
  assert.equal(result.version.state,'returned');assert.equal(result.version.reason,'QA 请核实旧损')
  assert.equal(result.onboarding.authorizationEffective,false)
 })
 await run('S3-02d','新版交接两个事实、两客户端并发确认仅一次，不自动产生服务或请求',async()=>{
  h2=ok(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:hitems()})).version
  h2=ok(await transition('handover',h2.id,'submit',ma)).version
  const results=await Promise.all([transition('handover',h2.id,'confirm',oa),transition('handover',h2.id,'confirm',oa)])
  assert.equal(results.filter(x=>x.status===201).length,1);assert.equal(results.filter(x=>x.status===409).length,1)
  const final=ok(await get('/api/handover',oa)).versions[0];assert.equal(final.state,'confirmed');assert.equal(final.confirmedBy,owner.identity.id)
  assert.ok(final.items.some(x=>x.kind==='existing-damage'&&x.note==='QA 合成接手前旧损'))
  assert.ok(final.items.some(x=>x.kind==='not-inspected'))
  assert.equal(ok(await get('/api/requests',oa)).requests.length,0);noAuth(yard1)
  deny(await post('/api/onboarding/activate',ma),409)
 })
 await run('S3-03a','委托费用分/时间及不管理金额校验；现状确认不能自动确认委托',async()=>{
  assert.equal(ok(await get('/api/mandates',oa)).versions.length,0)
  deny(await post('/api/mandates',ma,{...years,items:[{...mitems()[0],feeLimitMinor:10.5}]}),400)
  deny(await post('/api/mandates',ma,{...years,items:[{...mitems()[1],feeLimitMinor:1}]}),400)
  deny(await post('/api/mandates',ma,{effectiveFrom:'2099-01-01',effectiveTo:'2020-01-01',items:mitems()}),400)
  assert.equal(ok(await get('/api/mandates',oa)).versions.length,0)
 })
 await run('S3-03b','分别委托所有点位，提交确认后仍需管家启用；费用上限不是支付',async()=>{
  m=ok(await post('/api/mandates',ma,{...years,items:mitems()})).version
  m=ok(await transition('mandates',m.id,'submit',ma)).version
  deny(await transition('mandates',m.id,'confirm',ma))
  const cmd={clientRequestId:'qa-mandate-confirm'}
  const d=ok(await transition('mandates',m.id,'confirm',oa,cmd),201)
  const retry=ok(await transition('mandates',m.id,'confirm',oa,cmd),200)
  assert.equal(retry.replayed,true);assert.equal(retry.version.id,m.id)
  assert.equal(d.onboarding.status,'ready');assert.equal(d.onboarding.authorizationEffective,false)
  assert.equal(d.version.items.find(x=>x.pointId===p1.id).feeLimitMinor,12000);noAuth(yard1)
 })
 await run('S3-04a','管家启用前先校验责任有效；失效不可启用，恢复后生成唯一随机短号',async()=>{
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='owner'").run(yard1,owner.identity.id)
  try{deny(await post('/api/onboarding/activate',ma),409);noAuth(yard1)}
  finally{db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='owner'").run(yard1,owner.identity.id)}
  const activate={clientRequestId:'qa-activation'}
  const r=ok(await post('/api/onboarding/activate',ma,activate),201)
  assert.equal(r.wechatCodeConfigured,false);assert.equal(r.onboarding.status,'active');assert.equal(r.onboarding.authorizationEffective,true)
  const retry=ok(await post('/api/onboarding/activate',ma,activate),200);assert.equal(retry.replayed,true)
  const y=ok(await get('/api/yards',{s:manager})).yards.find(x=>x.id===yard1);code1=y.code
  const pp=ok(await get('/api/points',ma)).points;pointCode=pp.find(x=>x.id===p1.id).code;sensitiveCode=pp.find(x=>x.id===p2.id).code
  for(const c of [code1,pointCode,sensitiveCode])assert.match(c,/^[A-Za-z0-9_-]{20}$/)
  assert.equal(new Set([code1,pointCode,sensitiveCode]).size,3)
  assert.equal(ok(await get('/api/yards',{s:manager})).yards.find(x=>x.id===yard2).code,null)
  deny(await post('/api/onboarding/activate',ma),409)
 })
 await run('S3-04b','服务范围读取分套餐内与不管理；添加新条目或重写已确认旧版拒绝',async()=>{
  assert.equal(serviceAuthorization(db,yard1).effective,true)
  const s=serviceScope(db,yard1,p1.id,'garden');assert.equal(s.allowed,true);assert.equal(s.requiresSeparateApproval,false)
  const excluded=serviceScope(db,yard1,p2.id,'security');assert.equal(excluded.allowed,false);assert.equal(excluded.requiresSeparateApproval,true)
  assert.equal(serviceScope(db,yard1,q1.id,'garden').allowed,false)
  deny(await post('/api/points',ma,{zoneId:z1.id,name:'新点位',type:'garden',shortNo:'P3'}),409)
  deny(await post('/api/mandates',ma,{...years,items:mitems()}),409)
  deny(await post('/api/handover',ma,{custodyDeclaration:'none',custodyReason:'',custody:[],items:hitems()}),409)
  assert.equal(ok(await get('/api/handover',oa)).versions[0].state,'confirmed')
 })
 await run('S3-05a','已启用同码三身份：业主、管家内部点位，匿名/外院默认不公开',async()=>{
  for(const c of [oa,ma]){const x=ok(await scan(pointCode,c));assert.equal(x.visibility,'private');assert.equal(x.point.id,p1.id);assert.equal(x.yard.id,yard1)}
  deny(await scan(pointCode),404);deny(await scan(pointCode,ob),404);deny(await scan(code1),404)
 })
 await run('S3-05b','开关须业主，公开草稿不可直读，管家预览不能替业主确认',async()=>{
  deny(await post('/api/public-settings',ma,{enabled:true}))
  settingsKey={enabled:true,clientRequestId:'qa-enable-public'}
  assert.equal(ok(await post('/api/public-settings',oa,settingsKey)).publicEnabled,true)
  oldPub=ok(await post('/api/public-intros',ma,{pointId:p1.id,title:'QA 公开景物名称',summary:'QA 公开景物介绍'})).version
  deny(await scan(pointCode),404)
  oldPub=ok(await transition('public-intros',oldPub.id,'preview',ma)).version
  deny(await transition('public-intros',oldPub.id,'publish',ma,{privacyConfirmed:true}))
  deny(await transition('public-intros',oldPub.id,'publish',oa,{privacyConfirmed:true}),409)
  deny(await scan(pointCode),404)
 })
 await run('S3-06a','业主本人预览、明确隐私审核后发布，只投影公开标题简介',async()=>{
  oldPub=ok(await transition('public-intros',oldPub.id,'preview',oa)).version
  deny(await transition('public-intros',oldPub.id,'publish',oa,{privacyConfirmed:false}),400)
  oldPub=ok(await transition('public-intros',oldPub.id,'publish',oa,{privacyConfirmed:true})).version
  assert.equal(oldPub.state,'published')
  pub(ok(await scan(pointCode)),oldPub.title,oldPub.summary)
  pub(ok(await scan(pointCode,ob)),oldPub.title,oldPub.summary)
  const privateData=ok(await scan(pointCode,oa));assert.equal(privateData.point.name,'QA 私有花架名');assert.notEqual(privateData.point.name,oldPub.title)
  deny(await scan(code1),404)
 })
 await run('S3-06b','新公开草稿及预览保持原已发布内容，旧版不可再发布',async()=>{
  newPub=ok(await post('/api/public-intros',oa,{pointId:p1.id,title:'QA 新公开名称',summary:'QA 新的介绍'})).version
  pub(ok(await scan(pointCode)),oldPub.title,oldPub.summary)
  newPub=ok(await transition('public-intros',newPub.id,'preview',oa)).version
  pub(ok(await scan(pointCode)),oldPub.title,oldPub.summary)
  deny(await transition('public-intros',oldPub.id,'publish',oa,{privacyConfirmed:true}),409)
  newPub=ok(await transition('public-intros',newPub.id,'publish',oa,{privacyConfirmed:true})).version
  pub(ok(await scan(pointCode)),newPub.title,newPub.summary)
 })
 await run('S3-06c','受限点位及明显私有字段/照片引用禁止公开，草稿不跨院',async()=>{
  deny(await post('/api/public-intros',oa,{pointId:q1.id,title:'QA 错院',summary:'QA 公开'}),404)
  deny(await post('/api/public-intros',oa,{pointId:p1.id,title:'QA 私有照片',summary:'QA 公开',privateAttachmentId:'private'}),400)
  const v=ok(await post('/api/public-intros',oa,{pointId:p2.id,title:'QA 不可公开受限设施',summary:'QA 仅演示'})).version
  const pv=ok(await transition('public-intros',v.id,'preview',oa)).version
  deny(await transition('public-intros',pv.id,'publish',oa,{privacyConfirmed:true}),403)
  deny(await scan(sensitiveCode),404)
 })
 await run('S3-07a','从源站撤回立即停止匿名/外院读取，不影响授权人员内部点位',async()=>{
  const r=ok(await transition('public-intros',newPub.id,'withdraw',oa)).version;assert.equal(r.state,'withdrawn')
  deny(await scan(pointCode),404);deny(await scan(pointCode,ob),404)
  assert.equal(ok(await scan(pointCode,ma)).point.id,p1.id)
 })
 await run('S3-07b','整院关闭撤下总码和点位公开；重开及重放旧开启命令均不复活',async()=>{
  const publish=async(pointId,title)=>{let v=ok(await post('/api/public-intros',oa,{pointId,title,summary:'QA 公开介绍'})).version;v=ok(await transition('public-intros',v.id,'preview',oa)).version;return ok(await transition('public-intros',v.id,'publish',oa,{privacyConfirmed:true})).version}
  const top=await publish(null,'QA 总码简介'),site=await publish(p1.id,'QA 点位简介')
  assert.equal(ok(await scan(code1)).title,top.title);assert.equal(ok(await scan(pointCode)).title,site.title)
  assert.equal(ok(await post('/api/public-settings',oa,{enabled:false})).publicEnabled,false)
  deny(await scan(code1),404);deny(await scan(pointCode),404)
  const old=ok(await post('/api/public-settings',oa,settingsKey),200);assert.equal(old.replayed,true)
  assert.equal(ok(await get('/api/public-intros',oa)).publicEnabled,false);deny(await scan(code1),404)
  assert.equal(ok(await post('/api/public-settings',oa,{enabled:true})).publicEnabled,true)
  deny(await scan(code1),404);deny(await scan(pointCode),404)
  assert.ok(ok(await get('/api/public-intros',oa)).versions.every(v=>v.state!=='published'))
 })
 await run('S3-08a','公开回执后成员撤权，旧会话及重放不能获取私有院，服务资格失效',async()=>{
  db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id=? AND role='owner'").run(yard1,owner.identity.id)
  try{
    deny(await get('/api/handover',oa),403);deny(await post('/api/public-settings',oa,settingsKey),403)
    deny(await scan(pointCode,oa),404);noAuth(yard1)
  }finally{db.prepare("UPDATE memberships SET active=1 WHERE yard_id=? AND identity_id=? AND role='owner'").run(yard1,owner.identity.id)}
 })
 await run('S3-07c','尚未启动接手的历史演示院，现有合法业主仍可撤下旧公开资料',async()=>{
  const legacy=ctx(owner,'yard-a','owner'), y=ok(await get('/api/yards',{s:owner})).yards.find(x=>x.id==='yard-a')
  assert.equal(ok(await scan(y.code)).visibility,'public')
  assert.equal((await current(legacy)).ownerId,null)
  ok(await post('/api/public-settings',legacy,{enabled:false}));deny(await scan(y.code),404)
  ok(await post('/api/public-settings',legacy,{enabled:true}));deny(await scan(y.code),404)
 })
 await run('S3-08b','另院仍草稿、未有误操作、外键一致',async()=>{
  assert.equal((await current(mb)).status,'draft');noAuth(yard2)
  assert.equal(ok(await get('/api/handover',mb)).versions.length,0);assert.equal(ok(await get('/api/mandates',mb)).versions.length,0)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{await app.close()}
for(const row of rows)console.log(JSON.stringify(row))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'actual synthetic local HTTP; internal random tokens, not WeChat QR or field verification'}}))
if(failed)process.exitCode=1
