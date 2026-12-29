import {currentOffer} from './task-handoff.mjs'
import {sendPreview} from './private-preview.mjs'
import {progress} from './inspection-progress.mjs'
import {issueStatus,resolutionRow,sourceLocked} from './issue-resolution.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {attachmentSql,AttachmentError,createAttachmentStore,decodeAttachmentBase64,defaultMediaValidators} from './attachments.mjs'
import {createPillowJpegValidator} from './pillow-jpeg.mjs'
import {validateScanContext,inspectionConfig} from './planning.mjs'
import {serviceAuthorization,serviceScope} from './onboarding.mjs'
const now=()=>new Date().toISOString()
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x
const day=at=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at))
const results=['normal','attention','abnormal','urgent','site-treated','not-inspected']
const issueResults=new Set(['attention','abnormal','urgent','site-treated'])
const observationSql=`
CREATE TABLE v03b_migrations(name TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL);
CREATE TABLE observation_drafts(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),point_id TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL CHECK(role='manager'),source TEXT NOT NULL CHECK(source IN('manual','scan')),
 scan_code TEXT,state TEXT NOT NULL CHECK(state IN('open','submitted')),created_at TEXT NOT NULL,submitted_at TEXT,
 UNIQUE(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id),
 CHECK((source='scan' AND scan_code IS NOT NULL) OR (source='manual' AND scan_code IS NULL))
);
CREATE TABLE inspection_observations(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),point_id TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL CHECK(role='manager'),draft_id TEXT NOT NULL,
 source TEXT NOT NULL CHECK(source IN('manual','scan')),
 result TEXT NOT NULL CHECK(result IN('normal','attention','abnormal','urgent','site-treated','not-inspected')),
 service_code TEXT,config_id TEXT,problem_option TEXT,note TEXT,reading_value REAL,reading_unit TEXT,
 observed_at TEXT,business_date TEXT NOT NULL,submitted_at TEXT NOT NULL,backfill_reason TEXT,
 safe_reason TEXT,recheck_date TEXT,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','corrected')),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),candidate_ids_json TEXT NOT NULL,matching TEXT NOT NULL CHECK(matching IN('auto-linked','needs-selection','no-match')),
 UNIQUE(yard_id,id),UNIQUE(yard_id,draft_id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id),
 FOREIGN KEY(yard_id,draft_id) REFERENCES observation_drafts(yard_id,id),FOREIGN KEY(yard_id,config_id) REFERENCES service_configs(yard_id,id)
);
CREATE TABLE inspection_links(
 yard_id TEXT NOT NULL,observation_id TEXT NOT NULL,occurrence_id TEXT NOT NULL,
 linked_by TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,source TEXT NOT NULL CHECK(source IN('auto','manual')),
 task_version_before INTEGER NOT NULL,task_version_after INTEGER NOT NULL,task_state_before TEXT NOT NULL,
 active INTEGER NOT NULL CHECK(active IN(0,1)),cleared_at TEXT,reason TEXT,cleared_reason TEXT,
 PRIMARY KEY(yard_id,observation_id,occurrence_id),FOREIGN KEY(yard_id,observation_id) REFERENCES inspection_observations(yard_id,id),
 FOREIGN KEY(yard_id,occurrence_id) REFERENCES task_occurrences(yard_id,id)
);
CREATE UNIQUE INDEX one_current_observation_link ON inspection_links(yard_id,observation_id) WHERE active=1;
CREATE UNIQUE INDEX one_current_task_observation ON inspection_links(yard_id,occurrence_id) WHERE active=1;
CREATE TABLE issues(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),point_id TEXT NOT NULL,
 priority TEXT NOT NULL CHECK(priority IN('attention','abnormal','urgent','site-treated')),
 status TEXT NOT NULL CHECK(status IN('open','monitoring')),description TEXT NOT NULL,assigned_id TEXT REFERENCES identities(id),
 created_at TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
 UNIQUE(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE issue_sources(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL,issue_id TEXT NOT NULL,observation_id TEXT,kind TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,note TEXT,
 FOREIGN KEY(yard_id,issue_id) REFERENCES issues(yard_id,id),FOREIGN KEY(yard_id,observation_id) REFERENCES inspection_observations(yard_id,id)
);
CREATE TABLE issue_progress(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL,issue_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),at TEXT NOT NULL,text TEXT NOT NULL,
 draft_id TEXT NOT NULL,UNIQUE(yard_id,draft_id),FOREIGN KEY(yard_id,issue_id) REFERENCES issues(yard_id,id),FOREIGN KEY(yard_id,draft_id) REFERENCES observation_drafts(yard_id,id)
);
CREATE TABLE observation_events(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,
 kind TEXT NOT NULL,object_id TEXT NOT NULL,at TEXT NOT NULL,reason TEXT,prev_version INTEGER,new_version INTEGER
);
CREATE TABLE v03b_receipts(
 yard_id TEXT NOT NULL REFERENCES yards(id),actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,
 operation TEXT NOT NULL,client_id TEXT NOT NULL,body_digest TEXT NOT NULL,response_json TEXT NOT NULL,at TEXT NOT NULL,
 PRIMARY KEY(yard_id,actor_id,role,operation,client_id)
);
`
export const OBSERVATION_SCHEMA_CHECKSUM=createHash('sha256').update(observationSql+'\n'+attachmentSql+'\npolicy:v03b-scoped-evidence-2026-12-29-1').digest('hex')
export function verifyObservationMigration(db){
 const a=db.prepare('SELECT name,checksum FROM v03b_migrations').all()
 if(a.length!==1||a[0].name!=='observation-v03b-1'||a[0].checksum!==OBSERVATION_SCHEMA_CHECKSUM)throw Error('Unsupported observation migration.')
}
export function applyObservationMigration(db){
 db.exec(observationSql);db.exec(attachmentSql)
 db.prepare('INSERT INTO v03b_migrations VALUES(?,?,?)').run('observation-v03b-1',OBSERVATION_SCHEMA_CHECKSUM,now())
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Observation migration foreign key validation failed.')
}
function tx(db,f){db.exec('BEGIN IMMEDIATE');try{const r=f();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
function activeMember(db,yard,id,role){return !!db.prepare('SELECT 1 FROM memberships WHERE yard_id=? AND identity_id=? AND role=? AND active=1 AND (expires_at IS NULL OR expires_at>?)').get(yard,id,role,now())}
const scopeOf=c=>({yardId:c.yard.id,actorId:c.i.id,role:c.role})
function pointRow(db,yard,id){return db.prepare('SELECT p.id,p.yard_id AS yardId,p.name,p.type,p.status,d.zone_id AS zoneId,d.short_no AS shortNo FROM points p LEFT JOIN point_details d ON d.yard_id=p.yard_id AND d.id=p.id WHERE p.yard_id=? AND p.id=?').get(yard,id)}
function draftRow(r){return {id:r.id,yardId:r.yard_id,pointId:r.point_id,source:r.source,scanCode:r.scan_code,state:r.state,createdAt:r.created_at,submittedAt:r.submitted_at}}
function draftValid(db,r,ctx){return !!(r&&r.yard_id===ctx.yardId&&r.actor_id===ctx.actorId&&r.role===ctx.role&&r.state==='open'&&pointRow(db,r.yard_id,r.point_id)&&(r.source==='manual'||validateScanContext(db,r.yard_id,r.point_id,r.scan_code)))}
function targetRow(db,yard,type,id){
 const table=type==='observation'?'inspection_observations':type==='issue'?'issues':null
 return table?db.prepare('SELECT id,yard_id,point_id FROM '+table+' WHERE yard_id=? AND id=?').get(yard,id):null
}
function linkedReadable(db,ctx,id){
 const links=db.prepare('SELECT object_type,object_id,point_id FROM attachment_links WHERE yard_id=? AND attachment_id=?').all(ctx.yardId,id)
 return links.some(l=>targetRow(db,ctx.yardId,l.object_type,l.object_id)?.point_id===l.point_id)
}
function attachmentStore(db,{jpeg=false}={}){
 const validators=jpeg?{...defaultMediaValidators,'image/jpeg':createPillowJpegValidator()}:defaultMediaValidators
 const getDraft=(ctx,id)=>db.prepare('SELECT * FROM observation_drafts WHERE yard_id=? AND id=?').get(ctx.yardId,id)
 return createAttachmentStore({db,validators,authorize:(action,ctx,r)=>{
   if(!['owner','manager'].includes(ctx.role)||!activeMember(db,ctx.yardId,ctx.actorId,ctx.role))return false
   if(action==='scope')return true
   if(action==='upload'){
     const d=getDraft(ctx,r.draftId)
     return ctx.role==='manager'&&(r.replay===true?!!(d&&d.actor_id===ctx.actorId&&d.role===ctx.role&&d.point_id===r.pointId):draftValid(db,d,ctx))
   }
   if(action==='read'){
     if(r.state==='upload-draft')return r.uploadedBy===ctx.actorId&&r.uploaderRole===ctx.role&&draftValid(db,getDraft(ctx,r.draftId),ctx)
     return linkedReadable(db,ctx,r.id)
   }
   if(action==='attach')return ctx.role==='manager'&&r.uploadedBy===ctx.actorId&&r.uploaderRole===ctx.role&&draftValid(db,getDraft(ctx,r.draftId),ctx)
   if(action==='link-target')return ctx.role==='manager'&&!!targetRow(db,ctx.yardId,r.type,r.id)
   if(action==='review'){
     const designated=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(ctx.yardId)
     return ctx.role==='manager'&&ctx.actorId===designated?.manager_id&&linkedReadable(db,ctx,r.id)
   }
   return false
 },resolveDraft:(ctx,id)=>{
   const row=getDraft(ctx,id);return draftValid(db,row,ctx)?{id:row.id,yardId:row.yard_id,pointId:row.point_id,actorId:row.actor_id,role:row.role}:null
 },resolveObject:(ctx,type,id)=>{
   const r=targetRow(db,ctx.yardId,type,id);return r?{id:r.id,type,yardId:r.yard_id,pointId:r.point_id}:null
 }})
}
const configView=r=>({id:r.id,yardId:r.yard_id,pointId:r.point_id,serviceCode:r.service_code,photoRule:r.photo_rule,problemOptions:JSON.parse(r.problem_options_json),readingRule:r.reading_rule_json?JSON.parse(r.reading_rule_json):null,enabled:!!r.enabled,assigneeId:r.assignee_id,backupId:r.backup_id,frequency:r.cadence,revision:r.revision})
function eligibleConfig(db,yard,point,id){
 const auth=serviceAuthorization(db,yard)
 if(!auth.effective)return null
 const r=db.prepare('SELECT * FROM service_configs WHERE yard_id=? AND point_id=? AND id=?').get(yard,point,id)
 if(!r||!r.enabled||r.mandate_id!==auth.mandateVersionId||!serviceScope(db,yard,point,r.service_code).allowed)return null
 return configView(r)
}
function configsFor(db,yard,point){
 const rs=db.prepare('SELECT c.* FROM service_configs c WHERE yard_id=? AND point_id=? AND revision=(SELECT max(revision) FROM service_configs t WHERE t.yard_id=c.yard_id AND t.point_id=c.point_id AND t.service_code=c.service_code) ORDER BY service_code').all(yard,point)
 return rs.map(r=>eligibleConfig(db,yard,point,r.id)).filter(Boolean)
}
const taskView=r=>({id:r.id,yardId:r.yard_id,pointId:r.point_id,configId:r.config_id,serviceCode:r.service_code,originSlot:r.origin_slot,slot:r.current_slot,date:r.current_slot.slice(0,10),assigneeId:r.assignee_id,backupId:r.backup_id,state:r.state,version:r.version})
function candidatesFor(db,c,p,serviceCode,businessDate){
 if(c.role!=='manager')return []
 const rs=db.prepare("SELECT * FROM task_occurrences WHERE yard_id=? AND point_id=? AND assignee_id=? AND state IN('scheduled','in-progress') AND substr(current_slot,1,10)<=? AND (? IS NULL OR service_code=?) AND NOT EXISTS(SELECT 1 FROM inspection_links l WHERE l.yard_id=task_occurrences.yard_id AND l.occurrence_id=task_occurrences.id AND l.active=1) ORDER BY current_slot,id").all(c.yard.id,p,c.i.id,businessDate,serviceCode,serviceCode)
 return rs.filter(r=>!!eligibleConfig(db,c.yard.id,p,r.config_id))
}
function taskAccess(db,c,r){
 const item=taskView(r),allowedActions=[]
 const designated=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(c.yard.id)
 if(c.role==='manager'&&designated?.manager_id===c.i.id&&r.state==='review-pending'&&eligibleConfig(db,c.yard.id,r.point_id,r.config_id)){
   const link=db.prepare('SELECT observation_id FROM inspection_links WHERE yard_id=? AND occurrence_id=? AND active=1').get(c.yard.id,r.id)
   const obs=link&&db.prepare("SELECT * FROM inspection_observations WHERE yard_id=? AND id=? AND status='active'").get(c.yard.id,link.observation_id)
   if(obs&&obs.result!=='not-inspected'){
     if(!db.prepare("SELECT 1 FROM attachment_links l JOIN attachments a ON a.yard_id=l.yard_id AND a.id=l.attachment_id WHERE l.yard_id=? AND l.object_type='observation' AND l.object_id=? AND a.state='rejected'").get(c.yard.id,obs.id))allowedActions.push('review')
     allowedActions.push('return')
   }
 }
 return {...item,allowedActions}
}
// Read-only cross-yard projection. Memberships originate from the authenticated server context.
export function fieldToday(db,identity,memberships){
 const currentDay=day(now()),fieldTasks=[]
 for(const y of memberships.filter(x=>x.role==='manager')){
  const c={i:identity,role:'manager',yard:{id:y.yard_id,name:y.name}}
  const rows=db.prepare(`SELECT t.*,p.name AS point_name FROM task_occurrences t JOIN points p ON p.yard_id=t.yard_id AND p.id=t.point_id
  WHERE t.yard_id=? AND (t.assignee_id=? OR t.backup_id=?) AND t.state IN('scheduled','in-progress','review-pending','not-inspected','paused')
  AND (substr(t.current_slot,1,10)<=? OR t.state IN('review-pending','not-inspected','paused'))`).all(y.yard_id,identity.id,identity.id,currentDay)
  for(const r of rows){
   const assignmentRole=r.assignee_id===identity.id?'assignee':'backup'
   const effective=!!eligibleConfig(db,y.yard_id,r.point_id,r.config_id)&&
      activeMember(db,y.yard_id,r.assignee_id,'manager')
   const qualification=effective?'effective':'needs-review'
   const category=r.state==='paused'?'paused':!effective?'qualification-review':
     r.state==='review-pending'?'needs-review':r.state==='not-inspected'?'not-inspected':
     assignmentRole==='backup'?'backup-support':'needs-execution'
   const allowedActions=effective&&r.state!=='paused'?taskAccess(db,c,r).allowedActions:[]
   const nextAction=category==='paused'?'计划已暂停，不执行':category==='qualification-review'?'委托、规则或负责人资格需核对，暂不执行':
     category==='needs-review'?(allowedActions.includes('review')||allowedActions.includes('return')?'核对实际记录，明确复核或退回':'等待有权人员复核') :
     category==='not-inspected'?'未检查，核对真实原因与复查安排':category==='backup-support'?'替补待协助，尚未接管任务':'前往点位核对现场记录'
   fieldTasks.push({id:r.id,yard:c.yard,yardId:r.yard_id,pointId:r.point_id,pointName:r.point_name,serviceCode:r.service_code,originSlot:r.origin_slot,slot:r.current_slot,state:r.state,version:r.version,overdue:r.state!=='paused'&&r.current_slot.slice(0,10)<currentDay,assignmentRole,qualification,category,nextAction,allowedActions})
  }
 }
 fieldTasks.sort((a,b)=>Number(b.overdue)-Number(a.overdue)||a.slot.localeCompare(b.slot)||a.yardId.localeCompare(b.yardId)||a.id.localeCompare(b.id))
 const fieldTaskCounts={needsExecution:0,needsReview:0,notInspected:0,paused:0,qualificationReview:0,backupSupport:0,overdue:0}
 const keys={'needs-execution':'needsExecution','needs-review':'needsReview','not-inspected':'notInspected',paused:'paused','qualification-review':'qualificationReview','backup-support':'backupSupport'}
 for(const t of fieldTasks){fieldTaskCounts[keys[t.category]]++;if(t.overdue)fieldTaskCounts.overdue++}
 return {fieldTasks,fieldTaskCounts}
}
function issueOrderLink(db,r,c){
 if(!c||c.yard.id!==r.yard_id||!['owner','manager'].includes(c.role)||!activeMember(db,r.yard_id,c.i.id,c.role))return {orderId:null,workOrder:null}
 const order=db.prepare('SELECT id,state,version,responsible_id FROM wo_orders WHERE yard_id=? AND issue_id=? AND point_id=?').get(r.yard_id,r.id,r.point_id)
 const appointed=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(r.yard_id)
 if(!order||(c.role==='manager'&&c.i.id!==order.responsible_id&&c.i.id!==appointed?.manager_id))return {orderId:null,workOrder:null}
 return {orderId:order.id,workOrder:{id:order.id,status:order.state,version:order.version}}
}
export function lastObservedStatus(db,yard,p,fallback='not-recorded'){
 return db.prepare("SELECT result FROM inspection_observations WHERE yard_id=? AND point_id=? AND status='active' AND observed_at IS NOT NULL ORDER BY observed_at DESC,submitted_at DESC,id LIMIT 1").get(yard,p)?.result??fallback
}
// Current authorized private summaries; no inferred normality or completed work.
export function observationHome(db,c){
 const yard=c.yard.id
 const risks=db.prepare("SELECT i.id,i.yard_id,i.point_id,p.name,i.priority,i.status,i.description,i.updated_at FROM issues i JOIN points p ON p.yard_id=i.yard_id AND p.id=i.point_id WHERE i.yard_id=? AND NOT EXISTS(SELECT 1 FROM issue_resolutions r WHERE r.yard_id=i.yard_id AND r.issue_id=i.id) ORDER BY CASE i.priority WHEN 'urgent' THEN 0 WHEN 'abnormal' THEN 1 ELSE 2 END,i.updated_at DESC LIMIT 20").all(yard).map(r=>({id:r.id,pointId:r.point_id,title:r.name,priority:r.priority,status:r.status,message:r.description,updatedAt:r.updated_at,kind:'issue',...issueOrderLink(db,r,c)}))
 const recentResults=db.prepare("SELECT o.*,p.name FROM inspection_observations o JOIN points p ON p.yard_id=o.yard_id AND p.id=o.point_id WHERE o.yard_id=? AND o.status='active' ORDER BY o.submitted_at DESC,o.id LIMIT 20").all(yard).map(r=>({id:r.id,pointId:r.point_id,title:r.name,status:r.result,result:r.result,observedAt:r.observed_at,businessDate:r.business_date,submittedAt:r.submitted_at,attachmentIds:observationView(db,r).attachmentIds,kind:'observation'}))
 const scheduled=db.prepare("SELECT t.*,p.name FROM task_occurrences t JOIN points p ON p.yard_id=t.yard_id AND p.id=t.point_id WHERE t.yard_id=? AND t.state IN('scheduled','in-progress','review-pending','not-inspected') ORDER BY t.current_slot,t.id").all(yard)
 const relevant=scheduled.filter(r=>c.role==='owner'||r.assignee_id===c.i.id||taskAccess(db,c,r).allowedActions.length)
 const nextArrangements=relevant.filter(r=>r.state==='scheduled'&&r.current_slot.slice(0,10)>=day(now())).slice(0,20).map(r=>({id:r.id,title:r.name,pointId:r.point_id,status:r.state,scheduledDate:r.current_slot.slice(0,10),slot:r.current_slot,kind:'task',authorization:false}))
 const todos=c.role==='manager'?relevant.filter(r=>r.current_slot.slice(0,10)<=day(now())||r.state==='review-pending').slice(0,20).map(r=>({id:r.id,pointId:r.point_id,title:r.name,status:r.state,kind:'task',overdue:r.current_slot.slice(0,10)<day(now()),allowedActions:taskAccess(db,c,r).allowedActions})):[]
 return {risks,recentResults,nextArrangements,todos}
}
function observationView(db,r,c=null){
 const link=db.prepare('SELECT occurrence_id,source FROM inspection_links WHERE yard_id=? AND observation_id=? AND active=1').get(r.yard_id,r.id)
 const attachments=db.prepare("SELECT attachment_id FROM attachment_links WHERE yard_id=? AND object_type='observation' AND object_id=? ORDER BY attachment_id").all(r.yard_id,r.id).map(x=>x.attachment_id)
 const allowedActions=[]
 if(c?.role==='manager'&&r.status==='active'){
  const designated=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(r.yard_id)
  if(!sourceLocked(db,r.yard_id,r.id)&&(c.i.id===r.actor_id||c.i.id===designated?.manager_id))allowedActions.push('correct')
  if(c.i.id===r.actor_id&&!link&&JSON.parse(r.candidate_ids_json).some(tid=>!db.prepare('SELECT 1 FROM inspection_links WHERE yard_id=? AND observation_id=? AND occurrence_id=?').get(r.yard_id,r.id,tid)&&candidatesFor(db,c,r.point_id,r.service_code,r.business_date).some(t=>t.id===tid)))allowedActions.push('link')
 }
 return {allowedActions,id:r.id,yardId:r.yard_id,pointId:r.point_id,actorId:r.actor_id,role:r.role,source:r.source,result:r.result,serviceCode:r.service_code,configId:r.config_id,problemOption:r.problem_option,note:r.note,reading:r.reading_value,readingUnit:r.reading_unit,observedAt:r.observed_at,businessDate:r.business_date,submittedAt:r.submitted_at,backfillReason:r.backfill_reason,safeReason:r.safe_reason,recheckDate:r.recheck_date,status:r.status,version:r.version,candidates:JSON.parse(r.candidate_ids_json),matching:link?(link.source==='auto'?'auto-linked':'manually-linked'):(r.matching==='auto-linked'?'needs-selection':r.matching),taskId:link?.occurrence_id??null,attachmentIds:attachments}
}
function issueView(db,r,c=null,includeOrder=false){
 const resolved=!!resolutionRow(db,r.yard_id,r.id),link=includeOrder?issueOrderLink(db,r,c):{},actions=c?.role==='manager'&&!resolved?['progress']:[]
 if(includeOrder&&!resolved&&c?.role==='manager'&&link.workOrder?.status==='closed'&&db.prepare('SELECT 1 FROM onboarding_yards WHERE yard_id=? AND manager_id=?').get(r.yard_id,c.i.id))actions.push('resolve')
 return {...link,allowedActions:actions,id:r.id,yardId:r.yard_id,pointId:r.point_id,priority:r.priority,status:issueStatus(db,r),description:r.description,assignedId:r.assigned_id,createdAt:r.created_at,updatedAt:r.updated_at,version:r.version,
 sources:db.prepare('SELECT id,observation_id AS observationId,kind,actor_id AS actorId,at,note FROM issue_sources WHERE yard_id=? AND issue_id=? ORDER BY at,id').all(r.yard_id,r.id),
 progress:db.prepare('SELECT id,actor_id AS actorId,at,text FROM issue_progress WHERE yard_id=? AND issue_id=? ORDER BY at,id').all(r.yard_id,r.id),
 attachmentIds:db.prepare("SELECT DISTINCT attachment_id FROM attachment_links WHERE yard_id=? AND object_type='issue' AND object_id=? ORDER BY attachment_id").all(r.yard_id,r.id).map(x=>x.attachment_id)}
}
function issueRows(db,yard,p,c=null){return db.prepare('SELECT * FROM issues WHERE yard_id=? AND (? IS NULL OR point_id=?) ORDER BY updated_at DESC,id').all(yard,p,p).map(r=>issueView(db,r,c,true))}
function observationRows(db,yard,p,c=null){return db.prepare('SELECT * FROM inspection_observations WHERE yard_id=? AND (? IS NULL OR point_id=?) ORDER BY submitted_at DESC,id').all(yard,p,p).map(r=>observationView(db,r,c))}
function event(db,c,kind,id,reason=null,prev=null,next=null){db.prepare('INSERT INTO observation_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),c.yard.id,c.i.id,c.role,kind,id,now(),reason,prev,next)}
function planEvent(db,c,kind,id,reason,before,after){db.prepare('INSERT INTO planning_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),c.yard.id,c.i.id,c.role,kind,id,now(),reason,JSON.stringify(before),JSON.stringify(after))}
function linkTask(db,c,obs,task,source,reason){
 const target=obs.result==='not-inspected'||(obs.result==='urgent'&&obs.safe_reason)?'not-inspected':'review-pending'
 const oldVersion=task.version,newVersion=oldVersion+1
 db.prepare('INSERT INTO inspection_links(yard_id,observation_id,occurrence_id,linked_by,at,source,task_version_before,task_version_after,task_state_before,active,reason) VALUES(?,?,?,?,?,?,?,?,?,1,?)').run(c.yard.id,obs.id,task.id,c.i.id,now(),source,oldVersion,newVersion,task.state,reason)
 const updated=db.prepare('UPDATE task_occurrences SET state=?,version=?,updated_at=? WHERE yard_id=? AND id=? AND version=?').run(target,newVersion,now(),c.yard.id,task.id,oldVersion)
 if(updated.changes!==1)throw Error('Task version check failed.')
 planEvent(db,c,'task:observation-linked',task.id,reason,taskView(task),{...taskView(task),state:target,version:newVersion,observationId:obs.id})
}
function unbind(db,c,obs,reason,reviewReturned=false){
 const l=db.prepare('SELECT * FROM inspection_links WHERE yard_id=? AND observation_id=? AND active=1').get(c.yard.id,obs.id)
 if(!l)return
 const task=db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND id=?').get(c.yard.id,l.occurrence_id)
 db.prepare('UPDATE inspection_links SET active=0,cleared_at=?,cleared_reason=? WHERE yard_id=? AND observation_id=? AND occurrence_id=? AND active=1').run(now(),reason,c.yard.id,obs.id,l.occurrence_id)
 if(task&&['review-pending','not-inspected','reviewed'].includes(task.state)){
   // Invalidate derived completion, but preserve the prior action and slot in audit.
   const state=task.state==='reviewed'||reviewReturned?'in-progress':l.task_state_before
   db.prepare('UPDATE task_occurrences SET state=?,version=version+1,updated_at=? WHERE yard_id=? AND id=?').run(state,now(),c.yard.id,task.id)
   planEvent(db,c,'task:observation-unlinked',task.id,reason,taskView(task),{...taskView(task),state,version:task.version+1,observationId:obs.id})
 }
}
const routes=new Set(['/api/observation-drafts','/api/observations','/api/issues','/api/attachments'])
const detailPattern=/^\/api\/(points|observation-drafts|observations|issues|attachments|tasks)\/([A-Za-z0-9_-]{1,100})(?:\/(link|correct|progress|original|preview|review))?$/
export async function dispatchObservation(db,demo,req,res,{context,json,send,fail,jpeg=false}){
 const url=new URL(req.url,'http://localhost'),path=url.pathname,method=req.method,match=path.match(detailPattern)
 if(!routes.has(path)&&!match)return false
 const [,kind,id,op]=match??[]
 const getAllowed=routes.has(path)&&['/api/observations','/api/issues'].includes(path)||match&&(!op&&['points','observation-drafts','observations','issues','attachments'].includes(kind)||kind==='attachments'&&['original','preview'].includes(op))
 const postAllowed=['/api/observation-drafts','/api/observations','/api/attachments'].includes(path)||match&&(kind==='observations'&&['link','correct'].includes(op)||kind==='issues'&&op==='progress'||kind==='attachments'&&op==='review'||kind==='tasks'&&op==='review')
 if(method==='GET'&&!getAllowed||method==='POST'&&!postAllowed||!['GET','POST'].includes(method))return false
 const bad=m=>fail(400,'INVALID_INPUT',m),deny=m=>fail(403,'FORBIDDEN',m),conflict=m=>fail(409,'STATE_CONFLICT',m),missing=()=>fail(404,'NOT_FOUND','当前院落记录不可用。')
 const scoped=(table,yard,id)=>db.prepare('SELECT * FROM '+table+' WHERE yard_id=? AND id=?').get(yard,id)
 const str=(v,l,max,opt=false)=>{if(opt&&(v==null||v===''))return null;if(typeof v!=='string'||!v.trim()||[...v.trim()].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v))bad(l+'格式无效。');return v.trim()}
 const obj=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))bad('提交字段不正确。');return v}
 const date=(v,opt=true)=>{if(opt&&(v==null||v===''))return null;if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))bad('日期无效。');const d=new Date(v+'T00:00:00Z');if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==v)bad('日期无效。');return v}
 const observedTime=(v)=>{if(v==null||v==='')return null;if(typeof v!=='string'||!Number.isFinite(+new Date(v))||new Date(v).toISOString()!==v||v>now())bad('观察时间必须为有效且不晚于提交的 UTC 时间。');return v}
 const assertPoint=(yard,p)=>{if(!pointRow(db,yard,p))missing()}
 const checkCode=(yard,p,code)=>{if(!validateScanContext(db,yard,p,code))fail(409,'SCAN_CONTEXT_INVALID','扫码位置不符或标签已停用，请停止填写并重新核对。')}
 const manager=c=>{if(c.role!=='manager')deny('仅当前有效管家可提交现场事实。')}
 const assertVersion=(r,v)=>{if(!Number.isSafeInteger(v)||v<1)bad('版本无效。');if(r.version!==v)fail(409,'VERSION_CONFLICT','记录版本已变化，请刷新。',{currentVersion:r.version})}
 const draft=(c,id,p=null)=>{
   const row=scoped('observation_drafts',c.yard.id,id)
   if(!row||row.actor_id!==c.i.id||row.role!==c.role||p&&row.point_id!==p)missing()
   if(row.state!=='open')conflict('草稿已提交，请查看原回执。')
   if(row.source==='scan')checkCode(c.yard.id,row.point_id,row.scan_code)
   assertPoint(c.yard.id,row.point_id)
   return row
 }
 const attachments=(body)=>{const a=body.attachmentIds??[];if(!Array.isArray(a)||a.length>6||a.some(x=>typeof x!=='string'||!x)||new Set(a).size!==a.length)bad('必须逐张选择不重复的附件，最多6张。');return a}
 const verifyAttachments=(store,c,d,ids)=>{
   for(const aid of ids){
     const row=db.prepare('SELECT * FROM attachments WHERE yard_id=? AND id=?').get(c.yard.id,aid)
     if(!row||row.draft_id!==d.id||row.point_id!==d.point_id||row.uploaded_by!==c.i.id||row.uploader_role!==c.role||row.state!=='upload-draft')missing()
     store.readOriginal(scopeOf(c),aid) // verify persisted length/hash; never treat an unuploaded ID as photo evidence
   }
 }
 const ruleCheck=(cfg,input,ids)=>{
   const result=input.result,safety=result==='urgent'&&!!input.safeReason
   if(result==='normal'&&input.problemOption)bad('正常记录不可沿用异常选项。')
   if(issueResults.has(result)){
     if(!input.note&&!input.problemOption&&!input.safeReason)bad('请记录问题现象。')
     if(cfg?.problemOptions?.length){
       if(!cfg.problemOptions.includes(input.problemOption))bad('请按所选点位服务选择实际问题。')
       if(input.problemOption==='其他'&&!input.note&&!input.safeReason)bad('其他问题需说明。')
     }
     if(!ids.length&&!safety)bad('该状态需要真实上传照片；危险时选择先避险并记录原因与复查。')
   }
   if(result==='site-treated'&&!input.note)bad('请写明实际现场措施，不代表工单已关闭。')
   if(result==='not-inspected'&&(!input.note||!input.recheckDate))bad('未能检查需要原因与复查日期。')
   if(input.safeReason&&result!=='urgent')bad('仅危险情形可因先避险记录缺图原因。')
   if(safety&&!input.recheckDate)bad('先避险需要安排复查日期。')
   if(cfg?.photoRule==='always'&&!ids.length&&result!=='not-inspected'&&!safety)bad('当前服务要求照片，尚未收到原件。')
   if(cfg?.readingRule&&result!=='not-inspected'&&!safety){
     if(input.reading==null||input.readingUnit!==cfg.readingRule.unit)bad('请按当前配置填写真实读数和单位。')
   }else if(cfg?.readingRule&&input.reading!=null&&input.readingUnit!==cfg.readingRule.unit)bad('读数单位不一致。')
   if(input.reading!=null&&!input.readingUnit)bad('读数需要明确单位。')
   if(input.reading==null&&input.readingUnit)bad('未记录读数不能选择单位。')
 }
 const receipt=(c,body,key)=>{
   const old=db.prepare('SELECT * FROM v03b_receipts WHERE yard_id=? AND actor_id=? AND role=? AND operation=? AND client_id=?').get(c.yard.id,c.i.id,c.role,path,key)
   if(!old)return null
   if(old.body_digest!==hash(canonical(body)))fail(409,'IDEMPOTENCY_CONFLICT','同一提交编号已对应不同内容。')
   const stored=JSON.parse(old.response_json)
   // Old records are read-only receipts, not live object authority or an instruction to bypass a stopped label.
   let historical=false
   if(stored.observation){
     const o=scoped('inspection_observations',c.yard.id,stored.observation.id)
     if(!o)missing()
     const live=observationView(db,o,c)
     if(o.version!==stored.observation.version||JSON.stringify(live.allowedActions)!==JSON.stringify(stored.observation.allowedActions)){historical=true;stored.observation={...stored.observation,allowedActions:[]}}
   }
   if(stored.issue){const live=scoped('issues',c.yard.id,stored.issue.id);if(!live)missing();if(live.version!==stored.issue.version||resolutionRow(db,c.yard.id,live.id)){historical=true;stored.issue={...stored.issue,allowedActions:[]}}}
   if(stored.draft){const live=scoped('observation_drafts',c.yard.id,stored.draft.id);if(!live||live.actor_id!==c.i.id)missing();if(live.state!==stored.draft.state||(live.source==='scan'&&!validateScanContext(db,c.yard.id,live.point_id,live.scan_code))){historical=true;stored.draft={...stored.draft,state:live.state,canWrite:false}}}
   if(stored.occurrence){const live=scoped('task_occurrences',c.yard.id,stored.occurrence.id);if(!live)missing();if(live.version!==stored.occurrence.version)historical=true}
   return {...stored,replayed:true,...(historical?{historicalReceipt:true}:{})}
 }
 const save=(c,body,key,response)=>{
   const out={...response,yardId:c.yard.id}
   db.prepare('INSERT INTO v03b_receipts VALUES(?,?,?,?,?,?,?,?)').run(c.yard.id,c.i.id,c.role,path,key,hash(canonical(body)),JSON.stringify(out),now())
   return {...out,replayed:false}
 }
 try{
  if(method==='GET'){
   const c=context(db,req),yard=c.yard.id
   if(kind==='attachments'){
     const store=attachmentStore(db,{jpeg})
     if(op==='preview')return sendPreview(res,()=>{
       const current=context(db,req)
       if(!db.prepare("SELECT 1 FROM attachment_links WHERE yard_id=? AND attachment_id=? AND object_type='observation'").get(current.yard.id,id))missing()
       return store.readOriginal(scopeOf(current),id)
     })
     if(op==='original'){
       const r=store.readOriginal(scopeOf(c),id);res.writeHead(200,r.headers);res.end(r.bytes);return true
     }
     const a=store.readMetadata(scopeOf(c),id),designated=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(yard)
     send(res,200,{yardId:yard,attachment:{...a,allowedActions:c.role==='manager'&&c.i.id===designated?.manager_id&&a.state==='attached'?['review']:[]}});return true
   }
   let out
   if(kind==='points'){
     const point=pointRow(db,yard,id)
     if(!point)missing()
     if(url.searchParams.has('scanCode'))checkCode(yard,id,url.searchParams.get('scanCode'))
     const exact=db.prepare("SELECT * FROM inspection_observations WHERE yard_id=? AND point_id=? AND status='active' ORDER BY observed_at IS NULL,observed_at DESC,submitted_at DESC,id LIMIT 1").get(yard,id)
     const latest=exact?observationView(db,exact,c):null
     out={point:{...point,status:latest?.observedAt?latest.result:'not-recorded'},configs:configsFor(db,yard,id),candidates:candidatesFor(db,c,id,null,day(now())).map(taskView),latestObservation:latest,issues:issueRows(db,yard,id,c),tasks:db.prepare('SELECT * FROM task_occurrences WHERE yard_id=? AND point_id=? ORDER BY current_slot,id').all(yard,id).map(r=>taskAccess(db,c,r)),canObserve:c.role==='manager'}
   }else if(kind==='observation-drafts'){
     const r=scoped('observation_drafts',yard,id)
     if(!r||r.actor_id!==c.i.id||r.role!==c.role)missing()
     out={draft:draftRow(r)}
   }else if(kind==='observations'){
     const r=scoped('inspection_observations',yard,id);if(!r)missing()
     out={observation:observationView(db,r,c)}
   }else if(kind==='issues'){
     const r=scoped('issues',yard,id);if(!r)missing()
     out={issue:issueView(db,r,c,true)}
   }else{
     const p=url.searchParams.get('pointId')
     if(p)assertPoint(yard,p)
     out=path==='/api/observations'?{observations:observationRows(db,yard,p,c)}:{issues:issueRows(db,yard,p,c)}
   }
   send(res,200,{...out,yardId:yard});return true
  }
  let c=context(db,req);manager(c)
  const body=await json(req,path==='/api/attachments'?12*1024*1024:16384)
  // Attachment upload owns its atomic transaction; it rechecks live scope and active draft itself.
  if(path==='/api/attachments'){
    c=context(db,req);manager(c);obj(body,['pointId','draftId','clientRequestId','mimeType','sha256','base64','capturedAt','captureSource','backfillReason'])
    const p=str(body.pointId,'点位',100),did=str(body.draftId,'草稿',100)
    if(typeof body.clientRequestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(body.clientRequestId))bad('附件提交编号无效。')
    const prior=db.prepare("SELECT 1 FROM attachment_receipts WHERE yard_id=? AND actor_id=? AND role=? AND command='upload' AND key=?").get(c.yard.id,c.i.id,c.role,body.clientRequestId??null)
    const d=prior?scoped('observation_drafts',c.yard.id,did):draft(c,did,p)
    if(!d||d.actor_id!==c.i.id||d.role!==c.role||d.point_id!==p)missing()
    const store=attachmentStore(db,{jpeg})
    const result=store.upload(scopeOf(c),{pointId:p,draftId:d.id,clientRequestId:body.clientRequestId,mimeType:body.mimeType,sha256:body.sha256,bytes:decodeAttachmentBase64(body.base64),capturedAt:body.capturedAt??null,captureSource:body.captureSource,backfillReason:body.backfillReason})
    const historical=result.replayed&&!draftValid(db,d,scopeOf(c))
    send(res,result.replayed?200:201,{...result,yardId:c.yard.id,...(historical?{historicalReceipt:true,canWrite:false}:{})});return true
  }
  if(kind==='attachments'&&op==='review'){
    c=context(db,req);manager(c);obj(body,['decision','reason','clientRequestId'])
    const result=attachmentStore(db,{jpeg}).review(scopeOf(c),id,body)
    send(res,result.replayed?200:201,{...result,yardId:c.yard.id});return true
  }
  const r=tx(db,()=>{
    c=context(db,req);manager(c);const yard=c.yard.id
    const key=str(body?.clientRequestId,'提交编号',100),old=receipt(c,body,key)
    if(old)return old
    let out
    if(path==='/api/observation-drafts'){
      obj(body,['pointId','source','scanCode','clientRequestId'])
      const p=str(body.pointId,'点位',100),source=body.source,code=str(body.scanCode,'原扫码编号',100,true)
      assertPoint(yard,p)
      if(!['manual','scan'].includes(source)||source==='manual'&&code!==null)bad('请明确选择手工核对或扫码来源。')
      if(source==='scan')checkCode(yard,p,code)
      const did=randomUUID(),at=now()
      db.prepare("INSERT INTO observation_drafts(id,yard_id,point_id,actor_id,role,source,scan_code,state,created_at) VALUES(?,?,?,?,?,?,?,'open',?)").run(did,yard,p,c.i.id,c.role,source,code,at)
      out={draft:draftRow(scoped('observation_drafts',yard,did))}
    }else if(path==='/api/observations'){
      obj(body,['draftId','pointId','clientRequestId','result','serviceCode','problemOption','note','reading','readingUnit','observedAt','backfillReason','attachmentIds','safeReason','recheckDate','issueId'])
      const p=str(body.pointId,'点位',100),d=draft(c,str(body.draftId,'草稿',100),p),result=body.result
      if(!results.includes(result))bad('请明确选择实际状态，不能默认正常。')
      const at=now(),observed=observedTime(body.observedAt),business=day(observed??at),backfill=str(body.backfillReason,'补录原因',1000,true),service=str(body.serviceCode,'服务',80,true)
      if(observed&&business<day(at)&&!backfill)bad('跨日补录须记录原因。')
      const recheck=date(body.recheckDate)
      if(recheck&&recheck<day(at))bad('复查日期不得早于当前业务日。')
      const option=str(body.problemOption,'问题选项',80,true),note=str(body.note,'事实说明',2000,true),safe=str(body.safeReason,'先避险原因',1000,true)
      const reading=body.reading??null,unit=str(body.readingUnit,'读数单位',30,true)
      if(reading!=null&&(typeof reading!=='number'||!Number.isFinite(reading)||Math.abs(reading)>1e12))bad('真实读数格式不正确。')
      const ids=attachments(body),store=attachmentStore(db,{jpeg});verifyAttachments(store,c,d,ids)
      // A temporary report cannot resolve a task under transfer or already handed over.
      const candidates=candidatesFor(db,c,p,service,business)
      const cs=service?candidates:candidates.filter(t=>{
       const transfer=db.prepare("SELECT kind,after_json FROM planning_events WHERE yard_id=? AND object_id=? AND kind IN ('task:handoff:offer','task:handoff:accept') ORDER BY rowid DESC LIMIT 1").get(yard,t.id)
       return !transfer||transfer.kind!=='task:handoff:accept'&&!currentOffer(db,t,JSON.parse(transfer.after_json))
      })
      const unique=candidates.length===1&&cs.length===1&&observed&&business===day(at)&&cs[0].current_slot.slice(0,10)===business?cs[0]:null
      const explicit=service?configsFor(db,yard,p).find(x=>x.serviceCode===service):null
      if(service&&!explicit&&!unique)conflict('所选服务未有效配置，请明确改为临时报事。')
      const cfg=unique?eligibleConfig(db,yard,p,unique.config_id):explicit
      ruleCheck(cfg,{result,problemOption:option,note,safeReason:safe,recheckDate:recheck,reading,readingUnit:unit},ids)
      const rid=randomUUID(),matching=unique?'auto-linked':cs.length?'needs-selection':'no-match'
      db.prepare("INSERT INTO inspection_observations(id,yard_id,point_id,actor_id,role,draft_id,source,result,service_code,config_id,problem_option,note,reading_value,reading_unit,observed_at,business_date,submitted_at,backfill_reason,safe_reason,recheck_date,candidate_ids_json,matching) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
       .run(rid,yard,p,c.i.id,c.role,d.id,d.source,result,service??cfg?.serviceCode??null,cfg?.id??null,option,note,reading,unit,observed,business,at,backfill,safe,recheck,JSON.stringify(cs.map(x=>x.id)),matching)
      const obs=scoped('inspection_observations',yard,rid)
      for(const aid of ids)store.attachWithin(scopeOf(c),aid,{objectType:'observation',objectId:rid,stage:'observation',clientRequestId:randomUUID()})
      let issue=null
      if(issueResults.has(result)){
        const eid=str(body.issueId,'问题编号',100,true)
        if(eid){
          const current=scoped('issues',yard,eid);if(!current||current.point_id!==p)missing();if(resolutionRow(db,yard,eid))conflict('已结案问题不能新增来源，请另报新问题。')
          const severity={'site-treated':1,attention:1,abnormal:2,urgent:3}
          const priority=severity[result]>severity[current.priority]?result:current.priority
          db.prepare('UPDATE issues SET priority=?,updated_at=?,version=version+1 WHERE yard_id=? AND id=?').run(priority,at,yard,eid)
          issue=scoped('issues',yard,eid)
        }else{
          const iid=randomUUID()
          db.prepare("INSERT INTO issues(id,yard_id,point_id,priority,status,description,assigned_id,created_at,updated_at) VALUES(?,?,?,?,'open',?,?,?,?)").run(iid,yard,p,result,note??option??safe,c.i.id,at,at)
          issue=scoped('issues',yard,iid)
        }
        db.prepare('INSERT INTO issue_sources VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),yard,issue.id,rid,'observation',c.i.id,at,note??option??safe)
        for(const aid of ids)store.attachWithin(scopeOf(c),aid,{objectType:'issue',objectId:issue.id,stage:'observation',clientRequestId:randomUUID()})
      }else if(body.issueId!=null)bad('非问题状态不能冒充问题处置；请单独补进展。')
      if(unique)linkTask(db,c,obs,unique,'auto','唯一同业务日实际观察关联，仍需复核。')
      db.prepare("UPDATE observation_drafts SET state='submitted',submitted_at=? WHERE yard_id=? AND id=?").run(at,yard,d.id)
      event(db,c,'observation:submit',rid,null,0,1)
      out={observation:observationView(db,obs,c),issue:issue?issueView(db,issue,c):null}
    }else if(kind==='observations'&&op==='link'){
      obj(body,['taskId','expectedVersion','reason','clientRequestId'])
      const obs=scoped('inspection_observations',yard,id);if(!obs)missing()
      if(obs.actor_id!==c.i.id)deny('仅原观察提交者可显式关联。')
      assertVersion(obs,body.expectedVersion)
      if(obs.status!=='active'||db.prepare('SELECT 1 FROM inspection_links WHERE yard_id=? AND observation_id=? AND active=1').get(yard,id))conflict('观察已补正或已有任务关联。')
      const tid=str(body.taskId,'任务编号',100)
      if(!JSON.parse(obs.candidate_ids_json).includes(tid)||db.prepare('SELECT 1 FROM inspection_links WHERE yard_id=? AND observation_id=? AND occurrence_id=?').get(yard,id,tid))conflict('此任务不是原观察提交时的候选。')
      const task=candidatesFor(db,c,obs.point_id,obs.service_code,obs.business_date).find(x=>x.id===tid)
      if(!task)conflict('任务状态、责任人或委托授权已变化。')
      const reason=str(body.reason,'关联原因',1000,true)
      if((!obs.observed_at||obs.business_date!==day(obs.submitted_at)||task.current_slot.slice(0,10)!==obs.business_date)&&!reason)bad('跨日或观察时间未知须明确说明关联原因。')
      const ids=observationView(db,obs).attachmentIds
      const store=attachmentStore(db,{jpeg})
      for(const aid of ids){const a=store.readMetadata(scopeOf(c),aid);if(a.state==='rejected')conflict('有照片被退回，请提交新证据。');store.readOriginal(scopeOf(c),aid)}
      ruleCheck(eligibleConfig(db,yard,obs.point_id,task.config_id),{result:obs.result,problemOption:obs.problem_option,note:obs.note,safeReason:obs.safe_reason,recheckDate:obs.recheck_date,reading:obs.reading_value,readingUnit:obs.reading_unit},ids)
      linkTask(db,c,obs,task,'manual',reason??'原候选明确选择。')
      db.prepare('UPDATE inspection_observations SET version=version+1 WHERE yard_id=? AND id=?').run(yard,id)
      event(db,c,'observation:link',id,reason,obs.version,obs.version+1)
      out={observation:observationView(db,scoped('inspection_observations',yard,id),c)}
    }else if(kind==='observations'&&op==='correct'){
      obj(body,['expectedVersion','reason','clientRequestId'])
      const obs=scoped('inspection_observations',yard,id);if(!obs)missing()
      const designated=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(yard)
      if(obs.actor_id!==c.i.id&&designated?.manager_id!==c.i.id)deny('仅原记录人或当前接手责任人可补正。')
      if(sourceLocked(db,yard,id))conflict('结案来源须另行确认补正规则。');assertVersion(obs,body.expectedVersion);if(obs.status!=='active')conflict('该观察已补正。')
      const reason=str(body.reason,'补正原因',1000)
      unbind(db,c,obs,reason)
      db.prepare("UPDATE inspection_observations SET status='corrected',version=version+1 WHERE yard_id=? AND id=?").run(yard,id)
      event(db,c,'observation:correct',id,reason,obs.version,obs.version+1)
      out={observation:observationView(db,scoped('inspection_observations',yard,id),c)}
    }else if(kind==='issues'&&op==='progress'){
      obj(body,['draftId','text','attachmentIds','expectedVersion','clientRequestId'])
      const issue=scoped('issues',yard,id);if(!issue)missing();if(resolutionRow(db,yard,id))conflict('已结案问题不得补进展。')
      assertVersion(issue,body.expectedVersion)
      const d=draft(c,str(body.draftId,'草稿',100),issue.point_id)
      const text=str(body.text,'进展事实',2000),ids=attachments(body),store=attachmentStore(db,{jpeg});verifyAttachments(store,c,d,ids)
      const at=now(),pid=randomUUID()
      db.prepare('INSERT INTO issue_progress VALUES(?,?,?,?,?,?,?)').run(pid,yard,id,c.i.id,at,text,d.id)
      db.prepare('INSERT INTO issue_sources VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),yard,id,null,'progress',c.i.id,at,text)
      for(const aid of ids)store.attachWithin(scopeOf(c),aid,{objectType:'issue',objectId:id,stage:'during',clientRequestId:randomUUID()})
      db.prepare('UPDATE issues SET version=version+1,updated_at=? WHERE yard_id=? AND id=?').run(at,yard,id)
      db.prepare("UPDATE observation_drafts SET state='submitted',submitted_at=? WHERE yard_id=? AND id=?").run(at,yard,d.id)
      event(db,c,'issue:progress',id,null,issue.version,issue.version+1)
      out={issue:issueView(db,scoped('issues',yard,id),c)}
    }else if(kind==='tasks'&&op==='review'){
      obj(body,['expectedVersion','decision','reason','clientRequestId'])
      const task=scoped('task_occurrences',yard,id);if(!task)missing()
      const owner=db.prepare('SELECT manager_id FROM onboarding_yards WHERE yard_id=?').get(yard)
      if(owner?.manager_id!==c.i.id)deny('仅当前接手责任管家可复核实际发生项。')
      assertVersion(task,body.expectedVersion)
      if(!eligibleConfig(db,yard,task.point_id,task.config_id)||task.state!=='review-pending')conflict('当前任务不是有有效授权的待复核记录。')
      const link=db.prepare('SELECT observation_id FROM inspection_links WHERE yard_id=? AND occurrence_id=? AND active=1').get(yard,id)
      const obs=link&&scoped('inspection_observations',yard,link.observation_id)
      if(!obs||obs.status!=='active'||obs.result==='not-inspected')conflict('没有可复核的实际观察记录。')
      if(!['review','return'].includes(body.decision))bad('请选择复核通过或待补。')
      const reason=str(body.reason,'复核说明',1000,body.decision==='review')
      if(body.decision==='review'){
        const store=attachmentStore(db,{jpeg})
        for(const aid of observationView(db,obs).attachmentIds){const a=store.readMetadata(scopeOf(c),aid);if(a.state==='rejected')conflict('照片待补，不得复核通过。');store.readOriginal(scopeOf(c),aid)}
        db.prepare("UPDATE task_occurrences SET state='reviewed',version=version+1,updated_at=? WHERE yard_id=? AND id=?").run(now(),yard,id)
        planEvent(db,c,'task:reviewed',id,reason,taskView(task),{...taskView(scoped('task_occurrences',yard,id)),observationId:obs.id})
      }else{
        unbind(db,c,obs,reason,true)
        event(db,c,'task:review-returned',id,reason,task.version,task.version+1)
        // Fact stays active; returned pending task is available for new observation and explicit review.
      }
      out={occurrence:taskView(scoped('task_occurrences',yard,id))}
    }else missing()
    return save(c,body,key,out)
  })
  send(res,r.replayed?200:201,r);return true
 }catch(e){
  if(e instanceof AttachmentError)fail(e.status,e.code,e.message)
  throw e
 }
}

export function inspectionProgress(db,c,params,fail){
 // Use the original configuration, even if the yard has since changed its rules.
 const store=attachmentStore(db),scope=scopeOf(c)
 const rule=db.prepare('SELECT photo_rule FROM service_configs WHERE yard_id=? AND point_id=? AND id=?')
 const photos=db.prepare("SELECT attachment_id,point_id,stage FROM attachment_links WHERE yard_id=? AND object_type='observation' AND object_id=?")
 function evidenceValid(task,obs){
  const cfg=rule.get(scope.yardId,task.point_id,task.config_id)
  const source=obs.config_id?rule.get(scope.yardId,obs.point_id,obs.config_id):cfg
  if(!cfg||!source)return false
  const links=photos.all(scope.yardId,obs.id)
  if(!links.length)return cfg.photo_rule!=='always'&&source.photo_rule!=='always'&&!issueResults.has(obs.result)
  try{
   return links.every(link=>{
    if(link.point_id!==obs.point_id||link.stage!=='observation')return false
    const photo=store.readMetadata(scope,link.attachment_id)
    if(!['attached','reviewed'].includes(photo.state)||photo.draftId!==obs.draft_id||photo.pointId!==obs.point_id)return false
    store.readOriginal(scope,photo.id) // Existing read permission, length and digest. Never return image bytes.
    return true
   })
  }catch(e){
   if(e instanceof AttachmentError)return false
   throw e
  }
 }
 return progress(db,c,params,{fail,today:day(now()),eligibleConfig,activeMember,taskAccess,evidenceValid})
}
