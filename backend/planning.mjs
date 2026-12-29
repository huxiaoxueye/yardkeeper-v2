import {handoffs} from './task-handoff.mjs'
import {review,weekday,matchesDay} from './weekday.mjs'
import {cadenceOf} from './frequency.mjs'
import {createHash,randomUUID,randomBytes} from 'node:crypto'
import {serviceAuthorization,serviceScope,signedWeekdays} from './onboarding.mjs'
const now=()=>new Date().toISOString(), hash=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex')
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x
const localClock=()=>{const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute}
const schema=`
CREATE TABLE IF NOT EXISTS v03a_migrations(name TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS service_configs(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),point_id TEXT NOT NULL,mandate_id TEXT NOT NULL,service_code TEXT NOT NULL,
 revision INTEGER NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),cadence TEXT NOT NULL CHECK(cadence IN('daily','weekly','monthly','once')),
 photo_rule TEXT NOT NULL CHECK(photo_rule IN('none','required-on-abnormal','always')),problem_options_json TEXT NOT NULL,reading_rule_json TEXT,
 assignee_id TEXT NOT NULL REFERENCES identities(id),backup_id TEXT REFERENCES identities(id),created_by TEXT NOT NULL REFERENCES identities(id),created_at TEXT NOT NULL,
 CHECK(backup_id IS NULL OR assignee_id<>backup_id),UNIQUE(yard_id,id),UNIQUE(yard_id,point_id,service_code,revision),
 FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id),FOREIGN KEY(yard_id,mandate_id,point_id,service_code) REFERENCES mandate_items(yard_id,mandate_id,point_id,service_code)
);
CREATE TABLE IF NOT EXISTS label_records(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),point_id TEXT,code TEXT NOT NULL UNIQUE REFERENCES scan_codes(code),
 state TEXT NOT NULL CHECK(state IN('pending-check','demo-verified','mismatch','disabled','reissued')),previous_id TEXT,created_at TEXT NOT NULL,verified_at TEXT,verified_by TEXT REFERENCES identities(id),reason TEXT,
 UNIQUE(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id),FOREIGN KEY(yard_id,previous_id) REFERENCES label_records(yard_id,id)
);
CREATE TABLE IF NOT EXISTS plan_previews(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),config_id TEXT NOT NULL,created_by TEXT NOT NULL REFERENCES identities(id),
 state TEXT NOT NULL CHECK(state IN('draft','published','paused')),date_slots_json TEXT NOT NULL,assignee_id TEXT NOT NULL REFERENCES identities(id),backup_id TEXT REFERENCES identities(id),
 fingerprint TEXT NOT NULL,created_at TEXT NOT NULL,published_at TEXT,
 UNIQUE(yard_id,id),FOREIGN KEY(yard_id,config_id) REFERENCES service_configs(yard_id,id)
);
CREATE TABLE IF NOT EXISTS task_occurrences(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),plan_id TEXT NOT NULL,config_id TEXT NOT NULL,point_id TEXT NOT NULL,service_code TEXT NOT NULL,
 origin_slot TEXT NOT NULL,origin_period TEXT NOT NULL,current_slot TEXT NOT NULL,current_period TEXT NOT NULL,
 assignee_id TEXT NOT NULL REFERENCES identities(id),backup_id TEXT REFERENCES identities(id),
 state TEXT NOT NULL CHECK(state IN('scheduled','paused','in-progress','review-pending','reviewed','not-inspected','cancelled')),version INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
 UNIQUE(yard_id,id),UNIQUE(yard_id,point_id,service_code,origin_slot),UNIQUE(yard_id,point_id,service_code,current_slot),
 UNIQUE(yard_id,point_id,service_code,origin_period),UNIQUE(yard_id,point_id,service_code,current_period),
 FOREIGN KEY(yard_id,plan_id) REFERENCES plan_previews(yard_id,id),FOREIGN KEY(yard_id,config_id) REFERENCES service_configs(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE IF NOT EXISTS planning_events(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,kind TEXT NOT NULL,object_id TEXT NOT NULL,
 at TEXT NOT NULL,reason TEXT,before_json TEXT,after_json TEXT
);
CREATE TABLE IF NOT EXISTS v03a_receipts(
 yard_id TEXT NOT NULL REFERENCES yards(id),actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,operation TEXT NOT NULL,client_id TEXT NOT NULL,body_digest TEXT NOT NULL,response_json TEXT NOT NULL,at TEXT NOT NULL,
 PRIMARY KEY(yard_id,actor_id,role,operation,client_id)
);
`
export const PLANNING_SCHEMA_CHECKSUM=createHash('sha256').update(schema+'\npolicy:v03a-active-scope-no-wx-2026-12-29-1').digest('hex')
export function verifyPlanningMigration(db){
 const r=db.prepare('SELECT name,checksum FROM v03a_migrations ORDER BY name').all()
 if(r.length!==1||r[0].name!=='planning-v03a-1'||r[0].checksum!==PLANNING_SCHEMA_CHECKSUM)throw new Error('Unsupported planning migration.')
}
export function applyPlanningMigration(db){
 db.exec(schema)
 if(db.prepare('SELECT 1 FROM v03a_migrations LIMIT 1').get()){verifyPlanningMigration(db);return}
 db.prepare("INSERT INTO v03a_migrations VALUES('planning-v03a-1',?,?)").run(PLANNING_SCHEMA_CHECKSUM,now())
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Planning migration foreign keys invalid.')
}
// Called by manager label reads/mutators; v0.2 may activate an additional yard after migration.
function syncLabels(db,yardId){
 for(const r of db.prepare('SELECT code,point_id,active FROM scan_codes WHERE yard_id=? AND code NOT IN (SELECT code FROM label_records) ORDER BY code').all(yardId)){
  db.prepare('INSERT INTO label_records(id,yard_id,point_id,code,state,created_at) VALUES(?,?,?,?,?,?)').run(randomUUID(),yardId,r.point_id,r.code,r.active?'pending-check':'disabled',now())
 }
}
function tx(db,f){db.exec('BEGIN IMMEDIATE');try{const r=f();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
function managerActive(db,yardId,id){return typeof id==='string'&&!!db.prepare("SELECT 1 FROM memberships WHERE yard_id=? AND identity_id=? AND role='manager' AND active=1 AND (expires_at IS NULL OR expires_at>?)").get(yardId,id,now())}
function latestConfig(db,yard,p,service){return db.prepare('SELECT * FROM service_configs WHERE yard_id=? AND point_id=? AND service_code=? ORDER BY revision DESC LIMIT 1').get(yard,p,service)}

const period=(cad,date)=>{
 if(cad==='daily')return 'D:'+date
 if(cad==='monthly')return 'M:'+date.slice(0,7)
 if(cad==='once')return 'O:one'
 const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));return 'W:'+d.toISOString().slice(0,10)
}
const configRow=r=>({id:r.id,yardId:r.yard_id,pointId:r.point_id,serviceCode:r.service_code,mandateVersionId:r.mandate_id,revision:r.revision,enabled:!!r.enabled,frequency:r.cadence,photoRule:r.photo_rule,problemOptions:JSON.parse(r.problem_options_json),readingRule:r.reading_rule_json?JSON.parse(r.reading_rule_json):null,assigneeId:r.assignee_id,backupId:r.backup_id,createdAt:r.created_at})
const taskRow=r=>({id:r.id,yardId:r.yard_id,planId:r.plan_id,configId:r.config_id,pointId:r.point_id,serviceCode:r.service_code,originSlot:r.origin_slot,slot:r.current_slot,date:r.current_slot.slice(0,10),time:r.current_slot.slice(11),assigneeId:r.assignee_id,backupId:r.backup_id,state:r.state,version:r.version})
const planRow=r=>({id:r.id,yardId:r.yard_id,configId:r.config_id,state:r.state,dates:JSON.parse(r.date_slots_json).map(x=>x.slot.slice(0,10)),time:JSON.parse(r.date_slots_json)[0]?.slot.slice(11)??null,assigneeId:r.assignee_id,backupId:r.backup_id,createdAt:r.created_at,publishedAt:r.published_at})
function labelRow(db,r){
 const sc=db.prepare('SELECT active FROM scan_codes WHERE yard_id=? AND code=? AND point_id IS ?').get(r.yard_id,r.code,r.point_id)
 const p=r.point_id?db.prepare('SELECT short_no FROM point_details WHERE yard_id=? AND id=?').get(r.yard_id,r.point_id):null
 return {id:r.id,yardId:r.yard_id,code:r.code,pointId:r.point_id,shortNo:p?.short_no??(r.point_id?null:'YARD'),state:r.state,active:!!sc?.active,previousId:r.previous_id??null,verifiedAt:r.verified_at??null,verifiedBy:r.verified_by??null,reason:r.reason??null,wechatCodeConfigured:false,physicalVerification:false}
}
// No data write, and no location/geographic proof. Observation/attachment routers must call this on scan-origin writes.
export function validateScanContext(db,yardId,pointId,code){
 if(typeof code!=='string'||!/^[A-Za-z0-9_-]{20}$/.test(code))return false
 return !!db.prepare("SELECT 1 FROM scan_codes c LEFT JOIN label_records l ON l.code=c.code WHERE c.code=? AND c.yard_id=? AND c.point_id IS ? AND c.active=1 AND (l.state IS NULL OR l.state IN('pending-check','demo-verified'))").get(code,yardId,pointId??null)
}
export function inspectionConfig(db,yardId,pointId,serviceCode){
 const c=latestConfig(db,yardId,pointId,serviceCode)
 return c&&c.enabled?configRow(c):null
}
const templates=[
 {id:'visual',label:'一般目视检查',photoRule:'required-on-abnormal',problemOptions:['损坏','需要处理','其他'],readingRule:null},
 {id:'drainage',label:'排水检查',photoRule:'required-on-abnormal',problemOptions:['堵塞','排水慢','其他'],readingRule:null},
 {id:'plants',label:'植物观察',photoRule:'required-on-abnormal',problemOptions:['枯萎','虫害','其他'],readingRule:null}
]
function existingConflict(db,yard,p,service,slot,periodKey,exclude=null){
 return db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND point_id=? AND service_code=? AND (? IS NULL OR id<>?) AND (origin_slot=? OR current_slot=? OR origin_period=? OR current_period=?) ORDER BY id').all(yard,p,service,exclude,exclude,slot,slot,periodKey,periodKey)
}
const routes=new Set(['/api/configs','/api/config-templates','/api/labels','/api/plans','/api/plans/preview','/api/tasks'])
const actionPattern=/^\/api\/(labels|plans|tasks)\/([A-Za-z0-9_-]{1,100})\/(verify|mismatch|disable|reissue|publish|pause|resume|reschedule|handoff|pause-preview|resume-preview)$/
export async function dispatchPlanning(db,demo,req,res,{context,json,send,fail}){
 const path=new URL(req.url,'http://localhost').pathname,method=req.method,action=path.match(actionPattern)
 if(!routes.has(path)&&!action)return false
 if(method==='GET'&&!['/api/configs','/api/config-templates','/api/labels','/api/plans','/api/tasks'].includes(path)&&!(action?.[1]==='plans'&&['pause-preview','resume-preview'].includes(action[3])))return false
 if(method==='POST'&&!['/api/configs','/api/plans/preview'].includes(path)&&!action)return false
 if(!['GET','POST'].includes(method))return false
 const bad=m=>fail(400,'INVALID_INPUT',m),deny=m=>fail(403,'FORBIDDEN',m),conflict=m=>fail(409,'STATE_CONFLICT',m),notFound=()=>fail(404,'NOT_FOUND','当前院落无此记录。')
 const str=(v,l,max,opt=false)=>{if(opt&&(v==null||v===''))return null;if(typeof v!=='string'||!v.trim()||[...v.trim()].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v))bad(l+'格式无效。');return v.trim()}
 const obj=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))bad('提交字段不正确。');return v}
 const date=(v)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))bad('日期无效。');const d=new Date(v+'T00:00:00Z');if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==v)bad('日期无效。');return v}
 const time=v=>{if(typeof v!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(v))bad('时间无效。');return v}
 const manager=c=>{if(c.role!=='manager')deny('仅本院有效管家可安排。')}
 const event=(c,kind,id,reason=null,before=null,after=null)=>db.prepare('INSERT INTO planning_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),c.yard.id,c.i.id,c.role,kind,id,now(),reason,before==null?null:JSON.stringify(before),after==null?null:JSON.stringify(after))
 const eligible=(yard,p,s)=>{
  const auth=serviceAuthorization(db,yard)
  if(!auth.effective)conflict('本院接手与委托尚未生效或已经失效。')
  const r=db.prepare('SELECT m.*,v.effective_from,v.effective_to FROM mandate_items m JOIN mandate_versions v ON v.yard_id=m.yard_id AND v.id=m.mandate_id WHERE m.yard_id=? AND m.mandate_id=? AND m.point_id=? AND m.service_code=?').get(yard,auth.mandateVersionId,p,s)
  if(!r||r.pricing_kind!=='included')conflict('仅已确认套餐内项目可安排；另报价、不管理或缺授权项目不可排计划。')
  const item={serviceCode:s,scopeDescription:r.scope_description,frequency:r.frequency,pricingKind:r.pricing_kind}
  const {cadence,reason,weekday:n}=review(item,weekday(item)&&signedWeekdays(db,yard,r.mandate_id))
  if(!cadence)conflict('不可排期。'+reason)
  if(!serviceScope(db,yard,p,s).allowed)conflict('该委托项目未获授权。')
  return {...r,cadence,weekday:n}
 }
 const validPeople=(yard,assignee,backup)=>{if(!managerActive(db,yard,assignee))conflict('执行负责人非本院当前有效管家。');if(backup!=null&&(backup===assignee||!managerActive(db,yard,backup)))conflict('替补须为另一名本院有效管家。')}
 const validConfig=(yard,id)=>{
  const cfg=db.prepare('SELECT * FROM service_configs WHERE yard_id=? AND id=?').get(yard,id);if(!cfg)notFound()
  const rule=eligible(yard,cfg.point_id,cfg.service_code)
  if(!cfg.enabled||cfg.id!==latestConfig(db,yard,cfg.point_id,cfg.service_code)?.id||cfg.mandate_id!==rule.mandate_id||cfg.cadence!==rule.cadence)conflict('配置已停用、更新或委托版本变化，请重新配置。')
  return {cfg,rule}
 }
 const slotCheck=(rule,slot)=>{
  const d=slot.slice(0,10)
  if(rule.weekday&&!matchesDay(d,rule.weekday))conflict('仅限北京时间'+rule.frequency+'，改期也须符合约定。')
  if(d<rule.effective_from||d>rule.effective_to||slot<=localClock())conflict('发生项必须在委托有效期内且为未来时段。')
 }
 const calculate=(yard,cfg,rule,slots,assignee,backup)=>{
  validPeople(yard,assignee,backup)
  const seen=new Set(),out=[],conflicts=[]
  for(const s of slots){
   slotCheck(rule,s.slot)
   const key=period(cfg.cadence,s.slot.slice(0,10))
   if(key!==s.period)conflict('计划频次与当前合同不一致。')
   if(seen.has(key)){conflicts.push({slot:s.slot,reason:'同一授权频次周期内重复安排'});continue}seen.add(key)
   const existing=existingConflict(db,yard,cfg.point_id,cfg.service_code,s.slot,key)
   if(existing.length===0)out.push({...s,status:'new'})
   else if(existing.length===1&&existing[0].origin_slot===s.slot&&existing[0].current_slot===s.slot&&existing[0].config_id===cfg.id&&existing[0].assignee_id===assignee&&existing[0].backup_id===backup&&existing[0].state!=='cancelled')out.push({...s,status:'existing',taskId:existing[0].id})
   else conflicts.push({slot:s.slot,reason:'本周期已有其他、改期或历史发生项；请核对原任务'})
  }
  return {occurrences:out,conflicts,counts:{new:out.filter(r=>r.status==='new').length,existing:out.filter(r=>r.status==='existing').length,conflicts:conflicts.length}}
 }
 const operationPreview=(yard,id,op)=>{
  const plan=db.prepare('SELECT * FROM plan_previews WHERE yard_id=? AND id=?').get(yard,id);if(!plan)notFound()
  const state=op==='pause'?'published':'paused',taskState=op==='pause'?'scheduled':'paused'
  if(plan.state!==state)conflict('计划状态已变化，请重新核对。')
  const rows=db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND plan_id=? AND state=? AND current_slot>? ORDER BY current_slot,id').all(yard,id,taskState,localClock())
  const retained=db.prepare('SELECT count(*) AS n FROM task_occurrences WHERE yard_id=? AND plan_id=?').get(yard,id).n-rows.length
  const affected=rows.map(taskRow)
  return {plan,rows,affected,previewToken:hash({id,op,state,affected}),counts:{affected:affected.length,retained}}
 }
 const getTask=(yard,id)=>{const r=db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND id=?').get(yard,id);if(!r)notFound();return r}
 const transfers=c=>handoffs(db,c,{validConfig,validPeople,taskRow,event,getTask,conflict,deny})
 if(method==='GET'){
  const c=context(db,req),yard=c.yard.id
  let r
  if(action?.[1]==='plans'){
   manager(c);const r0=operationPreview(yard,action[2],action[3]==='pause-preview'?'pause':'resume')
   r={plan:planRow(r0.plan),affected:r0.affected,counts:r0.counts,previewToken:r0.previewToken}
  }
  else if(path==='/api/config-templates'){manager(c);r={templates}}
  else if(path==='/api/configs'){
   manager(c);const auth=serviceAuthorization(db,yard)
   const opted=auth.effective&&signedWeekdays(db,yard,auth.mandateVersionId)
   const eligibleServices=auth.effective?db.prepare('SELECT point_id AS pointId,service_code AS serviceCode,scope_description AS scopeDescription,frequency,pricing_kind AS pricingKind,acceptance_mode AS acceptanceMode FROM mandate_items WHERE yard_id=? AND mandate_id=? ORDER BY point_id,service_code').all(yard,auth.mandateVersionId).map(x=>({...x,yardId:yard,planningEligible:review(x,opted).planningEligible,cadence:opted&&weekday(x)?'weekly':cadenceOf(x.frequency)})):[]
   r={configs:db.prepare('SELECT c.* FROM service_configs c WHERE yard_id=? AND revision=(SELECT max(revision) FROM service_configs d WHERE d.yard_id=c.yard_id AND d.point_id=c.point_id AND d.service_code=c.service_code) ORDER BY point_id,service_code').all(yard).map(configRow),eligibleServices,managers:db.prepare("SELECT i.id,i.name FROM memberships m JOIN identities i ON i.id=m.identity_id WHERE m.yard_id=? AND m.role='manager' AND m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?) ORDER BY i.id").all(yard,now()),authorizationEffective:auth.effective}
  }else if(path==='/api/labels'){
   manager(c)
   // No business mutation on GET. Unsynced rows from v0.2 activation are virtual pending labels; ID is stable code until materialized.
   const records=db.prepare('SELECT * FROM label_records WHERE yard_id=? ORDER BY created_at,id').all(yard).map(x=>labelRow(db,x))
   const unseen=db.prepare('SELECT code,point_id,active FROM scan_codes WHERE yard_id=? AND code NOT IN(SELECT code FROM label_records) ORDER BY code').all(yard)
   for(const x of unseen)records.push(labelRow(db,{id:x.code,yard_id:yard,point_id:x.point_id,code:x.code,state:x.active?'pending-check':'disabled'}))
   r={labels:records,wechatCodeConfigured:false,physicalVerification:false,printConfigured:false}
  }else{
   const project=c.role==='manager'&&path==='/api/plans'?transfers(c).view:taskRow
   const occurrences=db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? ORDER BY current_slot,id').all(yard).map(project)
   r=path==='/api/tasks'?{occurrences}:{plans:db.prepare("SELECT p.* FROM plan_previews p WHERE yard_id=? AND state<>'draft' AND EXISTS(SELECT 1 FROM task_occurrences t WHERE t.yard_id=p.yard_id AND t.plan_id=p.id) ORDER BY created_at,id").all(yard).map(planRow),occurrences}
  }
  send(res,200,{...r,yardId:yard});return true
 }
 let c=context(db,req);manager(c)
 const body=await json(req)
 const result=tx(db,()=>{
  c=context(db,req);manager(c);const yard=c.yard.id
  const clientId=str(body?.clientRequestId,'提交编号',100),d=hash(canonical(body))
  const old=db.prepare('SELECT * FROM v03a_receipts WHERE yard_id=? AND actor_id=? AND role=? AND operation=? AND client_id=?').get(yard,c.i.id,c.role,path,clientId)
  const transfer=action?.[1]==='tasks'&&action[3]==='handoff'
  if(old&&transfer&&old.body_digest===d)transfers(c).change(action[2],body,null,JSON.parse(old.response_json))
  if(old){if(old.body_digest!==d)fail(409,'IDEMPOTENCY_CONFLICT','提交编号已用于不同内容。');return {...JSON.parse(old.response_json),replayed:true}}
  let out
  if(transfer){
   obj(body,['clientRequestId','action','expectedVersion','reason'])
   if(!['offer','accept','reject','cancel'].includes(body.action)||!Number.isSafeInteger(body.expectedVersion))bad('请指定交接动作及任务版本。')
   out=transfers(c).change(action[2],body,str(body.reason,'交接说明',500))
  }else if(path==='/api/configs'){
   obj(body,['pointId','serviceCode','frequency','photoRule','problemOptions','readingRule','assigneeId','backupId','enabled','templateId','clientRequestId'])
   const p=str(body.pointId,'点位',100),s=str(body.serviceCode,'服务',80),r=eligible(yard,p,s)
   if(body.frequency!=null&&cadenceOf(body.frequency)!==r.cadence)conflict('配置频次不得改变已确认委托频次。')
   if(typeof body.enabled!=='boolean')bad('须明确选择启用状态。')
   const assignee=str(body.assigneeId,'负责人',100),backup=str(body.backupId,'替补',100,true);validPeople(yard,assignee,backup)
   const temp=body.templateId==null?null:templates.find(x=>x.id===body.templateId)
   if(body.templateId!=null&&!temp)bad('模板不存在。')
   const photo=body.photoRule??temp?.photoRule;if(!['none','required-on-abnormal','always'].includes(photo))bad('拍照规则选项无效。')
   const options=body.problemOptions??temp?.problemOptions
   if(!Array.isArray(options)||options.length>20)bad('问题选项最多20项。')
   const clean=options.map(x=>str(x,'问题选项',80));if(new Set(clean).size!==clean.length)bad('问题选项不能重复。')
   let reading=body.readingRule??temp?.readingRule??null
   if(reading!==null){obj(reading,['label','unit']);reading={label:str(reading.label,'读数名',80),unit:str(reading.unit,'单位',30)}}
   const prev=latestConfig(db,yard,p,s)
   if(prev&&db.prepare("SELECT 1 FROM task_occurrences WHERE yard_id=? AND config_id=? AND state IN('scheduled','paused','in-progress','review-pending')").get(yard,prev.id))conflict('配置已有未结发生项，请先完成或另行确认变更；不得覆盖历史任务。')
   const id=randomUUID(),rev=(prev?.revision??0)+1
   db.prepare('INSERT INTO service_configs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,yard,p,r.mandate_id,s,rev,body.enabled?1:0,r.cadence,photo,JSON.stringify(clean),reading===null?null:JSON.stringify(reading),assignee,backup,c.i.id,now())
   event(c,'config:create',id,null,prev?configRow(prev):null,configRow(db.prepare('SELECT * FROM service_configs WHERE id=?').get(id)))
   out={config:configRow(db.prepare('SELECT * FROM service_configs WHERE id=?').get(id))}
  }else if(action?.[1]==='labels'){
   const [,kind,id,op]=action;if(!['verify','mismatch','disable','reissue'].includes(op))notFound()
   obj(body,op==='verify'?['scannedCode','clientRequestId']:['reason','clientRequestId'])
   syncLabels(db,yard)
   const r=db.prepare('SELECT * FROM label_records WHERE yard_id=? AND (id=? OR code=?)').get(yard,id,id);if(!r)notFound()
   const sc=db.prepare('SELECT active FROM scan_codes WHERE yard_id=? AND code=?').get(yard,r.code),before=labelRow(db,r)
   if(op==='verify'){
    if(!demo)fail(503,'WX_LABEL_NOT_CONFIGURED','微信真机回扫和物理确认尚未联调。')
    if(!sc?.active||!['pending-check','demo-verified'].includes(r.state))conflict('该标签已失效，不可核对。')
    const scanned=str(body.scannedCode,'回扫码',100)
    if(scanned!==r.code)conflict('扫码值不符，请按位置不符停用旧码。')
    db.prepare("UPDATE label_records SET state='demo-verified',verified_at=?,verified_by=? WHERE id=?").run(now(),c.i.id,r.id)
    out={label:labelRow(db,db.prepare('SELECT * FROM label_records WHERE id=?').get(r.id))}
   }else{
    const reason=str(body.reason,'原因',500)
    if(op==='reissue'){
     if(r.state==='reissued')conflict('此旧标签已换发，请核对新标签。')
     const current=db.prepare('SELECT code FROM scan_codes WHERE yard_id=? AND point_id IS ? AND active=1').get(yard,r.point_id)
     if(current&&current.code!==r.code)conflict('此目标已有另一有效码。请勿重复换发。')
     db.prepare('UPDATE scan_codes SET active=0 WHERE yard_id=? AND code=?').run(yard,r.code)
     db.prepare("UPDATE label_records SET state='reissued',reason=? WHERE id=?").run(reason,r.id)
     const newId=randomUUID(),newCode=randomBytes(15).toString('base64url')
     db.prepare('INSERT INTO scan_codes(code,yard_id,point_id,active) VALUES(?,?,?,1)').run(newCode,yard,r.point_id)
     db.prepare("INSERT INTO label_records(id,yard_id,point_id,code,state,previous_id,created_at) VALUES(?,?,?,?,'pending-check',?,?)").run(newId,yard,r.point_id,newCode,r.id,now())
     out={label:labelRow(db,db.prepare('SELECT * FROM label_records WHERE id=?').get(newId)),previousLabel:labelRow(db,db.prepare('SELECT * FROM label_records WHERE id=?').get(r.id))}
    }else{
     if(!sc?.active||!['pending-check','demo-verified'].includes(r.state))conflict('此标签已经失效。')
     db.prepare('UPDATE scan_codes SET active=0 WHERE yard_id=? AND code=?').run(yard,r.code)
     db.prepare('UPDATE label_records SET state=?,reason=? WHERE id=?').run(op==='mismatch'?'mismatch':'disabled',reason,r.id)
     out={label:labelRow(db,db.prepare('SELECT * FROM label_records WHERE id=?').get(r.id))}
    }
   }
   event(c,'label:'+op,r.id,body.reason??null,before,out.label)
  }else if(path==='/api/plans/preview'){
   obj(body,['configId','dates','time','assigneeId','backupId','clientRequestId'])
   const {cfg,rule}=validConfig(yard,str(body.configId,'配置',100))
   const t=time(body.time),assignee=body.assigneeId==null?cfg.assignee_id:str(body.assigneeId,'负责人',100),backup=body.backupId===undefined?cfg.backup_id:str(body.backupId,'替补',100,true)
   if(!Array.isArray(body.dates)||!body.dates.length||body.dates.length>100)bad('必须手工选择1至100个日期。')
   const slots=body.dates.map(d=>{d=date(d);return {slot:d+'T'+t,period:period(cfg.cadence,d)}}).sort((a,b)=>a.slot.localeCompare(b.slot))
   const calc=calculate(yard,cfg,rule,slots,assignee,backup)
   const id=randomUUID(),fingerprint=hash({slots,configId:cfg.id,assignee,backup})
   db.prepare("INSERT INTO plan_previews(id,yard_id,config_id,created_by,state,date_slots_json,assignee_id,backup_id,fingerprint,created_at) VALUES(?,?,?,?,'draft',?,?,?,?,?)").run(id,yard,cfg.id,c.i.id,JSON.stringify(slots),assignee,backup,fingerprint,now())
   event(c,'plan:preview',id)
   out={preview:{id,yardId:yard,configId:cfg.id,...calc,assigneeId:assignee,backupId:backup}}
  }else if(action?.[1]==='plans'){
   const [,kind,id,op]=action;if(!['publish','pause','resume'].includes(op))notFound()
   obj(body,op==='publish'?['clientRequestId']:['reason','clientRequestId','previewToken'])
   const plan=db.prepare('SELECT * FROM plan_previews WHERE yard_id=? AND id=?').get(yard,id);if(!plan)notFound()
   const slots=JSON.parse(plan.date_slots_json)
   if(op==='publish'){
    if(plan.created_by!==c.i.id)deny('请由原预览人核对发布。')
    if(plan.state!=='draft')conflict('此计划已发布或暂停，请查看原安排。')
    const {cfg,rule}=validConfig(yard,plan.config_id)
    if(plan.fingerprint!==hash({slots,configId:cfg.id,assignee:plan.assignee_id,backup:plan.backup_id}))conflict('计划预览数据已变化。')
    const calc=calculate(yard,cfg,rule,slots,plan.assignee_id,plan.backup_id)
    if(calc.conflicts.length)conflict('计划预览已存在冲突，请重新核对。')
    const at=now()
    for(const x of calc.occurrences.filter(x=>x.status==='new')){
     db.prepare("INSERT INTO task_occurrences(id,yard_id,plan_id,config_id,point_id,service_code,origin_slot,origin_period,current_slot,current_period,assignee_id,backup_id,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'scheduled',?,?)").run(randomUUID(),yard,id,cfg.id,cfg.point_id,cfg.service_code,x.slot,x.period,x.slot,x.period,plan.assignee_id,plan.backup_id,at,at)
    }
    db.prepare("UPDATE plan_previews SET state='published',published_at=? WHERE id=?").run(at,id)
    event(c,'plan:publish',id,null,null,calc.counts)
    out={plan:planRow(db.prepare('SELECT * FROM plan_previews WHERE id=?').get(id)),occurrences:db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND plan_id=? ORDER BY current_slot,id').all(yard,id).map(taskRow),counts:calc.counts}
   }else{
    const reason=str(body.reason,'调整原因',500),pre=operationPreview(yard,id,op)
    if(typeof body.previewToken!=='string'||body.previewToken!==pre.previewToken)conflict('受影响清单已变化，请重新预览确认。')
    if(op==='pause'){
     if(plan.state!=='published')conflict('仅已发布计划可以暂停。')
     const rows=pre.rows
     for(const r of rows){db.prepare("UPDATE task_occurrences SET state='paused',version=version+1,updated_at=? WHERE id=?").run(now(),r.id);event(c,'task:pause',r.id,reason,taskRow(r),taskRow(getTask(yard,r.id)))}
     db.prepare("UPDATE plan_previews SET state='paused' WHERE id=?").run(id)
    }else{
     if(plan.state!=='paused')conflict('仅已暂停计划可恢复。')
     const {cfg,rule}=validConfig(yard,plan.config_id)
     const rows=pre.rows
     for(const r of rows){validPeople(yard,r.assignee_id,r.backup_id);slotCheck(rule,r.current_slot);if(existingConflict(db,yard,r.point_id,r.service_code,r.current_slot,r.current_period,r.id).length)conflict('恢复发生项存在冲突。')}
     for(const r of rows){db.prepare("UPDATE task_occurrences SET state='scheduled',version=version+1,updated_at=? WHERE id=?").run(now(),r.id);event(c,'task:resume',r.id,reason,taskRow(r),taskRow(getTask(yard,r.id)))}
     db.prepare("UPDATE plan_previews SET state='published' WHERE id=?").run(id)
    }
    event(c,'plan:'+op,id,reason)
    out={plan:planRow(db.prepare('SELECT * FROM plan_previews WHERE id=?').get(id)),occurrences:db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND plan_id=? ORDER BY current_slot,id').all(yard,id).map(taskRow),counts:pre.counts}
   }
  }else if(action?.[1]==='tasks'&&action[3]==='reschedule'){
   obj(body,['date','time','expectedVersion','reason','clientRequestId'])
   const id=action[2],r=getTask(yard,id),reason=str(body.reason,'改期原因',500)
   if(r.state!=='scheduled'||r.current_slot<=localClock())conflict('仅未开始的未来发生项可改期；逾期/历史不改写。')
   if(!Number.isInteger(body.expectedVersion)||body.expectedVersion!==r.version)conflict('发生项版本已变化，请重新核对。')
   const {cfg,rule}=validConfig(yard,r.config_id);validPeople(yard,r.assignee_id,r.backup_id)
   const d=date(body.date),slot=d+'T'+time(body.time),k=period(cfg.cadence,d)
   slotCheck(rule,slot)
   if(existingConflict(db,yard,r.point_id,r.service_code,slot,k,id).length)conflict('新时段或授权周期已有发生项。')
   db.prepare('UPDATE task_occurrences SET current_slot=?,current_period=?,version=version+1,updated_at=? WHERE yard_id=? AND id=?').run(slot,k,now(),yard,id)
   const next=getTask(yard,id);event(c,'task:reschedule',id,reason,taskRow(r),taskRow(next));out={occurrence:taskRow(next)}
  }else notFound()
  out={...out,yardId:yard}
  db.prepare('INSERT INTO v03a_receipts VALUES(?,?,?,?,?,?,?,?)').run(yard,c.i.id,c.role,path,clientId,d,JSON.stringify(out),now())
  return {...out,replayed:false}
 })
 send(res,result.replayed?200:201,result);return true
}
