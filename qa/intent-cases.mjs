import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
export async function intentCases({run,mc,oc,y,dual,ctx,login,get,post,ok,deny,day,snapshot,db,advance}){
 const path='/api/mandate-intents',read=async c=>ok(await get(path,c)),send=(c,b)=>post(path,c,b)
 const device={...oc,s:await login('demo-owner')}
 const old=()=>snapshot().filter(([name])=>!name.startsWith('mandate_intent'))
 const before=old(),{base}=await read(mc)
 assert.ok(base.impact.pendingFinance&&base.impact.occurrences&&base.impact.custody)
 const draft=(kind='change')=>({clientRequestId:randomUUID(),action:'create',baseDigest:base.digest,proposal:{
  kind,effectiveDate:day(),endDate:kind==='terminate'?null:day(40),reason:'合成方案',
  items:kind==='terminate'?[]:base.mandate.items.map(({pointId,serviceCode},i)=>({pointId,serviceCode,scope:'合成范围',frequency:'共2次',amountMinor:i?null:0})),
  handback:kind==='terminate'?'拟清点钥匙，待核实':null,unresolved:kind==='terminate'?'事项与金额待核实':null}})
 const cmd=({id,version,revision,digest},action,data={})=>({id,version,revision,digest,action,baseDigest:base.digest,clientRequestId:randomUUID(),...data})
 const find=async(c,r)=>(await read(c)).intents.find(i=>i.id===r.id)
 const move=async(c,r,a,data)=>ok(await send(c,cmd(r,a,data)))
 const ack={acknowledged:true}
 for(const kind of ['change','renew','terminate'])await run('MI-'+kind,'本人草稿、双设备退回重修、同版双方阅核与关闭、撤回',async()=>{
  const b=draft(kind),r=ok(await send(mc,b))
  assert.deepEqual(ok(await send(mc,b)),r)
  deny(await send(mc,{...b,proposal:{...b.proposal,reason:'另一请求'}}),409)
  assert.equal(await find(oc,r),undefined)
  deny(await send(oc,cmd(r,'submit',ack)),403)
  deny(await send(mc,cmd(r,'submit')),400)
  const sent=await move(mc,r,'submit',ack)
  deny(await send(mc,cmd(sent,'review',ack)),403)
  deny(await send(y.oc,cmd(sent,'review',ack)),409)
  const s=snapshot()
  assert.equal((await find(oc,r)).state,'submitted');assert.deepEqual(snapshot(),s)
  const returned=await move(device,sent,'return',{reason:'请修改范围'})
  deny(await send(oc,cmd(sent,'review',ack)),409)
  const revised=await move(mc,returned,'revise',{proposal:{...b.proposal,reason:'合成新修订'}})
  assert.equal((await find(oc,r)).revisions.length,1)
  const next=await move(mc,revised,'submit',ack)
  assert.notEqual(next.digest,sent.digest)
  deny(await send(device,cmd(next,'review',{...ack,digest:sent.digest})),409)
  const review=cmd(next,'review',ack)
  const race=await Promise.all([send(oc,review),send(device,{...review,clientRequestId:randomUUID()})])
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
  const seen=ok(race.find(r=>r.status===200))
  assert.equal(seen.state,'reviewed')
  const view=await find(oc,r)
  assert.equal(view.revisions.length,2);assert.equal(view.revisions[0].requiresSeparateSignature,true)
  assert.deepEqual(view.revisions[1].proposal,b.proposal)
  assert.equal((await move(mc,seen,'close')).state,'closed')
  const alternative=ok(await send(oc,draft(kind)))
  const pending=await move(oc,alternative,'submit',ack)
  assert.equal((await move(oc,pending,'withdraw')).state,'withdrawn')
  deny(await send(mc,cmd(pending,'review',ack)),409)
 })
 await run('MI04','金额、日期、身份、交还、基准和无执行入口',async()=>{
  for(const amountMinor of [1.5,-2,'0',Number.MAX_SAFE_INTEGER+1]){
   const b=draft();b.proposal.items[0].amountMinor=amountMinor;deny(await send(mc,b),400)
  }
  const stop=draft('terminate');stop.proposal.handback='';deny(await send(mc,stop),400)
  const past=draft();past.proposal.effectiveDate=day(-1);deny(await send(mc,past),400)
  for(const action of ['apply','execute'])deny(await send(mc,{...draft(),action}),400)
  for(const role of ['owner','manager'])deny(await get(path,ctx(dual,mc.yard,role)),403)
  deny(await send(mc,{...draft(),baseDigest:'old'}),409)
  assert.throws(()=>db.exec("UPDATE mandate_intent_revisions SET digest='changed'"),/immutable/)
  assert.throws(()=>db.exec('DELETE FROM mandate_intent_events'),/immutable/)
  assert.deepEqual(old(),before)
 })
 await run('MI05','失权重放、双方同人、基准变化、跨日失效、原表与原件不变',async()=>{
  const b=draft(),r=ok(await send(mc,b)),submit=cmd(r,'submit',ack)
  const change=(sql,...args)=>db.prepare(sql).run(...args)
  // HTTP handlers use real independent transactions; restore the synthetic facts explicitly.
  const member="UPDATE memberships SET active=? WHERE yard_id=? AND role='manager' AND identity_id='demo-manager'"
  change(member,0,mc.yard)
  try{deny(await send(mc,b),403)}finally{change(member,1,mc.yard)}
  for(const [table,column,value] of [['mandate_items','frequency','共9次'],['mandate_items','fee_limit_minor',19000],['memberships','expires_at',day(2)+'T00:00:00Z']]){
   const previous=db.prepare('SELECT rowid AS n,'+column+' AS v FROM '+table+' WHERE yard_id=? LIMIT 1').get(mc.yard)
   const sql='UPDATE '+table+' SET '+column+'=? WHERE rowid=?'
   change(sql,value,previous.n)
   try{deny(await send(mc,submit),409);deny(await send(mc,b),409)}finally{change(sql,previous.v,previous.n)}
  }
  const owner="UPDATE onboarding_yards SET owner_id=? WHERE yard_id=?"
  assert.throws(()=>change(owner,"demo-manager",mc.yard),/CHECK/)
  change(owner,"demo-dual",mc.yard)
  try{deny(await send(mc,b),409);deny(await get(path,oc),403)}finally{change(owner,"demo-owner",mc.yard)}
  const sent=ok(await send(mc,submit))
  try{advance(1200000);deny(await send(oc,cmd(sent,'review',ack)),409);deny(await send(mc,b),409)}
  finally{advance(-1200000)}
  assert.deepEqual(old(),before);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 })
 await run('MI06','真实双角色不能以对方身份阅核，已阅回执重放仍须本人有权',async()=>{
  const add=db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,'owner')")
  add.run('demo-manager',mc.yard)
  try{
   const b=draft(),current=await read(mc)
   b.baseDigest=current.base.digest
   const r=ok(await send(mc,b))
   const sent=ok(await send(mc,{...cmd(r,'submit',ack),baseDigest:b.baseDigest}))
   const review={...cmd(sent,'review',ack),baseDigest:b.baseDigest}
   deny(await send({...mc,role:'owner'},review),403)
   const receipt=ok(await send(oc,review))
   assert.deepEqual(ok(await send(device,review)),receipt)
   const active=db.prepare("UPDATE memberships SET active=? WHERE identity_id='demo-owner' AND yard_id=? AND role='owner'")
   active.run(0,mc.yard)
   try{deny(await send(device,review),403);deny(await get(path,oc),403)}
   finally{active.run(1,mc.yard)}
  }finally{db.prepare("DELETE FROM memberships WHERE identity_id='demo-manager' AND yard_id=? AND role='owner'").run(mc.yard)}
  assert.deepEqual(old(),before)
 })
}
