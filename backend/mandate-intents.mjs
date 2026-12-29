import {createHash,randomUUID} from 'node:crypto'
import {homeMandate} from './mandate-lifecycle.mjs'

const hash=value=>createHash('sha256').update(JSON.stringify(value,(_,v)=>
 v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex')
const text=v=>typeof v==='string'&&v.trim()&&v.length<=500
const date=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join('|')===keys.split(' ').sort().join('|')&&keys.split(' ').every(k=>Object.hasOwn(v,k))
const states={create:'draft',revise:'draft',submit:'submitted',review:'reviewed',return:'returned',withdraw:'withdrawn',close:'closed'}
function available(state,mine){
 if(mine)return ({draft:['revise','submit','withdraw'],submitted:['withdraw'],returned:['revise','withdraw'],reviewed:['close']})[state]||[]
 return state==='submitted'?['review','return']:[]
}
function baseline(db,s){
 const rows=table=>db.prepare('SELECT * FROM '+table+' WHERE yard_id=? ORDER BY rowid').all(s.yardId)
 const h=db.prepare('SELECT * FROM handover_versions WHERE yard_id=? ORDER BY revision DESC LIMIT 1').get(s.yardId)
 if(h.confirmed_by!==s.ownerId)return null
 const resolved=new Set(rows('issue_resolutions').map(r=>r.issue_id))
 const tasks=rows('task_occurrences'),orders=rows('wo_orders'),requests=rows('requests')
 const impact={occurrences:tasks.length,scheduled:tasks.filter(t=>t.state==='scheduled').length,ongoing:tasks.filter(t=>t.state==='in-progress').length,
  openIssues:rows('issues').filter(i=>i.status!=='resolved'&&!resolved.has(i.id)).length,
  openOrders:orders.filter(o=>!['closed','cancelled'].includes(o.state)).length,
  pendingFinance:orders.filter(o=>!['settled','not-required'].includes(o.finance_state)).length,
  pendingRequests:requests.filter(r=>['awaiting-reply','accepted','reschedule-proposed'].includes(r.status)).length,
  custody:rows('handover_custody').filter(r=>r.handover_id===h.id).length}
 // Only the fingerprint is retained for dependencies outside the shared summary.
 const dependencies=['memberships','points','service_configs','plan_previews','inspection_links','handover_items','handover_custody','handover_evidence',
  'issues','issue_resolutions','wo_quotes','wo_authorizations','wo_grant_usage','wo_expenses','wo_reconciliations','label_records','scan_codes']
 const pointNames=Object.fromEntries(rows('points').map(p=>[p.id,p.name]))
 const base={pointNames,mandate:s.version,handover:{id:h.id,revision:h.revision,contentRevision:h.content_revision,confirmedAt:h.confirmed_at},
  ownerId:s.ownerId,managerId:s.managerId,impact}
 return {...base,digest:hash([base,h,tasks,orders,requests,...dependencies.map(rows)])}
}
function proposal(p,base,today,invalid){
 if(!exact(p,'kind effectiveDate endDate reason items handback unresolved')||!['change','renew','terminate'].includes(p.kind)||
    !date(p.effectiveDate)||p.effectiveDate<today||!text(p.reason)||!Array.isArray(p.items))invalid()
 if(p.kind==='terminate'){
  if(p.endDate!==null||p.items.length||!text(p.handback)||!text(p.unresolved))invalid()
 }else{
  if(!date(p.endDate)||p.endDate<p.effectiveDate||p.handback!==null||p.unresolved!==null||p.items.length!==base.mandate.items.length)invalid()
  p.items.forEach((item,i)=>{
   const old=base.mandate.items[i]
   if(!exact(item,'pointId serviceCode scope frequency amountMinor')||item.pointId!==old.pointId||item.serviceCode!==old.serviceCode||
    !text(item.scope)||!text(item.frequency)||!(item.amountMinor===null||Number.isSafeInteger(item.amountMinor)&&item.amountMinor>=0))invalid()
  })
 }
}
export function intents(db,req,b,{context,fail}){
 const c=context(db,req),s=homeMandate(db,c),yard=c.yard.id,actor=c.i.id,role=c.role
 const invalid=()=>fail(400,'INVALID_INPUT','请核对日期、逐项范围、频次、金额及交还安排。')
 const conflict=()=>fail(409,'STALE_INTENT','委托、影响或意向版本已变化，请刷新并重新核对。')
 const forbidden=()=>fail(403,'FORBIDDEN','仅本院当前指定的不同双方可按本人身份操作。')
 if(!s||s.ownerId===s.managerId)forbidden()
 const base=s.authorizationEffective&&s.version.confirmedBy===s.ownerId?baseline(db,s):null
 const parties=[yard,s.ownerId,s.managerId]
 const list=db.prepare('SELECT * FROM mandate_intents WHERE yard_id=? AND owner_id=? AND manager_id=? ORDER BY rowid DESC').all(...parties)
 function history(row){
  const mine=row.author_role===role
  const events=db.prepare('SELECT receipt FROM mandate_intent_events WHERE yard_id=? AND id=? ORDER BY version').all(yard,row.id).map(e=>JSON.parse(e.receipt))
  const revisions=db.prepare('SELECT * FROM mandate_intent_revisions WHERE yard_id=? AND id=? ORDER BY revision DESC').all(yard,row.id)
   .filter(r=>mine||events.some(e=>e.revision===r.revision&&e.action==='submit'))
   .map(r=>({revision:r.revision,digest:r.digest,createdAt:r.created_at,...JSON.parse(r.content)}))
  if(!revisions.length)return null
  const latest=revisions[0],hidden=latest.revision!==row.revision
  const stale=!base||base.digest!==latest.base.digest||latest.proposal.effectiveDate<s.today
  const visible=events.filter(e=>revisions.some(r=>r.revision===e.revision))
  const state=hidden?visible.at(-1).state:row.state
  return {id:row.id,mine,state,version:visible.at(-1).version,revisions,events:visible,stale,
   actions:stale||hidden?[]:available(state,mine)}
 }
 if(req.method==='GET')return {yardId:yard,actor,role,today:s.today,base,intents:list.map(history).filter(Boolean)}
 if(!base)conflict()
 const action=b?.action,create=action==='create',editing=create||action==='revise'
 if(typeof action!=='string'||!Object.hasOwn(states,action)||!exact(b,'action clientRequestId baseDigest'+(create?'':' id version revision digest')+
   (editing?' proposal':action==='return'?' reason':['review','submit'].includes(action)?' acknowledged':''))||
   typeof b.clientRequestId!=='string'||!/^[\w-]{8,128}$/.test(b.clientRequestId))invalid()
 if(b.baseDigest!==base.digest)conflict()
 const key=[yard,actor,role,action,b.clientRequestId],fingerprint=hash(b)
 const prior=db.prepare('SELECT * FROM mandate_intent_events WHERE yard_id=? AND actor=? AND role=? AND action=? AND request_key=?').get(...key)
 if(prior){
  if(prior.request_digest!==fingerprint||!list.some(r=>r.id===prior.id))conflict()
  const content=db.prepare('SELECT content FROM mandate_intent_revisions WHERE yard_id=? AND id=? AND revision=?').get(yard,prior.id,prior.revision)
  if(JSON.parse(content.content).proposal.effectiveDate<s.today)conflict()
  return JSON.parse(prior.receipt)
 }
 const row=create?null:list.find(r=>r.id===b.id)
 if(!create&&!row)forbidden()
 const id=row?.id||randomUUID(),state=states[action],version=(row?.version||0)+1,revision=(row?.revision||0)+Number(editing)
 const at=s.asOf
 let digest
 if(row){
  const mine=row.author_role===role
  if(!mine&&row.state==='draft')forbidden()
  const latest=history(row)?.revisions[0]
  if(!latest||row.version!==b.version||row.revision!==b.revision||latest.digest!==b.digest||
    latest.base.digest!==base.digest||latest.proposal.effectiveDate<s.today)conflict()
  if(!available(row.state,mine).includes(action))forbidden()
  digest=latest.digest
 }
 if(['submit','review'].includes(action)&&b.acknowledged!==true||action==='return'&&!text(b.reason))invalid()
 if(editing){
  proposal(b.proposal,base,s.today,invalid)
  if(row&&row.kind!==b.proposal.kind)invalid()
 }
 if(create)db.prepare('INSERT INTO mandate_intents VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  .run(yard,id,base.mandate.id,base.handover.id,s.ownerId,s.managerId,role,b.proposal.kind,state,version,revision)
 else if(db.prepare('UPDATE mandate_intents SET state=?,version=?,revision=? WHERE yard_id=? AND id=? AND version=?')
  .run(state,version,revision,yard,id,row.version).changes!==1)conflict()
 if(editing){
  const content={base,proposal:b.proposal,requiresSeparateSignature:true}
  digest=hash([yard,id,revision,content])
  db.prepare('INSERT INTO mandate_intent_revisions VALUES(?,?,?,?,?,?)').run(yard,id,revision,JSON.stringify(content),digest,at)
 }
 const receipt={yardId:yard,id,actor,role,action,version,revision,digest,from:row?.state??null,state,at,reason:b.reason??null}
 db.prepare('INSERT INTO mandate_intent_events VALUES(?,?,?,?,?,?,?,?,?,?)')
  .run(yard,id,revision,version,actor,role,action,b.clientRequestId,fingerprint,JSON.stringify(receipt))
 return receipt
}
