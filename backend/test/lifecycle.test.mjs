import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../server.mjs'
async function running(t,opts={demo:true}) {
  const a=createApp(opts)
  t.after(()=>a.close())
  await new Promise(r=>a.server.listen(0,'127.0.0.1',r))
  const base='http://127.0.0.1:'+a.server.address().port
  async function api(path,login,role,yard,body){
    const headers={}
    if(login)headers.Authorization='Bearer '+login.token
    if(role)headers['X-Role']=role
    if(yard)headers['X-Yard-Id']=yard
    if(body)headers['Content-Type']='application/json'
    const r=await fetch(base+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined})
    return {status:r.status,b:await r.json()}
  }
  const login=async identityId=>(await api('/api/demo/session',null,null,null,{identityId})).b
  const owner=await login('demo-owner'),second=await login('demo-owner-third'),manager=await login('demo-manager'),dual=await login('demo-dual'),other=await login('demo-owner-other')
  const future=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10)
  let seq=0
  function request(creator=owner,yard='yard-a',date=future(30)){
    return api('/api/requests',creator,'owner',yard,{title:'联系安排'+(++seq),description:'演示',clientRequestId:'req'+seq,desiredDate:date})
  }
  function command(r,action,who,role,body,yard='yard-a',key='act'+(++seq),version=r.version) {
    return api('/api/requests/'+r.id+'/'+action,who,role,yard,{...body,clientRequestId:key,expectedVersion:version})
  }
  return {...a,api,owner,second,manager,dual,other,future,request,command}
}
test('assigned manager and aggregation, unauthenticated notifications, no authority',async t=>{
  const a=await running(t)
  const a1=(await a.request()).b.request,b1=(await a.request(a.other,'yard-b')).b.request
  assert.equal(a1.assignedManagerId,'demo-manager'); assert.equal(b1.assignedManagerId,'demo-manager')
  assert.equal(a1.notificationState,'not-configured');assert.equal(a1.authorization,false)
  assert.equal(a1.version,1);assert.equal(a1.status,'awaiting-reply');assert.equal(a1.scheduledDate,null)
  const today=(await a.api('/api/today',a.manager,'manager')).b
  assert.equal(today.counts.needsReply,2);assert.deepEqual(new Set(today.items.map(x=>x.yard.id)),new Set(['yard-a','yard-b']))
  const restricted=(await a.api('/api/today',a.dual,'manager')).b
  assert.deepEqual(restricted.items,[])
  assert.equal((await a.api('/api/today',a.owner,'owner')).status,403)
  a.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=?').run('demo-manager','yard-b')
  assert.equal((await a.api('/api/today',a.manager,'manager')).b.items.length,1)
})
test('accept requested date, simultaneous requests, unique schedule and owner restrictions',async t=>{
  const a=await running(t)
  const r=(await a.request()).b.request
  assert.equal((await a.command(r,'reply',a.owner,'owner',{action:'accept'})).status,403)
  assert.equal((await a.command(r,'reply',a.dual,'manager',{action:'accept'})).status,403)
  const r1=await a.command(r,'reply',a.manager,'manager',{action:'accept'},'yard-a','accept1')
  assert.equal(r1.status,200);const accepted=r1.b.request
  assert.equal(accepted.version,2);assert.equal(accepted.status,'accepted');assert.equal(accepted.scheduledDate,r.desiredDate)
  assert.equal(accepted.authorization,false)
  const replay=await a.command(r,'reply',a.manager,'manager',{action:'accept'},'yard-a','accept1')
  assert.equal(replay.status,200);assert.equal(replay.b.replayed,true);assert.deepEqual(replay.b.request,r1.b.request)
  const stale=await a.command(r,'reply',a.manager,'manager',{action:'accept'},'yard-a','accept2')
  assert.equal(stale.status,409);assert.equal(stale.b.error.currentVersion,2)
  assert.equal((await a.command(accepted,'withdraw',a.owner,'owner',{})).status,409)
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM request_schedules').get().n,1)
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM request_events').get().n,2)
})
test('reschedule existing date; reject keeps original, approve changes same schedule',async t=>{
  const a=await running(t),r=(await a.request()).b.request
  const accepted=(await a.command(r,'reply',a.manager,'manager',{action:'accept'})).b.request
  const p=(await a.command(accepted,'reply',a.manager,'manager',{action:'propose',date:a.future(31),text:'改期建议'})).b.request
  assert.equal(p.status,'reschedule-proposed');assert.equal(p.scheduledDate,r.desiredDate);assert.equal(p.proposalDate,a.future(31))
  assert.equal((await a.api('/api/today',a.manager,'manager')).b.counts.waitingOwner,1)
  assert.equal((await a.command(p,'decide-reschedule',a.second,'owner',{decision:'approve'})).status,403)
  assert.equal((await a.command(p,'decide-reschedule',a.other,'owner',{decision:'approve'},'yard-b')).status,404)
  const rejected=(await a.command(p,'decide-reschedule',a.owner,'owner',{decision:'reject',reason:'原日期可靠'})).b.request
  assert.equal(rejected.status,'accepted');assert.equal(rejected.scheduledDate,r.desiredDate);assert.equal(rejected.proposalDate,null)
  assert.equal((await a.command(p,'decide-reschedule',a.owner,'owner',{decision:'approve'})).status,409)
  const p2=(await a.command(rejected,'reply',a.manager,'manager',{action:'propose',date:a.future(32)})).b.request
  const approved=(await a.command(p2,'decide-reschedule',a.owner,'owner',{decision:'approve'})).b.request
  assert.equal(approved.scheduledDate,a.future(32));assert.equal(approved.authorization,false)
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM request_schedules').get().n,1)
  const e=(await a.api('/api/requests/'+r.id,a.owner,'owner','yard-a')).b.events
  assert.deepEqual(e.map(x=>x.kind),['created','accepted','reschedule-proposed','reschedule-rejected','reschedule-proposed','reschedule-approved'])
  assert.equal(e[5].fromDate,r.desiredDate);assert.equal(e[5].toDate,a.future(32));assert.equal(e[5].actorId,'demo-owner')
})
test('initial proposed date and withdrawal race produce no false schedules',async t=>{
  const a=await running(t),r=(await a.request(a.owner,'yard-a',null)).b.request
  const p=(await a.command(r,'reply',a.manager,'manager',{action:'accept',date:a.future(31)})).b.request
  assert.equal(p.status,'reschedule-proposed');assert.equal(p.scheduledDate,null)
  const rejected=(await a.command(p,'decide-reschedule',a.owner,'owner',{decision:'reject'})).b.request
  assert.equal(rejected.status,'awaiting-reply')
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM request_schedules').get().n,0)
  const r2=(await a.request()).b.request
  const results=await Promise.all([a.command(r2,'reply',a.manager,'manager',{action:'accept'}),a.command(r2,'withdraw',a.owner,'owner',{reason:'不再安排'})])
  assert.equal(results.filter(x=>x.status===200).length,1);assert.equal(results.filter(x=>x.status===409).length,1)
  const latest=(await a.api('/api/requests/'+r2.id,a.owner,'owner','yard-a')).b.request
  assert.ok(['accepted','withdrawn'].includes(latest.status));assert.equal(a.db.prepare('SELECT COUNT(*) n FROM request_schedules WHERE request_id=?').get(r2.id).n,latest.status==='accepted'?1:0)
})
test('handoff requires distinct active manager and preserves old assignment until receipt',async t=>{
  const a=await running(t),r=(await a.request()).b.request
  assert.equal((await a.command(r,'handoff',a.manager,'manager',{toManagerId:'demo-owner-other'})).status,400)
  const p=(await a.command(r,'handoff',a.manager,'manager',{toManagerId:'demo-dual'})).b.request
  assert.equal(p.assignedManagerId,'demo-manager')
  assert.equal(p.pendingHandoff.toManagerId,'demo-dual')
  assert.equal((await a.api('/api/today',a.dual,'manager')).b.counts.acceptHandoff,1)
  const path='/api/handoffs/'+p.pendingHandoff.id+'/accept',body={clientRequestId:'handoff1',expectedVersion:p.version}
  assert.equal((await a.api(path,a.manager,'manager','yard-a',body)).status,403)
  const r1=await a.api(path,a.dual,'manager','yard-a',body)
  assert.equal(r1.status,200);assert.equal(r1.b.request.assignedManagerId,'demo-dual');assert.equal(r1.b.request.pendingHandoff,null)
  assert.equal((await a.api(path,a.dual,'manager','yard-a',body)).b.replayed,true)
  assert.equal((await a.command(r1.b.request,'reply',a.manager,'manager',{action:'accept'})).status,403)
  assert.equal((await a.command(r1.b.request,'reply',a.dual,'manager',{action:'accept'})).b.request.status,'accepted')
})
test('unknown future schema rejected without erasing stored demo data',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'yk-mig-')),path=join(dir,'db.sqlite')
  try{
    const x=createApp({demo:true,dbPath:path})
    const code=x.db.prepare('SELECT code FROM scan_codes LIMIT 1').get().code
    await x.close()
    const raw=new DatabaseSync(path);raw.prepare('INSERT INTO schema_migrations VALUES (?,?,?)').run(12,new Date().toISOString(),'unknown');raw.close()
    assert.throws(()=>createApp({demo:true,dbPath:path}),/Unsupported/)
    const verify=new DatabaseSync(path);assert.equal(verify.prepare('SELECT code FROM scan_codes WHERE code=?').get(code).code,code);verify.close()
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('review missing responsible manager and explicit eligible claim; no silent takeover',async t=>{
  const a=await running(t),r=(await a.request()).b.request
  assert.equal(r.yardId,'yard-a')
  assert.equal((await a.command(r,'claim-assignment',a.dual,'manager',{})).status,409)
  const accepted=(await a.command(r,'reply',a.manager,'manager',{action:'accept'})).b.request
  a.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=?').run('demo-manager','yard-a')
  const review=(await a.api('/api/today',a.dual,'manager')).b
  assert.equal(review.counts.needsAssignment,1);assert.equal(review.items[0].category,'needs-assignment')
  assert.ok(review.items[0].allowedActions.includes('claim-assignment'))
  const ownerHome=(await a.api('/api/home',a.owner,'owner','yard-a')).b
  assert.equal(ownerHome.needsAssignmentCount,1);assert.equal(ownerHome.risks[0].id,r.id)
  assert.equal((await a.command(accepted,'claim-assignment',a.other,'owner',{},'yard-b')).status,404)
  const claimer=await a.command(accepted,'claim-assignment',a.dual,'manager',{},'yard-a','claim1')
  assert.equal(claimer.status,200);assert.equal(claimer.b.request.assignedManagerId,'demo-dual')
  assert.equal(claimer.b.request.scheduledDate,accepted.scheduledDate)
  assert.equal(claimer.b.request.authorization,false)
  assert.equal((await a.command(accepted,'claim-assignment',a.dual,'manager',{},'yard-a','claim1')).b.replayed,true)
  assert.equal(a.db.prepare('SELECT manager_id FROM request_schedules WHERE request_id=?').get(r.id).manager_id,'demo-dual')
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM request_schedules').get().n,1)
})
test('old successful receipt historical after actual transfer; old manager cannot perform new writes',async t=>{
  const a=await running(t),r=(await a.request()).b.request
  const accepted=(await a.command(r,'reply',a.manager,'manager',{action:'accept'},'yard-a','original')).b.request
  const h=(await a.command(accepted,'handoff',a.manager,'manager',{toManagerId:'demo-dual'})).b.request
  const migrated=(await a.api('/api/handoffs/'+h.pendingHandoff.id+'/accept',a.dual,'manager','yard-a',{clientRequestId:'accepted-handoff',expectedVersion:h.version})).b.request
  const historical=await a.command(r,'reply',a.manager,'manager',{action:'accept'},'yard-a','original')
  assert.equal(historical.status,200);assert.equal(historical.b.historicalReceipt,true);assert.equal(historical.b.currentVersion,migrated.version)
  assert.equal(historical.b.request.version,accepted.version);assert.deepEqual(historical.b.request.allowedActions,[])
  assert.equal((await a.command(migrated,'reply',a.manager,'manager',{action:'propose',date:a.future(33)})).status,403)
  assert.equal(a.db.prepare('SELECT version FROM requests WHERE id=?').get(r.id).version,migrated.version)
})
test('active pending handoff must be accepted by designated manager despite former membership revocation',async t=>{
  const a=await running(t),r=(await a.request()).b.request
  const h=(await a.command(r,'handoff',a.manager,'manager',{toManagerId:'demo-dual'})).b.request
  a.db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=?').run('demo-manager','yard-a')
  const rows=(await a.api('/api/today',a.dual,'manager')).b.items
  assert.equal(rows[0].category,'accept-handoff')
  assert.equal(rows[0].allowedActions.includes('claim-assignment'),false)
  assert.equal((await a.command(h,'claim-assignment',a.dual,'manager',{})).status,409)
  const got=await a.api('/api/handoffs/'+h.pendingHandoff.id+'/accept',a.dual,'manager','yard-a',{clientRequestId:'accepted-handoff',expectedVersion:h.version})
  assert.equal(got.status,200);assert.equal(got.b.request.assignedManagerId,'demo-dual')
})

test('request list and today read a fixed number of statements per populated yard',async t=>{
  const a=await running(t)
  await a.request()
  await a.request(a.other,'yard-b')
  const prepare=a.db.prepare.bind(a.db)
  let count=0
  a.db.prepare=sql=>{count++;return prepare(sql)}
  async function counts(n){
    const result=[]
    for(const [path,login,role] of [['/api/requests',a.owner,'owner'],['/api/home',a.owner,'owner'],['/api/today',a.manager,'manager']]){
      count=0
      const {status,b}=await a.api(path,login,role,'yard-a')
      assert.equal(status,200)
      result.push(count)
      if(b.requests){assert.equal(b.requests.length,n);assert.ok(b.requests.every(r=>r.yardId==='yard-a'))}
      if(path==='/api/home')assert.equal(b.requestCount,n)
      if(path==='/api/today')assert.equal(b.items.length,n+1)
    }
    return result
  }
  const first=await counts(1)
  for(let i=0;i<12;i++)assert.equal((await a.request()).status,201)
  assert.deepEqual(await counts(13),first)
})
test('batched roles match detail through pending transfer, dual-role creator and yard-specific revocation',async t=>{
  const a=await running(t)
  const r=(await a.request()).b.request
  const self=(await a.request(a.dual)).b.request
  const other=(await a.request(a.other,'yard-b')).b.request
  const transfer=(await a.command(r,'handoff',a.manager,'manager',{toManagerId:'demo-dual'})).b.request
  async function check(who,role,yard,ids){
    const {status,b}=await a.api('/api/requests',who,role,yard)
    assert.equal(status,200)
    assert.deepEqual(new Set(b.requests.map(x=>x.id)),new Set(ids))
    for(const row of b.requests){
      const detail=await a.api('/api/requests/'+row.id,who,role,yard)
      assert.equal(detail.status,200)
      assert.deepEqual(row,detail.b.request)
    }
    return b.requests
  }
  const list=await check(a.manager,'manager','yard-a',[r.id,self.id])
  assert.equal(list.find(x=>x.id===r.id).pendingHandoff.id,transfer.pendingHandoff.id)
  assert.ok(!list.find(x=>x.id===self.id).allowedActions.includes('handoff'))
  assert.ok((await check(a.dual,'manager','yard-a',[r.id,self.id])).find(x=>x.id===r.id).allowedActions.includes('accept-handoff'))
  a.db.prepare("UPDATE memberships SET active=0 WHERE identity_id='demo-manager' AND yard_id='yard-a'").run()
  assert.equal((await a.api('/api/requests',a.manager,'manager','yard-a')).status,403)
  const ownerRows=await check(a.owner,'owner','yard-a',[r.id,self.id])
  assert.ok(ownerRows.every(x=>x.needsAssignment&&x.assignedManagerName===r.assignedManagerName))
  assert.equal((await check(a.manager,'manager','yard-b',[other.id]))[0].assignedManagerActive,true)
  assert.deepEqual((await a.api('/api/today',a.manager,'manager')).b.items.map(x=>x.id),[other.id])
})
