import {createHash,randomUUID} from 'node:crypto'
const now=()=>new Date().toISOString()
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const schema=`
CREATE TABLE IF NOT EXISTS v05_migrations(name TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS report_versions(
 yard_id TEXT NOT NULL REFERENCES yards(id),id TEXT NOT NULL,month TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),
 state TEXT NOT NULL CHECK(state IN('draft','superseded','published')),created_by TEXT NOT NULL REFERENCES identities(id),as_of TEXT NOT NULL,
 published_by TEXT REFERENCES identities(id),published_at TEXT,content_digest TEXT NOT NULL CHECK(length(content_digest)=64),content_json TEXT NOT NULL,
 PRIMARY KEY(yard_id,id),UNIQUE(yard_id,month,revision)
);
CREATE TABLE IF NOT EXISTS report_items(
 yard_id TEXT NOT NULL,report_id TEXT NOT NULL,source_ref TEXT NOT NULL,source_type TEXT NOT NULL,entity_id TEXT NOT NULL,entry_id TEXT NOT NULL,source_json TEXT NOT NULL,
 PRIMARY KEY(yard_id,report_id,source_ref),UNIQUE(yard_id,report_id,source_type,entity_id,entry_id),
 FOREIGN KEY(yard_id,report_id) REFERENCES report_versions(yard_id,id)
);
CREATE TABLE IF NOT EXISTS report_events(
 yard_id TEXT NOT NULL,report_id TEXT NOT NULL,id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,kind TEXT NOT NULL,at TEXT NOT NULL,detail TEXT,
 PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id,report_id) REFERENCES report_versions(yard_id,id)
);
CREATE TABLE IF NOT EXISTS report_receipts(
 yard_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,command TEXT NOT NULL,client_id TEXT NOT NULL,
 digest TEXT NOT NULL,report_id TEXT NOT NULL,response_json TEXT NOT NULL,at TEXT NOT NULL,
 PRIMARY KEY(yard_id,actor_id,role,command,client_id),FOREIGN KEY(yard_id,report_id) REFERENCES report_versions(yard_id,id)
);
`
export const REPORT_SCHEMA_CHECKSUM=createHash('sha256').update(schema+'\npolicy:v05-report-facts-scoped-actual-v04-2026-12-29-2').digest('hex')
export function verifyReportMigration(db){
 const r=db.prepare('SELECT name,checksum FROM v05_migrations ORDER BY name').all()
 if(r.length!==1||r[0].name!=='report-v05-1'||r[0].checksum!==REPORT_SCHEMA_CHECKSUM)throw Error('Unsupported report migration.')
}
export function applyReportMigration(db){
 if(!db.isTransaction)throw Error('Report migration must run in core transaction.')
 db.exec(schema)
 if(db.prepare('SELECT 1 FROM v05_migrations LIMIT 1').get()){verifyReportMigration(db);return}
 db.prepare("INSERT INTO v05_migrations VALUES('report-v05-1',?,?)").run(REPORT_SCHEMA_CHECKSUM,now())
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Report migration foreign key check failed.')
}
const localDate=at=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at))
function bounds(month,at,fail){
 if(typeof month!=='string'||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)||month>localDate(at).slice(0,7))fail(400,'INVALID_MONTH','仅允许实际已开始的业务月份 YYYY-MM。')
 const [y,m]=month.split('-').map(Number),end=new Date(Date.UTC(y,m,1)).toISOString().slice(0,10)
 return {start:month+'-01',end,startUtc:new Date(Date.UTC(y,m-1,1)-8*3600000).toISOString(),endUtc:new Date(Date.UTC(y,m,1)-8*3600000).toISOString()}
}
function activeRole(db,c){return !!db.prepare('SELECT 1 FROM memberships WHERE yard_id=? AND identity_id=? AND role=? AND active=1 AND (expires_at IS NULL OR expires_at>?)').get(c.yard.id,c.i.id,c.role,now())}
const canon=x=>Array.isArray(x)?x.map(canon):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x
const validMinor=x=>Number.isSafeInteger(x)&&x>=0
const add=(a,b)=>{if(!validMinor(a)||!validMinor(b)||!validMinor(a+b))throw Error('Invalid or unsafe monetary sum.');return a+b}
const obsKinds=new Set(['normal','attention','abnormal','urgent','site-treated','not-inspected'])
const terminalIssues=new Set(['resolved','closed','cancelled'])
const terminalOrders=new Set(['closed','cancelled'])
const taskTerminal=new Set(['reviewed','cancelled'])
const inMonth=(date,b)=>typeof date==='string'&&date>=b.start&&date<b.end
const inUtc=(at,b)=>typeof at==='string'&&at>=b.startUtc&&at<b.endUtc
const ref=(yard,type,id,entry='')=>hash([yard,type,id,entry])
function photoIndex(db,yard){
 const map=new Map(),workKind=new Map()
 const add=(kind,id,point,photo,state)=>{const key=JSON.stringify([kind,id,point]);if(!map.has(key))map.set(key,new Map());map.get(key).set(photo,state)}
 for(const r of db.prepare("SELECT DISTINCT l.object_type,l.object_id,l.point_id,a.id,a.state FROM attachment_links l JOIN attachments a ON a.yard_id=l.yard_id AND a.id=l.attachment_id AND a.point_id=l.point_id WHERE l.yard_id=? AND l.object_type IN('observation','issue') ORDER BY l.object_type,l.object_id,a.id").iterate(yard)){
  add(r.object_type,r.object_id,r.point_id,r.id,r.state)
 }
 // Work-order evidence has its own scoped endpoint: match order, point, evidence kind and actual link stage.
 for(const r of db.prepare(`SELECT DISTINCT w.order_id,w.point_id,w.kind,a.id,a.state FROM wo_evidence w
  JOIN wo_orders o ON o.yard_id=w.yard_id AND o.id=w.order_id AND o.point_id=w.point_id
  JOIN attachments a ON a.yard_id=w.yard_id AND a.id=w.attachment_id AND a.point_id=w.point_id
  JOIN attachment_links l ON l.yard_id=w.yard_id AND l.attachment_id=w.attachment_id AND l.point_id=w.point_id AND l.object_type='work_order' AND l.object_id=w.order_id
   AND l.stage=CASE w.kind WHEN 'expense' THEN 'observation' WHEN 'completion' THEN 'after' WHEN 'reconciliation' THEN 'observation' WHEN 'dispute-resolution' THEN 'observation' WHEN 'before' THEN 'before' WHEN 'progress' THEN 'during' WHEN 'after' THEN 'after' END
  WHERE w.yard_id=? ORDER BY w.order_id,a.id`).iterate(yard)){
  add('work_order',r.order_id,r.point_id,r.id,r.state);workKind.set(JSON.stringify([r.order_id,r.kind,r.id]),r.state)
 }
 // Reuse historical source-observation images as allowed by the work-order service; do not copy binaries.
 for(const r of db.prepare(`SELECT DISTINCT w.id AS order_id,w.point_id,a.id,a.state FROM wo_orders w
  JOIN issue_sources s ON s.yard_id=w.yard_id AND s.issue_id=w.issue_id
  JOIN inspection_observations o ON o.yard_id=s.yard_id AND o.id=s.observation_id AND o.point_id=w.point_id AND o.result IN('attention','abnormal','urgent','site-treated')
  JOIN attachment_links l ON l.yard_id=o.yard_id AND l.object_type='observation' AND l.object_id=o.id AND l.point_id=o.point_id
  JOIN attachments a ON a.yard_id=l.yard_id AND a.id=l.attachment_id AND a.point_id=l.point_id WHERE w.yard_id=? ORDER BY w.id,a.id`).iterate(yard)){
  add('work_order',r.order_id,r.point_id,r.id,r.state)
 }
 for(const r of db.prepare(`SELECT DISTINCT w.id AS order_id,w.point_id,a.id,a.state FROM wo_orders w
  JOIN issue_progress p ON p.yard_id=w.yard_id AND p.issue_id=w.issue_id
  JOIN observation_drafts d ON d.yard_id=p.yard_id AND d.id=p.draft_id AND d.point_id=w.point_id AND d.actor_id=p.actor_id AND d.state='submitted'
  JOIN attachment_links l ON l.yard_id=p.yard_id AND l.object_type='issue' AND l.object_id=p.issue_id AND l.point_id=w.point_id AND l.stage='during'
  JOIN attachments a ON a.yard_id=l.yard_id AND a.id=l.attachment_id AND a.point_id=l.point_id AND a.draft_id=p.draft_id
  WHERE w.yard_id=? AND length(trim(p.text))>0 ORDER BY w.id,a.id`).iterate(yard)){
  add('work_order',r.order_id,r.point_id,r.id,r.state)
 }
 const view=(values,missing=0)=>({available:[...values].filter(([,s])=>['attached','reviewed'].includes(s)).map(([id])=>id).sort(),rejected:[...values].filter(([,s])=>s==='rejected').length,missing})
 return {
  photos:(kind,id,point)=>view(map.get(JSON.stringify([kind,id,point]))??new Map()),
  workRefs:(order,refs)=>{const found=new Map();let missing=0;for(const [kind,id] of refs){if(!id)continue;const s=workKind.get(JSON.stringify([order,kind,id]));if(s)found.set(id,s);else missing++}return view(found,missing)}
 }
}
// Explicitly use the upstream observation source's business_date, not the plan due date or upload time.
export function buildReportSnapshot(db,yard,month,at,fail=(s,c,m)=>{throw Error(m)}){
 const b=bounds(month,at,fail),today=localDate(at),sources=[],sourceRefs=new Set(),{photos,workRefs}=photoIndex(db,yard)
 const counts={observations:0,actuallyInspected:0,normal:0,notInspected:0,otherRecorded:0,unknownOutcome:0,unknownTime:0,backfilled:0,correctedHistorical:0,
 plannedCurrentMonth:0,reviewedTasks:0,notInspectedTasks:0,unrecordedTasks:0,inconsistentTaskStates:0,unreviewedWithObservation:0,pausedTasks:0,cancelledTasks:0,overdueCarryoverTasks:0,
 newIssues:0,openIssuesSnapshot:0,openIssuesFromEarlierMonths:0,newIssuesResolvedBySnapshot:0,openWorkOrdersSnapshot:0}
 const money={actualMinor:0,includedActualMinor:0,extraActualMinor:0,unknownScopeActualMinor:0,unapprovedActualMinor:0,authorizedActualMinor:0,expenseCount:0,
 settlementCount:0,settlementConfirmedMinor:0,priorMonthExpenseSettlementMinor:0,expenseWithPendingFinanceMinor:0}
 const addItem=(type,entityId,entryId,data)=>{
  const r=ref(yard,type,entityId,entryId)
  if(sourceRefs.has(r))throw Error('Duplicate report source.');sourceRefs.add(r)
  const item={ref:r,type,entityId,entryId,...data};sources.push(item);return item
 }
 const observations=db.prepare('SELECT id,point_id,result,business_date,observed_at,submitted_at,backfill_reason,status,version,service_code FROM inspection_observations WHERE yard_id=? AND business_date>=? AND business_date<? AND submitted_at<=? ORDER BY business_date,id').all(yard,b.start,b.end,at)
 for(const r of observations){
  if(r.status==='corrected'){counts.correctedHistorical++;addItem('observation',r.id,'',{pointId:r.point_id,businessDate:r.business_date,state:'corrected',outcome:r.result,timeKnown:!!r.observed_at,version:r.version,photos:photos('observation',r.id,r.point_id)});continue}
  if(r.status!=='active')throw Error('Unknown observation lifecycle; cannot report confirmed facts.')
  counts.observations++
  if(r.result==='normal'){counts.normal++;counts.actuallyInspected++}
  else if(r.result==='not-inspected')counts.notInspected++
  else if(obsKinds.has(r.result)){counts.otherRecorded++;counts.actuallyInspected++}
  else counts.unknownOutcome++
  if(!r.observed_at)counts.unknownTime++
  if(r.backfill_reason)counts.backfilled++
  addItem('observation',r.id,'',{pointId:r.point_id,businessDate:r.business_date,state:r.status,outcome:obsKinds.has(r.result)?r.result:'unknown',timeKnown:!!r.observed_at,backfilled:!!r.backfill_reason,serviceCode:r.service_code,version:r.version,photos:photos('observation',r.id,r.point_id)})
 }
 // Current task state is explicitly a snapshot at report generation, never represented as historical month-end state.
 const activeLinks=new Map()
 for(const l of db.prepare("SELECT l.occurrence_id,l.observation_id FROM inspection_links l JOIN inspection_observations o ON o.yard_id=l.yard_id AND o.id=l.observation_id WHERE l.yard_id=? AND l.active=1 AND o.status='active' ORDER BY l.occurrence_id,l.observation_id").iterate(yard)){
   if(!activeLinks.has(l.occurrence_id))activeLinks.set(l.occurrence_id,[]);activeLinks.get(l.occurrence_id).push(l.observation_id)
 }
 const tasks=db.prepare('SELECT id,point_id,service_code,origin_slot,current_slot,state,version,created_at FROM task_occurrences WHERE yard_id=? AND created_at<=? AND current_slot<? ORDER BY current_slot,id').all(yard,at,b.end+'T00:00')
 for(const r of tasks){
  const taskDate=r.current_slot.slice(0,10),sameMonth=inMonth(taskDate,b)
  const liveLinks=activeLinks.get(r.id)??[]
  if(!sameMonth&&taskTerminal.has(r.state))continue
  if(sameMonth){
   counts.plannedCurrentMonth++
   if(r.state==='reviewed'){if(liveLinks.length)counts.reviewedTasks++;else counts.inconsistentTaskStates++}
   if(r.state==='not-inspected')counts.notInspectedTasks++
   if(r.state==='paused')counts.pausedTasks++
   if(r.state==='cancelled')counts.cancelledTasks++
   if(!liveLinks.length&&!['paused','cancelled'].includes(r.state))counts.unrecordedTasks++
   if(liveLinks.length&&r.state!=='reviewed')counts.unreviewedWithObservation++
  }else if(!taskTerminal.has(r.state)&&taskDate<today)counts.overdueCarryoverTasks++
  addItem('task',r.id,'',{pointId:r.point_id,serviceCode:r.service_code,originSlot:r.origin_slot,currentSlot:r.current_slot,state:r.state,version:r.version,plannedInMonth:sameMonth,currentLinkedObservationIds:liveLinks,noObservation:!liveLinks.length,carryover:!sameMonth})
 }
 const issues=db.prepare("SELECT i.id,i.point_id,i.priority,CASE WHEN r.id IS NOT NULL THEN 'resolved' ELSE i.status END AS status,i.created_at,i.updated_at,i.version FROM issues i LEFT JOIN issue_resolutions r ON r.yard_id=i.yard_id AND r.issue_id=i.id WHERE i.yard_id=? AND i.created_at<? AND i.created_at<=? ORDER BY i.created_at,i.id").all(yard,b.endUtc,at)
 for(const r of issues){
  const createdThisMonth=inUtc(r.created_at,b),open=!terminalIssues.has(r.status)
  if(createdThisMonth){counts.newIssues++;if(!open)counts.newIssuesResolvedBySnapshot++}
  if(open){counts.openIssuesSnapshot++;if(!createdThisMonth)counts.openIssuesFromEarlierMonths++}
  if(!createdThisMonth&&!open)continue
  addItem('issue',r.id,'',{pointId:r.point_id,priority:r.priority,state:r.status,createdBusinessDate:localDate(r.created_at),createdInMonth:createdThisMonth,carryover:!createdThisMonth,version:r.version,photos:photos('issue',r.id,r.point_id)})
 }
 // Settlement confirmations and expense facts are separate sources. Never sum quotes/reservations.
 const expenseRows=db.prepare(`SELECT e.order_id,e.expense_key,e.category,e.amount_minor,e.authorized,e.incurred_at,e.recorded_at,e.evidence_ref,o.point_id,o.finance_state,a.source_type
 FROM wo_expenses e JOIN wo_orders o ON o.yard_id=e.yard_id AND o.id=e.order_id LEFT JOIN wo_authorizations a ON a.yard_id=e.yard_id AND a.order_id=e.order_id
 WHERE e.yard_id=? AND e.incurred_at>=? AND e.incurred_at<? AND e.recorded_at<=? ORDER BY e.incurred_at,e.order_id,e.expense_key`).all(yard,b.startUtc,b.endUtc,at)
 for(const r of expenseRows){
  if(!validMinor(r.amount_minor)||r.amount_minor===0||![0,1].includes(r.authorized))throw Error('Invalid expense fact.')
  money.actualMinor=add(money.actualMinor,r.amount_minor);money.expenseCount++
  const group=r.source_type==='contract'?'includedActualMinor':r.source_type==='quote'?'extraActualMinor':'unknownScopeActualMinor'
  money[group]=add(money[group],r.amount_minor)
  const authorization=r.authorized?'authorizedActualMinor':'unapprovedActualMinor';money[authorization]=add(money[authorization],r.amount_minor)
  if(!['settled','not-required'].includes(r.finance_state))money.expenseWithPendingFinanceMinor=add(money.expenseWithPendingFinanceMinor,r.amount_minor)
  addItem('expense',r.order_id,r.expense_key,{pointId:r.point_id,businessDate:localDate(r.incurred_at),category:r.category,amountMinor:r.amount_minor,authorization:r.authorized?'authorized':'unapproved',billingKind:r.source_type==='contract'?'included':r.source_type==='quote'?'extra':'unknown',financeState:r.finance_state,lateRecord:r.recorded_at>=b.endUtc,photos:workRefs(r.order_id,[['expense',r.evidence_ref]])})
 }
 const duplicateConfirmed=db.prepare('SELECT order_id FROM wo_reconciliations WHERE yard_id=? AND confirmed_at IS NOT NULL GROUP BY order_id HAVING count(*)>1 LIMIT 1').get(yard)
 if(duplicateConfirmed)throw Error('An order has duplicate confirmed settlements.')
 const settled=db.prepare('SELECT z.id,z.order_id,z.total_minor,z.confirmed_at,z.evidence_ref,z.resolution_ref,o.point_id FROM wo_reconciliations z JOIN wo_orders o ON o.yard_id=z.yard_id AND o.id=z.order_id WHERE z.yard_id=? AND confirmed_at>=? AND confirmed_at<? AND confirmed_at<=? ORDER BY z.confirmed_at,z.order_id,z.id').all(yard,b.startUtc,b.endUtc,at)
 for(const s of settled){
  const expenses=db.prepare('SELECT expense_key,amount_minor,incurred_at FROM wo_expenses WHERE yard_id=? AND order_id=? ORDER BY expense_key').all(yard,s.order_id)
  const sum=expenses.reduce((n,e)=>add(n,e.amount_minor),0)
  if(!validMinor(s.total_minor)||sum!==s.total_minor)throw Error('Confirmed settlement total disagrees with actual expenses.')
  const prev=expenses.filter(e=>e.incurred_at<b.startUtc).reduce((n,e)=>add(n,e.amount_minor),0)
  money.settlementCount++;money.settlementConfirmedMinor=add(money.settlementConfirmedMinor,s.total_minor);money.priorMonthExpenseSettlementMinor=add(money.priorMonthExpenseSettlementMinor,prev)
  addItem('settlement',s.order_id,s.id,{pointId:s.point_id,businessDate:localDate(s.confirmed_at),amountMinor:s.total_minor,priorMonthExpenseMinor:prev,expenseRefs:expenses.map(e=>ref(yard,'expense',s.order_id,e.expense_key)),state:'confirmed-not-online-payment',photos:workRefs(s.order_id,[['reconciliation',s.evidence_ref],['dispute-resolution',s.resolution_ref]])})
 }
 const orders=db.prepare('SELECT id,point_id,issue_id,origin_number,state,quality_state,finance_state,version,created_at,updated_at FROM wo_orders WHERE yard_id=? AND created_at<=? ORDER BY created_at,id').all(yard,at)
 const financialOrders=new Set(sources.filter(x=>['expense','settlement'].includes(x.type)).map(x=>x.entityId))
 for(const r of orders){
  const open=!terminalOrders.has(r.state),created=inUtc(r.created_at,b),updated=inUtc(r.updated_at,b)
  if(r.created_at>=b.endUtc&&!financialOrders.has(r.id))continue
  if(open)counts.openWorkOrdersSnapshot++
  if(!open&&!created&&!updated&&!financialOrders.has(r.id))continue
  addItem('work-order',r.id,'',{pointId:r.point_id,issueId:r.issue_id,originNumber:r.origin_number,state:r.state,qualityState:r.quality_state,financeState:r.finance_state,version:r.version,carryover:!created,photos:photos('work_order',r.id,r.point_id)})
 }
 if(money.actualMinor!==add(add(money.includedActualMinor,money.extraActualMinor),money.unknownScopeActualMinor)||money.actualMinor!==add(money.authorizedActualMinor,money.unapprovedActualMinor))throw Error('Expense categories do not reconcile.')
 sources.sort((a,b)=>a.ref.localeCompare(b.ref))
 return {month,periodStart:b.start,periodEndExclusive:b.end,timezone:'Asia/Shanghai',stateBasis:'当前状态截至预览快照；不冒称历史月末状态',counts,money,observationNotice:counts.actuallyInspected?'按实际观察事实统计；未查或未确认不代表正常':counts.observations?'本月有登记，但暂无可确认已检查的观察事实，不代表正常。':'本月暂无有效观察记录，不代表正常。',sources}
}
const headerRow=r=>({id:r.id,yardId:r.yard_id,month:r.month,revision:r.revision,state:r.state,asOf:r.as_of,publishedAt:r.published_at,contentDigest:r.content_digest})
const rowView=r=>{const content=JSON.parse(r.content_json);if(hash(content)!==r.content_digest)throw Error('Report content digest mismatch.');return {...headerRow(r),content}}
function tx(db,fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
// Export projection intentionally omits all private point names, contact, actor/owner IDs, notes,
// photographs, storage keys, raw entity IDs, evidence references, and untrusted free text.
export function redactedReport(row){
 const c=rowView(row).content
 return {report:{month:row.month,revision:row.revision,publishedAt:row.published_at,asOf:row.as_of,contentDigest:row.content_digest},periodStart:c.periodStart,periodEndExclusive:c.periodEndExclusive,timezone:c.timezone,stateBasis:c.stateBasis,counts:c.counts,money:c.money,notice:c.observationNotice,
 sources:c.sources.map(s=>({ref:s.ref,type:s.type,businessDate:s.businessDate??s.createdBusinessDate??s.currentSlot?.slice(0,10)??null,state:s.state??s.financeState??null,amountMinor:s.amountMinor??null,billingKind:s.billingKind??null,authorization:s.authorization??null,carryover:s.carryover??false,timeKnown:s.timeKnown??null}))}
}
function csvCell(v){
 let s=v==null?'':String(v)
 // Defense in depth against spreadsheet formula interpretation.
 if(/^[=+\-@\t\r]/.test(s))s="'"+s
 return '"'+s.replaceAll('"','""')+'"'
}
export function redactedCsv(row){
 const r=redactedReport(row),cols=['section','metric','value','ref','type','businessDate','state','amountMinor','billingKind','authorization','carryover','timeKnown']
 const records=[{section:'report',metric:'month',value:r.report.month},{section:'report',metric:'revision',value:r.report.revision},{section:'report',metric:'asOf',value:r.report.asOf},{section:'report',metric:'contentDigest',value:r.report.contentDigest},...Object.entries(r.counts).map(([metric,value])=>({section:'counts',metric,value})),...Object.entries(r.money).map(([metric,value])=>({section:'money',metric,value})),...r.sources.map(x=>({section:'source',...x}))]
 return [cols.map(csvCell).join(','),...records.map(x=>cols.map(k=>csvCell(x[k])).join(','))].join('\r\n')+'\r\n'
}
const route=/^\/api\/reports\/([A-Za-z0-9_-]{1,100})(?:\/(publish|export|audit|source)(?:\/([a-f0-9]{64}))?)?$/
export async function dispatchReports(db,demo,req,res,{context,json,send,fail}){
 const url=new URL(req.url,'http://localhost'),path=url.pathname,method=req.method,match=path.match(route)
 if(!['/api/reports','/api/reports/preview'].includes(path)&&!match)return false
 if(!['GET','POST'].includes(method))return false
 if(method==='GET'&&path==='/api/reports/preview'||method==='POST'&&path!=='/api/reports/preview'&&match?.[2]!=='publish')return false
 const deny=()=>fail(403,'FORBIDDEN','仅有权本院身份可执行。'),missing=()=>fail(404,'REPORT_NOT_FOUND','当前院落无可访问报告。'),conflict=m=>fail(409,'REPORT_CONFLICT',m),bad=m=>fail(400,'INVALID_REPORT_INPUT',m)
 const manager=c=>{if(c.role!=='manager')deny()}
 const permit=c=>{
  if(!['owner','manager'].includes(c.role)||!activeRole(db,c))deny()
  // Yard-wide report includes all orders; match workorder-http's appointed manager scope.
  if(c.role==='manager'&&!db.prepare('SELECT 1 FROM onboarding_yards WHERE yard_id=? AND manager_id=?').get(c.yard.id,c.i.id))deny()
 }
 const get=(c,id,publishedOnly=false)=>{const r=db.prepare('SELECT * FROM report_versions WHERE yard_id=? AND id=?').get(c.yard.id,id);if(!r||((c.role==='owner'||publishedOnly)&&r.state!=='published'))missing();return r}
 const shape=(x,keys)=>{if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!keys.includes(k)))bad('报告提交字段无效。');return x}
 const clientId=v=>{if(typeof v!=='string'||!/^[A-Za-z0-9_.:-]{1,100}$/.test(v))bad('提交编号无效。');return v}
 const event=(c,id,kind,detail)=>db.prepare('INSERT INTO report_events VALUES(?,?,?,?,?,?,?,?)').run(c.yard.id,id,randomUUID(),c.i.id,c.role,kind,now(),detail)
 if(method==='GET'){
  const c=context(db,req);permit(c)
  if(path==='/api/reports'){
   const month=url.searchParams.get('month')
   if(month!==null)bounds(month,now(),fail)
   const rows=db.prepare(`SELECT * FROM report_versions WHERE yard_id=? ${month?'AND month=?':''} ${c.role==='owner'?"AND state='published'":''} ORDER BY month DESC,revision DESC`).all(c.yard.id,...(month?[month]:[]))
   send(res,200,{yardId:c.yard.id,reports:rows.map(headerRow)});return true
  }
  if(match&&match[2]==='publish')return false
  const [,id,op,source]=match??[]
  const r=get(c,id,op==='export')
  if(op==='audit'){
   manager(c)
   send(res,200,{yardId:c.yard.id,events:db.prepare('SELECT kind,actor_id AS actorId,role,at FROM report_events WHERE yard_id=? AND report_id=? ORDER BY at,id').all(c.yard.id,id)});return true
  }
  if(op==='source'){
   if(!source)missing()
   const item=db.prepare('SELECT source_json FROM report_items WHERE yard_id=? AND report_id=? AND source_ref=?').get(c.yard.id,id,source)
   if(!item)missing()
   const v=JSON.parse(item.source_json),snap=rowView(r).content.sources.find(x=>x.ref===source)
   if(!snap||hash(v)!==hash(snap))throw Error('Report source digest mismatch.')
   send(res,200,{yardId:c.yard.id,source:v});return true
  }
  if(op==='export'){
   const format=url.searchParams.get('format')??'json'
   if(format==='json'){send(res,200,redactedReport(r));return true}
   if(format!=='csv')bad('仅支持 json 或 csv 导出。')
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store','Content-Disposition':'attachment; filename="report-'+r.month+'-r'+r.revision+'.csv"','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Vary':'Authorization, X-Yard-Id, X-Role'})
   res.end(redactedCsv(r));return true
  }
  send(res,200,{yardId:c.yard.id,report:rowView(r)});return true
 }
 let c=context(db,req);permit(c);manager(c)
 const body=await json(req)
 const result=tx(db,()=>{
  c=context(db,req);permit(c);manager(c)
  const yard=c.yard.id,command=path,digest=hash(canon(body)),key=clientId(body?.clientRequestId)
  const old=db.prepare('SELECT * FROM report_receipts WHERE yard_id=? AND actor_id=? AND role=? AND command=? AND client_id=?').get(yard,c.i.id,c.role,command,key)
  if(old){if(old.digest!==digest)conflict('提交编号已用于不同内容。');const curr=get(c,old.report_id);return {...JSON.parse(old.response_json),currentReport:headerRow(curr),replayed:true}}
  let r
  if(path==='/api/reports/preview'){
   shape(body,['month','clientRequestId'])
   const at=now(),content=buildReportSnapshot(db,yard,body.month,at,fail),month=content.month
   const last=db.prepare('SELECT coalesce(max(revision),0) AS n FROM report_versions WHERE yard_id=? AND month=?').get(yard,month).n
   const id=randomUUID(),d=hash(content)
   db.prepare("UPDATE report_versions SET state='superseded' WHERE yard_id=? AND month=? AND state='draft'").run(yard,month)
   db.prepare("INSERT INTO report_versions(yard_id,id,month,revision,state,created_by,as_of,content_digest,content_json) VALUES(?,?,?,?,'draft',?,?,?,?)").run(yard,id,month,last+1,c.i.id,at,d,JSON.stringify(content))
   const ins=db.prepare('INSERT INTO report_items VALUES(?,?,?,?,?,?,?)')
   for(const item of content.sources)ins.run(yard,id,item.ref,item.type,item.entityId,item.entryId,JSON.stringify(item))
   event(c,id,'preview',d);r=get(c,id)
  }else{
   shape(body,['expectedDigest','confirm','clientRequestId'])
   if(body.confirm!==true)bad('必须明确确认月报预览及发布范围。')
   if(!db.prepare("SELECT 1 FROM onboarding_yards y JOIN memberships m ON m.yard_id=y.yard_id AND m.identity_id=y.owner_id AND m.role='owner' AND m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?) WHERE y.yard_id=?").get(now(),yard))conflict('当前约定业主身份已失效，请先核对发布范围。')
   r=get(c,match[1])
   if(r.state!=='draft'||r.created_by!==c.i.id||body.expectedDigest!==r.content_digest)conflict('报告版本或预览人变化，请重新核对。')
   const data=JSON.parse(r.content_json)
   if(hash(data)!==r.content_digest)throw Error('Stored report content digest mismatch.')
   const fresh=buildReportSnapshot(db,yard,r.month,now(),fail)
   if(hash(fresh)!==r.content_digest)conflict('预览后事实或状态发生变化，请重新生成月报。')
   db.prepare("UPDATE report_versions SET state='published',published_by=?,published_at=? WHERE yard_id=? AND id=?").run(c.i.id,now(),yard,r.id)
   event(c,r.id,'publish',r.content_digest);r=get(c,r.id)
  }
  const out={yardId:yard,report:rowView(r),currentReport:headerRow(r)}
  db.prepare('INSERT INTO report_receipts VALUES(?,?,?,?,?,?,?,?,?)').run(yard,c.i.id,c.role,command,key,digest,r.id,JSON.stringify(out),now())
  return {...out,replayed:false}
 })
 send(res,result.replayed?200:201,result);return true
}
