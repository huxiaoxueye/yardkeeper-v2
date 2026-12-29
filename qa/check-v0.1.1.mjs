import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApp } from '../backend/server.mjs'
const app=createApp({demo:true,dbPath:':memory:'})
await new Promise((r,j)=>{app.server.once('error',j);app.server.listen(0,'127.0.0.1',r)})
const base='http://127.0.0.1:'+app.server.address().port
const rows=[];let passed=0,failed=0
const key=()=>randomUUID()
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
function success(r){assert.ok(r.status>=200&&r.status<300,JSON.stringify(r));return r.data}
function deny(r,status){if(status)assert.equal(r.status,status,JSON.stringify(r.data));else assert.ok(r.status>=400&&r.status<500,JSON.stringify(r));return r.data}
function conflict(r){deny(r,409)}
const ctx=(s,yard,role)=>({s,yard,role})
const login=async id=>success(await req('/api/demo/session',{method:'POST',body:{identityId:id}}))
const detail=async (r,c)=>success(await req('/api/requests/'+r.id,c))
const today=async s=>success(await req('/api/today',{s,role:'manager'}))
async function create(c,value={}){
  const r=success(await req('/api/requests',{...c,method:'POST',body:{title:'QA 合成服务请求',description:'QA 无费用授权',clientRequestId:key(),...value}}))
  assert.equal(r.request.authorization,false);assert.ok(r.request.id);return r.request
}
function action(r,c,name,fields={}){
  return req('/api/requests/'+r.id+'/'+name,{...c,method:'POST',body:{clientRequestId:key(),expectedVersion:r.version,...fields}})
}
function sameCore(r,o){assert.equal(r.id,o.id);assert.equal(r.status,o.status);assert.equal(r.version,o.version);assert.equal(r.scheduledDate,o.scheduledDate);assert.equal(r.assignedManagerId,o.assignedManagerId)}
function noAuthorization(r){assert.equal(r.authorization,false);assert.equal(r.notificationState,'not-configured')}
function countById(t,id){return t.items.filter(x=>x.id===id)}
function schedule(r,date,managerId){
  const rows=app.db.prepare('SELECT request_id,scheduled_date,manager_id FROM request_schedules WHERE request_id=?').all(r.id)
  if(date===null){assert.equal(rows.length,0);return}
  assert.equal(rows.length,1);assert.equal(rows[0].scheduled_date,date)
  if(managerId)assert.equal(rows[0].manager_id,managerId)
}

let owner,manager,other,dual,third,guest,oldHandoffCommand
let oa,ob,ma,mb,doa,dma,ot,va,vb,noDate,wrong,declined,withdrawn,oldRace,otherRace,hand,blockedHand,stale,awaiting
const known='2030-01-05', changed='2030-01-06'
try{
  owner=await login('demo-owner');manager=await login('demo-manager');other=await login('demo-owner-other');dual=await login('demo-dual');third=await login('demo-owner-third');guest=await login('demo-visitor')
  oa=ctx(owner,'yard-a','owner');ob=ctx(other,'yard-b','owner');ma=ctx(manager,'yard-a','manager');mb=ctx(manager,'yard-b','manager');doa=ctx(dual,'yard-a','owner');dma=ctx(dual,'yard-a','manager');ot=ctx(third,'yard-a','owner')
  await run('L-03a','业主新请求带期望日期、负责人与预计回复期限，不自动排期或授权',async()=>{
    va=await create(oa,{pointId:'point-a1',desiredDate:known,title:'QA 甲院事项'})
    assert.equal(va.status,'awaiting-reply');assert.equal(va.assignedManagerId,manager.identity.id)
    assert.equal(va.scheduledDate,null);assert.equal(va.desiredDate,known)
    assert.ok(Number.isInteger(va.version)&&va.version>=1);assert.ok(va.replyDueAt);assert.ok(va.assignedManagerName)
    noAuthorization(va)
    const d=await detail(va,oa);sameCore(d.request,va)
    assert.ok(Array.isArray(d.events))
  })
  await run('L-01a','两院请求跨院今日聚合，院内读取仍严格分开',async()=>{
    vb=await create(ob,{pointId:'point-b1',desiredDate:known,title:'QA 乙院事项'})
    const t=await today(manager)
    for(const [r,yard] of [[va,'yard-a'],[vb,'yard-b']]){
      const matches=countById(t,r.id);assert.equal(matches.length,1);assert.equal(matches[0].yard.id,yard);assert.equal(matches[0].category,'needs-reply');assert.ok(matches[0].nextAction)
    }
    assert.equal(t.counts.needsReply,2)
    assert.deepEqual(success(await req('/api/requests',ma)).requests.map(x=>x.id),[va.id])
    assert.deepEqual(success(await req('/api/requests',mb)).requests.map(x=>x.id),[vb.id])
  })
  await run('L-02a','无乙院身份的双角色管家聚合不见乙院',async()=>{
    const t=await today(dual);assert.ok(t.items.every(x=>x.yard.id==='yard-a'));assert.ok(!t.items.some(x=>x.id===vb.id))
    deny(await req('/api/today',{s:owner,role:'manager'}));deny(await req('/api/today',{s:guest,role:'manager'}))
  })
  await run('L-05a','同院号无授权及外院请求不能读取或接受',async()=>{
    deny(await req('/api/requests/'+vb.id,dma));deny(await req('/api/requests/'+va.id,mb))
    deny(await action(vb,dma,'reply',{action:'accept',date:known}))
    sameCore((await detail(vb,ob)).request,vb)
  })
  await run('L-06a','同院业主/非当前责任人不得接受请求',async()=>{
    deny(await action(va,oa,'reply',{action:'accept',date:known}))
    deny(await action(va,dma,'reply',{action:'accept',date:known}))
    sameCore((await detail(va,oa)).request,va)
  })
  await run('L-04a','接单明确原期望日期，唯一日程状态与事实分离',async()=>{
    const c=await action(va,ma,'reply',{action:'accept',date:known})
    va=success(c).request;assert.equal(va.status,'accepted');assert.equal(va.scheduledDate,known);noAuthorization(va);schedule(va,known,manager.identity.id)
    const t=await today(manager);assert.equal(countById(t,va.id).length,1);assert.equal(countById(t,va.id)[0].category,'scheduled')
    const d=await detail(va,oa);assert.ok(d.events.length>=2);sameCore(d.request,va)
  })
  await run('L-08a','已接单提出改期保留原日期，等待业主确认',async()=>{
    va=success(await action(va,ma,'reply',{action:'propose',date:changed,text:'QA 需改期'})).request
    assert.equal(va.status,'reschedule-proposed');assert.equal(va.scheduledDate,known);assert.equal(va.proposalDate,changed);noAuthorization(va);schedule(va,known,manager.identity.id)
    const t=await today(manager);assert.equal(countById(t,va.id).length,1);assert.equal(countById(t,va.id)[0].category,'waiting-owner')
  })
  await run('L-12a','其他同院业主不能决定原创建者改期，外院亦拒绝',async()=>{
    deny(await action(va,ot,'decide-reschedule',{decision:'approve'}));deny(await action(va,ob,'decide-reschedule',{decision:'approve'}))
    sameCore((await detail(va,oa)).request,va)
  })
  await run('L-09a','原创建者批准特定改期版本后才替换日期',async()=>{
    const old=va
    va=success(await action(va,oa,'decide-reschedule',{decision:'approve'})).request
    assert.equal(va.status,'accepted');assert.equal(va.scheduledDate,changed);assert.ok(va.version>old.version);noAuthorization(va);schedule(va,changed,manager.identity.id)
    const d=await detail(va,ma);assert.ok(d.events.some(e=>e.actorId===owner.identity.id&&e.toDate===changed))
    assert.equal(countById(await today(manager),va.id).length,1)
    deny(await action(old,oa,'decide-reschedule',{decision:'approve'}),409)
  })
  await run('L-10a','已接单再提日期并拒绝，原安排保留',async()=>{
    va=success(await action(va,ma,'reply',{action:'propose',date:'2030-01-07'})).request
    assert.equal(va.scheduledDate,changed)
    va=success(await action(va,oa,'decide-reschedule',{decision:'reject',reason:'QA 保留原日期'})).request
    assert.equal(va.status,'accepted');assert.equal(va.scheduledDate,changed);assert.equal(va.proposalDate,null);noAuthorization(va)
  })
  await run('L-04b','缺期望日期不允许直接空排期，管家给出日期后待明确同意',async()=>{
    noDate=await create(oa,{title:'QA 未选日期'})
    assert.equal(noDate.desiredDate,null)
    deny(await action(noDate,ma,'reply',{action:'accept'}))
    noDate=success(await action(noDate,ma,'reply',{action:'accept',date:known})).request
    assert.equal(noDate.status,'reschedule-proposed');assert.equal(noDate.scheduledDate,null);assert.equal(noDate.proposalDate,known)
    noDate=success(await action(noDate,oa,'decide-reschedule',{decision:'reject'})).request
    assert.equal(noDate.status,'awaiting-reply');assert.equal(noDate.scheduledDate,null)
  })
  await run('L-04c','已有明确日期但管家另选日，不能暗改原请求',async()=>{
    wrong=await create(oa,{desiredDate:known,title:'QA 日期差异'})
    wrong=success(await action(wrong,ma,'reply',{action:'accept',date:changed})).request
    assert.equal(wrong.status,'reschedule-proposed');assert.equal(wrong.scheduledDate,null)
    wrong=success(await action(wrong,oa,'decide-reschedule',{decision:'approve'})).request
    assert.equal(wrong.status,'accepted');assert.equal(wrong.scheduledDate,changed);noAuthorization(wrong)
  })
  await run('L-11a','并发批准同改期只发生一次，旧版本不能重写',async()=>{
    let p=await create(oa,{desiredDate:known,title:'QA 并发改期'})
    p=success(await action(p,ma,'reply',{action:'propose',date:changed})).request
    const responses=await Promise.all([action(p,oa,'decide-reschedule',{decision:'approve'}),action(p,oa,'decide-reschedule',{decision:'approve'})])
    assert.equal(responses.filter(r=>r.status>=200&&r.status<300).length,1)
    assert.equal(responses.filter(r=>r.status===409).length,1)
    const d=await detail(p,oa);assert.equal(d.request.status,'accepted');assert.equal(d.request.scheduledDate,changed)
    assert.equal(d.request.version,p.version+1)
    assert.equal(countById(await today(manager),p.id).length,1)
  })
  await run('L-07a','同提交号同内容重复接单幂等，不重新增加版本和事件',async()=>{
    let r=await create(oa,{desiredDate:known,title:'QA 接单幂等'})
    const cmd={action:'accept',date:known,expectedVersion:r.version,clientRequestId:key()}
    const call=()=>action(r,ma,'reply',cmd)
    const out=await Promise.all([call(),call()])
    assert.ok(out.every(o=>o.status>=200&&o.status<300),JSON.stringify(out));assert.equal(out.filter(o=>o.data.replayed).length,1)
    const d=await detail(r,oa)
    assert.equal(d.request.version,r.version+1);assert.equal(d.request.scheduledDate,known);schedule(d.request,known,manager.identity.id)
    assert.equal(countById(await today(manager),r.id).length,1)
    conflict(await action(r,ma,'reply',{...cmd,date:changed}))
  })
  await run('L-13a','未接单原创建者可撤回，原记录保留且无日程',async()=>{
    withdrawn=await create(oa,{desiredDate:known,title:'QA 等待撤回'})
    deny(await action(withdrawn,ot,'withdraw'))
    withdrawn=success(await action(withdrawn,oa,'withdraw',{reason:'QA 无需处理'})).request
    assert.equal(withdrawn.status,'withdrawn');assert.equal(withdrawn.scheduledDate,null);noAuthorization(withdrawn);schedule(withdrawn,null)
    assert.equal(countById(await today(manager),withdrawn.id).length,0)
    const d=await detail(withdrawn,oa);assert.equal(d.request.status,'withdrawn')
  })
  await run('L-14a','已接单不可按未接单撤回，原日期仍在',async()=>{
    deny(await action(va,oa,'withdraw'));sameCore((await detail(va,oa)).request,va)
  })
  await run('L-15a','撤回和接单并发仅一个结果，不能同时撤回及安排',async()=>{
    for(let i=0;i<4;i++){
      const r=await create(oa,{desiredDate:known,title:'QA 竞态 '+i})
      const accept=()=>action(r,ma,'reply',{action:'accept',date:known})
      const withdraw=()=>action(r,oa,'withdraw')
      const out=await Promise.all(i%2?[withdraw(),accept()]:[accept(),withdraw()])
      assert.equal(out.filter(x=>x.status>=200&&x.status<300).length,1)
      assert.equal(out.filter(x=>x.status===409).length,1)
      const d=(await detail(r,oa)).request
      assert.ok(['accepted','withdrawn'].includes(d.status));assert.equal(d.version,r.version+1)
      if(d.status==='accepted'){assert.equal(d.scheduledDate,known);assert.equal(countById(await today(manager),r.id).length,1);schedule(d,known,manager.identity.id)}
      else{assert.equal(d.scheduledDate,null);assert.equal(countById(await today(manager),r.id).length,0);schedule(d,null)}
      noAuthorization(d)
    }
  })
  await run('L-16a','管家拒绝需说明，原请求保留、不排程',async()=>{
    declined=await create(oa,{desiredDate:known,title:'QA 无法接单'})
    deny(await action(declined,ma,'reply',{action:'decline'}))
    declined=success(await action(declined,ma,'reply',{action:'decline',text:'QA 当前无法安排'})).request
    assert.equal(declined.status,'declined');assert.equal(declined.scheduledDate,null);assert.equal(declined.replyText,'QA 当前无法安排');noAuthorization(declined)
  })
  await run('L-18a','沟通留言不能更改已排期、状态、授权与版本',async()=>{
    success(await req('/api/contact',{...oa,method:'POST',body:{body:'QA 问询',clientRequestId:key()}}))
    sameCore((await detail(va,oa)).request,va)
  })
  await run('L-19a','接单额外费用/授权字段无效，不能因请求扩大授权',async()=>{
    const r=await create(oa,{desiredDate:known,title:'QA 不得授权'})
    deny(await action(r,ma,'reply',{action:'accept',date:known,authorization:true,feeLimit:1000}),400)
    const d=(await detail(r,oa)).request;sameCore(d,r);noAuthorization(d)
  })
  await run('L-03b','人为时间夹具产生已逾期请求，今日列表仍可追踪',async()=>{
    stale=await create(oa,{desiredDate:known,title:'QA 逾期尚未回复'})
    app.db.prepare('UPDATE requests SET reply_due_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z',stale.id)
    const d=(await detail(stale,oa)).request;assert.equal(d.overdue,true);assert.equal(d.status,'awaiting-reply')
    const t=await today(manager);assert.ok(t.counts.overdue>=1);const hit=countById(t,stale.id);assert.equal(hit.length,1);assert.equal(hit[0].overdue,true)
  })
  await run('L-06b','本人兼任管家不得切换身份接单本人发起请求',async()=>{
    const r=await create(doa,{desiredDate:known,title:'QA 兼任本人发起'})
    assert.notEqual(r.assignedManagerId,dual.identity.id)
    deny(await action(r,dma,'reply',{action:'accept',date:known}))
    deny(await action(r,ma,'handoff',{toManagerId:dual.identity.id}))
    sameCore((await detail(r,doa)).request,r)
  })
  await run('L-17a','业主与责任人均可查看同一版本的请求及事实',async()=>{
    const one=await detail(va,oa),two=await detail(va,ma);sameCore(one.request,two.request);assert.deepEqual(one.events,two.events)
  })
  await run('L-H01','当前院有权管家可选择同院有效接收者',async()=>{
    const result=success(await req('/api/managers',ma))
    assert.ok(result.managers.some(x=>x.id===manager.identity.id));assert.ok(result.managers.some(x=>x.id===dual.identity.id))
    assert.ok(!result.managers.some(x=>x.id===other.identity.id))
  })
  await run('L-H02','提出转交后原负责人保留，待接收人可追踪；他人无权接收',async()=>{
    hand=await create(oa,{desiredDate:known,title:'QA 转交'})
    const old=hand
    oldHandoffCommand={toManagerId:dual.identity.id,reason:'QA 同院协作',expectedVersion:hand.version,clientRequestId:key()}
    hand=success(await action(hand,ma,'handoff',oldHandoffCommand)).request
    assert.equal(hand.assignedManagerId,old.assignedManagerId);assert.equal(hand.pendingHandoff.toManagerId,dual.identity.id)
    assert.ok(hand.pendingHandoff.id)
    assert.ok(countById(await today(manager),hand.id).some(x=>x.category==='needs-reply'))
    assert.ok(countById(await today(dual),hand.id).some(x=>x.category==='accept-handoff'))
    deny(await req('/api/handoffs/'+hand.pendingHandoff.id+'/accept',{...ma,method:'POST',body:{expectedVersion:hand.version,clientRequestId:key()}}))
    const unchanged=(await detail(hand,oa)).request;assert.equal(unchanged.assignedManagerId,manager.identity.id)
  })
  await run('L-H03','指定接收者确认才变更责任；重复接收同编号只生效一次',async()=>{
    const old=hand, id=hand.pendingHandoff.id
    const body={expectedVersion:hand.version,clientRequestId:key()}
    const call=()=>req('/api/handoffs/'+id+'/accept',{...dma,method:'POST',body})
    const out=await Promise.all([call(),call()])
    assert.ok(out.every(x=>x.status>=200&&x.status<300),JSON.stringify(out));assert.equal(out.filter(x=>x.data.replayed).length,1)
    hand=(await detail(old,oa)).request
    assert.equal(hand.assignedManagerId,dual.identity.id);assert.equal(hand.pendingHandoff,null);assert.equal(hand.version,old.version+1)
    assert.equal(countById(await today(manager),hand.id).length,0)
    assert.ok(countById(await today(dual),hand.id).some(x=>x.category==='needs-reply'))
    deny(await action(hand,ma,'reply',{action:'accept',date:known}))
    hand=success(await action(hand,dma,'reply',{action:'accept',date:known})).request
    assert.equal(hand.status,'accepted');noAuthorization(hand)
  })
  await run('L-H03b','转交前原命令回执重放不会再次转交、覆盖责任人或改变原日程',async()=>{
    const before=(await detail(hand,oa)).request
    const eventCount=app.db.prepare('SELECT COUNT(*) AS n FROM request_events WHERE request_id=?').get(hand.id).n
    const replay=await action(hand,ma,'handoff',oldHandoffCommand)
    if(replay.status>=200&&replay.status<300){assert.equal(replay.data.replayed,true);assert.equal(replay.data.historicalReceipt,true);assert.equal(replay.data.currentVersion,before.version);assert.deepEqual(replay.data.request.allowedActions,[])}
    else deny(replay)
    const after=(await detail(hand,oa)).request
    sameCore(after,before)
    assert.equal(after.pendingHandoff,null);assert.equal(after.assignedManagerId,dual.identity.id)
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM request_events WHERE request_id=?').get(hand.id).n,eventCount)
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM request_handoffs WHERE request_id=? AND status='pending'").get(hand.id).n,0)
    schedule(after,known,dual.identity.id)
  })
  await run('L-H04','跨院无有效目标、本人或撤权目标不能接收；保留原责任',async()=>{
    let r=await create(ob,{desiredDate:known,title:'QA 乙院转交'})
    deny(await action(r,mb,'handoff',{toManagerId:dual.identity.id}))
    sameCore((await detail(r,ob)).request,r)
    r=await create(oa,{desiredDate:known,title:'QA 待转交撤权'})
    r=success(await action(r,ma,'handoff',{toManagerId:dual.identity.id})).request
    app.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run(dual.identity.id,'yard-a','manager')
    try{
      deny(await req('/api/handoffs/'+r.pendingHandoff.id+'/accept',{...dma,method:'POST',body:{expectedVersion:r.version,clientRequestId:key()}}))
      const d=(await detail(r,oa)).request;assert.equal(d.assignedManagerId,manager.identity.id)
      assert.ok(countById(await today(manager),r.id).length)
    }finally{app.db.prepare('UPDATE memberships SET active=1 WHERE identity_id=? AND yard_id=? AND role=?').run(dual.identity.id,'yard-a','manager')}
  })
  await run('L-02b','合成撤除乙院管家权限后跨院今日不能残留私有事项',async()=>{
    app.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-b','manager')
    try{const t=await today(manager);assert.ok(t.items.every(x=>x.yard.id!=='yard-b'));deny(await req('/api/requests',mb))}
    finally{app.db.prepare('UPDATE memberships SET active=1 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-b','manager')}
  })
  await run('L-02c','原责任资格失效的未结请求，在本院仍有效管家今日中显示待核对且不自动接单',async()=>{
    const r=await create(oa,{desiredDate:known,title:'QA 原责任撤权'})
    assert.equal(r.assignedManagerId,manager.identity.id)
    app.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-a','manager')
    try{
      const t=await today(dual);const hit=countById(t,r.id)
      assert.equal(hit.length,1);assert.equal(hit[0].category,'needs-assignment');assert.ok(t.counts.needsAssignment>=1);assert.match(hit[0].nextAction,/责任管家/)
      assert.equal(hit[0].assignedManagerId,manager.identity.id);assert.equal(hit[0].scheduledDate,null)
      const home=success(await req('/api/home',dma));assert.ok(home.todos.some(x=>x.id===r.id&&x.kind==='needs-assignment'));assert.ok(home.needsAssignmentCount>=1)
      deny(await action(r,ma,'reply',{action:'accept',date:known}));deny(await action(r,dma,'reply',{action:'accept',date:known}))
      const detailR=(await detail(r,oa)).request;assert.equal(detailR.assignedManagerId,manager.identity.id);assert.equal(detailR.status,'awaiting-reply');schedule(detailR,null)
      assert.ok(hit[0].allowedActions.includes('claim-assignment'))
      const cmd={clientRequestId:key(),expectedVersion:detailR.version}
      const responses=await Promise.all([action(detailR,dma,'claim-assignment',cmd),action(detailR,dma,'claim-assignment',cmd)])
      assert.ok(responses.every(r=>r.status>=200&&r.status<300),JSON.stringify(responses));assert.equal(responses.filter(x=>x.data.replayed).length,1)
      const claimed=(await detail(r,oa)).request
      assert.equal(claimed.assignedManagerId,dual.identity.id);assert.equal(claimed.status,'awaiting-reply');assert.equal(claimed.version,detailR.version+1)
      assert.ok(new Date(claimed.replyDueAt).getTime()>Date.now());schedule(claimed,null);noAuthorization(claimed)
      const eventRows=(await detail(r,oa)).events
      assert.ok(eventRows.some(e=>e.kind==='assignment-claimed'&&e.actorId===dual.identity.id&&e.nextVersion===claimed.version))
    }finally{app.db.prepare('UPDATE memberships SET active=1 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-a','manager')}
  })
  await run('L-02d','创建时无有效责任人，后有有效管家只能待核对而非自动分配',async()=>{
    const toggle=(id,active)=>app.db.prepare('UPDATE memberships SET active=? WHERE identity_id=? AND yard_id=? AND role=?').run(active,id,'yard-a','manager')
    toggle(manager.identity.id,0);toggle(dual.identity.id,0)
    try{
      const r=await create(oa,{desiredDate:known,title:'QA 无责任人'})
      assert.equal(r.assignedManagerId,null);assert.equal(r.scheduledDate,null);noAuthorization(r)
      const ownerHome=success(await req('/api/home',oa))
      assert.match(JSON.stringify(ownerHome.risks),/责任|分配|核对/)
      toggle(dual.identity.id,1)
      const t=await today(dual);const hit=countById(t,r.id)
      assert.equal(hit.length,1);assert.equal(hit[0].category,'needs-assignment');assert.equal(hit[0].assignedManagerId,null)
      deny(await action(r,dma,'reply',{action:'accept',date:known}))
      const d=(await detail(r,oa)).request;assert.equal(d.version,r.version);assert.equal(d.assignedManagerId,null);schedule(d,null)
      const claimed=success(await action(r,dma,'claim-assignment')).request
      assert.equal(claimed.assignedManagerId,dual.identity.id);assert.equal(claimed.version,r.version+1);assert.equal(claimed.status,'awaiting-reply')
      assert.ok(new Date(claimed.replyDueAt).getTime()>Date.now());schedule(claimed,null)
    }finally{toggle(manager.identity.id,1);toggle(dual.identity.id,1)}
  })
  await run('L-H05','已有有效责任管家不得抢接，同院与跨院均不能新增责任版本',async()=>{
    const r=await create(oa,{desiredDate:known,title:'QA 有效责任'})
    assert.equal(r.assignedManagerId,manager.identity.id)
    deny(await action(r,dma,'claim-assignment'));deny(await action(r,mb,'claim-assignment'));deny(await action(r,oa,'claim-assignment'))
    sameCore((await detail(r,oa)).request,r)
  })
  await run('L-H06','仍有效的待接收人优先明确接收转交，不能另走抢接；原日程和历史保持',async()=>{
    let r=await create(oa,{desiredDate:known,title:'QA 既有转交接收'})
    r=success(await action(r,ma,'reply',{action:'accept',date:known})).request
    r=success(await action(r,ma,'handoff',{toManagerId:dual.identity.id})).request
    const hid=r.pendingHandoff.id
    app.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-a','manager')
    try{
      const t=await today(dual);const hit=countById(t,r.id)
      assert.equal(hit.length,1);assert.equal(hit[0].category,'accept-handoff')
      assert.ok(!hit[0].allowedActions.includes('claim-assignment'))
      deny(await action(r,dma,'claim-assignment'))
      const got=success(await req('/api/handoffs/'+hid+'/accept',{...dma,method:'POST',body:{expectedVersion:r.version,clientRequestId:key()}})).request
      assert.equal(got.assignedManagerId,dual.identity.id);assert.equal(got.scheduledDate,known);assert.equal(got.status,'accepted')
      schedule(got,known,dual.identity.id);noAuthorization(got)
    }finally{app.db.prepare('UPDATE memberships SET active=1 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-a','manager')}
  })
  await run('L-H07','已排期责任资格失效时显式接手只更换负责人、不改日期或生成新日程',async()=>{
    let r=await create(oa,{desiredDate:known,title:'QA 现有日程接手'})
    r=success(await action(r,ma,'reply',{action:'accept',date:known})).request
    app.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-a','manager')
    try{
      const t=await today(dual);const hit=countById(t,r.id);assert.equal(hit.length,1);assert.equal(hit[0].category,'needs-assignment')
      const claimed=success(await action(r,dma,'claim-assignment')).request
      assert.equal(claimed.status,'accepted');assert.equal(claimed.scheduledDate,known);assert.equal(claimed.version,r.version+1)
      schedule(claimed,known,dual.identity.id);noAuthorization(claimed)
    }finally{app.db.prepare('UPDATE memberships SET active=1 WHERE identity_id=? AND yard_id=? AND role=?').run(manager.identity.id,'yard-a','manager')}
  })
  await run('L-H08','原负责人及既有转交接收人均失效，显式接手保留历史并取消失效转交',async()=>{
    let r=await create(oa,{desiredDate:known,title:'QA 原负责人和接收者都失效'})
    r=success(await action(r,ma,'reply',{action:'accept',date:known})).request
    r=success(await action(r,ma,'handoff',{toManagerId:dual.identity.id})).request
    const hid=r.pendingHandoff.id
    const toggle=(id,active)=>app.db.prepare('UPDATE memberships SET active=? WHERE identity_id=? AND yard_id=? AND role=?').run(active,id,'yard-a','manager')
    // Only a synthetic test role is added to exercise a third authorized manager.
    app.db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(third.identity.id,'yard-a','manager')
    toggle(manager.identity.id,0);toggle(dual.identity.id,0)
    try{
      const c=ctx(third,'yard-a','manager')
      const t=await today(third),hit=countById(t,r.id)
      assert.equal(hit.length,1);assert.equal(hit[0].category,'needs-assignment');assert.ok(hit[0].allowedActions.includes('claim-assignment'))
      const got=success(await action(r,c,'claim-assignment')).request
      assert.equal(got.assignedManagerId,third.identity.id);assert.equal(got.pendingHandoff,null);assert.equal(got.status,'accepted');assert.equal(got.scheduledDate,known)
      assert.equal(app.db.prepare('SELECT status FROM request_handoffs WHERE id=?').get(hid).status,'cancelled')
      schedule(got,known,third.identity.id)
      const e=(await detail(got,oa)).events
      assert.ok(e.some(x=>x.kind==='handoff-proposed'));assert.ok(e.some(x=>x.kind==='assignment-claimed'&&x.actorId===third.identity.id))
      toggle(dual.identity.id,1)
      deny(await req('/api/handoffs/'+hid+'/accept',{...dma,method:'POST',body:{clientRequestId:key(),expectedVersion:got.version}}))
      assert.equal((await detail(got,oa)).request.assignedManagerId,third.identity.id)
    }finally{
      toggle(manager.identity.id,1);toggle(dual.identity.id,1)
      app.db.prepare("DELETE FROM memberships WHERE identity_id=? AND yard_id=? AND role='manager'").run(third.identity.id,'yard-a')
    }
  })
}catch(e){failed++;rows.push({id:'SETUP',detail:'前提异常',state:'FAIL',error:e.message})}
finally{await app.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'candidate isolated synthetic SQLite loopback HTTP',realWeChat:false}}))
if(failed)process.exitCode=1
