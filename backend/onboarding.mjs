import {saveEvidence,checkEvidence,sendEvidence,evidenceRows} from './handover-evidence.mjs'
import {weekday,operation,weekdayDigest,evidence,review as reviewRule} from './weekday.mjs'
import {custodyRead,writeCustody,verifyCustodyAction,managers,safeNote} from './custody.mjs'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
const now=()=>new Date().toISOString()
const digest=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex')
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x
const code=()=>randomBytes(15).toString('base64url')
const day=(at=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(at)
const schema=`
CREATE TABLE IF NOT EXISTS v02_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL,checksum TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS onboarding_yards (
 yard_id TEXT PRIMARY KEY REFERENCES yards(id),manager_id TEXT NOT NULL REFERENCES identities(id),owner_id TEXT NOT NULL REFERENCES identities(id),
 activated_at TEXT,created_at TEXT NOT NULL,CHECK(manager_id<>owner_id)
);
CREATE TABLE IF NOT EXISTS zones(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),name TEXT NOT NULL,sort_order INTEGER NOT NULL CHECK(sort_order>=0), created_at TEXT NOT NULL,
 UNIQUE(yard_id,id),UNIQUE(yard_id,name)
);
CREATE TABLE IF NOT EXISTS point_details(
 yard_id TEXT NOT NULL,id TEXT NOT NULL,zone_id TEXT NOT NULL,short_no TEXT NOT NULL,created_at TEXT NOT NULL,
 PRIMARY KEY(yard_id,id),UNIQUE(yard_id,short_no),
 FOREIGN KEY(yard_id,id) REFERENCES points(yard_id,id),FOREIGN KEY(yard_id,zone_id) REFERENCES zones(yard_id,id)
);
CREATE TABLE IF NOT EXISTS handover_versions(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),revision INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN('draft','submitted','confirmed','returned','superseded')),
 author_id TEXT NOT NULL REFERENCES identities(id),created_at TEXT NOT NULL,submitted_at TEXT,confirmed_by TEXT REFERENCES identities(id),confirmed_at TEXT,reason TEXT,
 UNIQUE(yard_id,id),UNIQUE(yard_id,revision)
);
CREATE TABLE IF NOT EXISTS handover_items(
 yard_id TEXT NOT NULL,handover_id TEXT NOT NULL,point_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('normal','existing-damage','not-inspected')),note TEXT NOT NULL,
 PRIMARY KEY(yard_id,handover_id,point_id),FOREIGN KEY(yard_id,handover_id) REFERENCES handover_versions(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE IF NOT EXISTS mandate_versions(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),revision INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN('draft','submitted','confirmed','returned','superseded')),
 author_id TEXT NOT NULL REFERENCES identities(id),effective_from TEXT NOT NULL,effective_to TEXT NOT NULL,created_at TEXT NOT NULL,submitted_at TEXT,confirmed_by TEXT REFERENCES identities(id),confirmed_at TEXT,reason TEXT,
 CHECK(effective_from<=effective_to),UNIQUE(yard_id,id),UNIQUE(yard_id,revision)
);
CREATE TABLE IF NOT EXISTS mandate_items(
 yard_id TEXT NOT NULL,mandate_id TEXT NOT NULL,point_id TEXT NOT NULL,service_code TEXT NOT NULL,scope_description TEXT NOT NULL,
 pricing_kind TEXT NOT NULL CHECK(pricing_kind IN('included','quoted','excluded')),frequency TEXT NOT NULL,fee_limit_minor INTEGER NOT NULL CHECK(fee_limit_minor>=0),acceptance_mode TEXT NOT NULL CHECK(acceptance_mode IN('owner','manager')),
 PRIMARY KEY(yard_id,mandate_id,point_id,service_code),FOREIGN KEY(yard_id,mandate_id) REFERENCES mandate_versions(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE IF NOT EXISTS public_intro_versions(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),point_id TEXT,scope_key TEXT NOT NULL,revision INTEGER NOT NULL,
 title TEXT NOT NULL,summary TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('draft','previewed','published','withdrawn')),
 author_id TEXT REFERENCES identities(id),created_at TEXT NOT NULL,previewed_by TEXT REFERENCES identities(id),previewed_at TEXT,published_by TEXT REFERENCES identities(id),published_at TEXT,withdrawn_at TEXT,
 CHECK((point_id IS NULL AND scope_key='') OR(point_id IS NOT NULL AND point_id=scope_key)),
 FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id), UNIQUE(yard_id,id),UNIQUE(yard_id,scope_key,revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS v02_public_one_published ON public_intro_versions(yard_id,scope_key) WHERE state='published';
CREATE TABLE IF NOT EXISTS v02_events(
 id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,operation TEXT NOT NULL,object_id TEXT NOT NULL,at TEXT NOT NULL,reason TEXT
);
CREATE TABLE IF NOT EXISTS v02_receipts(
 yard_key TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,operation TEXT NOT NULL,client_id TEXT NOT NULL,body_digest TEXT NOT NULL,response_json TEXT NOT NULL,created_at TEXT NOT NULL,
 PRIMARY KEY(yard_key,actor_id,role,operation,client_id)
);
`
function tx(db,f){db.exec('BEGIN IMMEDIATE');try{const r=f();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
export const ONBOARDING_SCHEMA_CHECKSUM=createHash('sha256').update(schema+'\npolicy:v02-legacy-demo-only-2026-12-29-1').digest('hex')
export function verifyOnboardingMigration(db){
 const rows=db.prepare('SELECT name,checksum FROM v02_migrations ORDER BY name').all()
 if(rows.length!==1||rows[0].name!=='onboarding-2026-12-29-1'||rows[0].checksum!==ONBOARDING_SCHEMA_CHECKSUM)throw new Error('Unsupported or inconsistent onboarding migration.')
}
export function applyOnboardingMigration(db,{demo=false}={}){
  // Caller must use the core migration transaction. Core must log version 3 with exported checksum.
  db.exec(schema)
  const exists=db.prepare('SELECT 1 FROM v02_migrations LIMIT 1').get()
  if(exists){verifyOnboardingMigration(db);return}
  // v0.1 fixtures are explicit synthetic previews; ordinary data remains closed by default.
  if(demo){
   const old=db.prepare('SELECT c.yard_id,c.point_id,p.title,p.summary,p.published FROM public_intros p JOIN scan_codes c ON c.code=p.code JOIN yards y ON y.id=c.yard_id WHERE c.active=1 AND p.published=1 AND y.public_enabled=1').all()
   for(const r of old)db.prepare("INSERT INTO public_intro_versions(id,yard_id,point_id,scope_key,revision,title,summary,state,created_at,published_at) VALUES(?,?,?,?,1,?,?,'published',?,?)").run(randomUUID(),r.yard_id,r.point_id,r.point_id??'',r.title,r.summary,now(),now())
  } else db.prepare('UPDATE yards SET public_enabled=0').run()
  db.prepare("INSERT INTO v02_migrations VALUES('onboarding-2026-12-29-1',?,?)").run(now(),ONBOARDING_SCHEMA_CHECKSUM)
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Onboarding migration foreign key check failed.')
}
export function migrateOnboarding(db,{demo=false}={}){
 return tx(db,()=>applyOnboardingMigration(db,{demo}))
}
export function readPublicIntro(db,sc){
 if(!db.prepare('SELECT 1 FROM scan_codes c JOIN yards y ON c.yard_id=y.id WHERE c.code=? AND c.yard_id=? AND c.point_id IS ? AND c.active=1 AND y.public_enabled=1').get(sc.code,sc.yard_id,sc.point_id??null))return null
 const row=db.prepare("SELECT title,summary,author_id FROM public_intro_versions WHERE yard_id=? AND scope_key=? AND state='published'").get(sc.yard_id,sc.point_id??'')
 if(!row)return null
 // Preserve the v0.1 demo revocation guard for imported snapshots; never use legacy text as a fallback.
 if(row.author_id===null && !db.prepare('SELECT 1 FROM public_intros p WHERE p.code=? AND p.published=1').get(sc.code))return null
 return {visibility:'public',title:row.title,summary:row.summary}
}
export function serviceAuthorization(db,yardId,at=now()){
 const date=day(new Date(at))
 const y=db.prepare('SELECT * FROM onboarding_yards WHERE yard_id=?').get(yardId)
 const h=latest(db,'handover_versions',yardId)
 const m=latest(db,'mandate_versions',yardId)
 const effective=!!(y?.activated_at&&h?.state==='confirmed'&&m?.state==='confirmed'&&coverage(db,yardId,h.id,m.id)&&m.effective_from<=date&&m.effective_to>=date&&activeMember(db,yardId,y.owner_id,'owner',at)&&activeMember(db,yardId,y.manager_id,'manager',at))
 return {effective,mandateVersionId:effective?m.id:null,reason:effective?null:'现状、委托、成员有效性或启用条件尚未满足'}
}
// Read-only scope query for later schedule/dispatch code: true at yard level is not payment authorization.
export function signedWeekdays(db,yard,id){
 const row=db.prepare('SELECT * FROM mandate_versions WHERE yard_id=? AND id=?').get(yard,id)
 return !!row&&!!evidence(db,mandateRow(db,row)).signed
}
export function serviceScope(db,yardId,pointId,serviceCode){
 const a=serviceAuthorization(db,yardId)
 if(!a.effective)return {allowed:false,priceKind:null,requiresSeparateApproval:true,mandateVersionId:null}
 const row=db.prepare('SELECT pricing_kind,scope_description,fee_limit_minor,acceptance_mode,frequency FROM mandate_items WHERE yard_id=? AND mandate_id=? AND point_id=? AND service_code=?').get(yardId,a.mandateVersionId,pointId,serviceCode)
 const item=row&&{serviceCode,scopeDescription:row.scope_description,pricingKind:row.pricing_kind,frequency:row.frequency}
 const review=row&&reviewRule(item,weekday(item)&&signedWeekdays(db,yardId,a.mandateVersionId))
 const allowed=!!(review?.planningEligible||review?.countLimit)
 return {allowed,priceKind:row?.pricing_kind??null,requiresSeparateApproval:!allowed,mandateVersionId:a.mandateVersionId,scopeDescription:row?.scope_description??null,acceptanceMode:row?.acceptance_mode??null,feeLimitMinor:row?.fee_limit_minor??null}
}
function activeMember(db,yardId,identityId,role,at=now()){
 return !!db.prepare('SELECT 1 FROM memberships WHERE yard_id=? AND identity_id=? AND role=? AND active=1 AND (expires_at IS NULL OR expires_at>?)').get(yardId,identityId,role,at)
}
function latest(db,table,yardId){return db.prepare(`SELECT * FROM ${table} WHERE yard_id=? ORDER BY revision DESC LIMIT 1`).get(yardId)}
function coverage(db,yardId,hid,mid){
 const points=db.prepare('SELECT id FROM points WHERE yard_id=?').all(yardId)
 if(!points.length)return false
 const hids=new Set(db.prepare('SELECT point_id FROM handover_items WHERE yard_id=? AND handover_id=?').all(yardId,hid).map(r=>r.point_id))
 const mitems=db.prepare('SELECT DISTINCT point_id FROM mandate_items WHERE yard_id=? AND mandate_id=?').all(yardId,mid)
 const mids=new Set(mitems.map(r=>r.point_id))
 // Explicit per-point coverage prevents adding unchecked/unclassified facilities at activation.
 return points.length===hids.size&&points.length===mids.size&&points.every(p=>hids.has(p.id)&&mids.has(p.id))
}
function overview(db,yardId){
 const row=db.prepare('SELECT * FROM onboarding_yards WHERE yard_id=?').get(yardId)
 const h=latest(db,'handover_versions',yardId),m=latest(db,'mandate_versions',yardId)
 const auth=serviceAuthorization(db,yardId)
 const bothConfirmed=!!(row&&h?.state==='confirmed'&&m?.state==='confirmed')
 const covered=!!(bothConfirmed&&coverage(db,yardId,h.id,m.id))
 const valid=!!(row&&activeMember(db,yardId,row.owner_id,'owner')&&activeMember(db,yardId,row.manager_id,'manager'))
 const canActivate=bothConfirmed&&covered&&valid&&m.effective_from<=day()&&m.effective_to>=day()
 const pending=[]
 if(!row)pending.push('指定接手责任人和确认业主')
 if(h?.state!=='confirmed')pending.push('确认交接现状')
 if(m?.state!=='confirmed')pending.push('确认委托范围')
 if(bothConfirmed&&!covered)pending.push('补齐全部现有点位的交接与委托分类')
 if(bothConfirmed&&!(m.effective_from<=day()&&m.effective_to>=day()))pending.push('委托尚未生效或已经到期')
 if(row&&!valid)pending.push('责任人权限无效')
 if(canActivate&&!row.activated_at)pending.push('管家启用本院')
 return {yardId,managerId:row?.manager_id??null,ownerId:row?.owner_id??null,status:auth.effective?'active':row?.activated_at?'inactive':canActivate?'ready':'draft',canActivate:canActivate&&!row.activated_at,authorizationEffective:auth.effective,pending,activatedAt:row?.activated_at??null}
}
function handoverRow(db,r){
 return {id:r.id,yardId:r.yard_id,revision:r.revision,state:r.state,authorId:r.author_id,createdAt:r.created_at,submittedAt:r.submitted_at,confirmedBy:r.confirmed_by,confirmedAt:r.confirmed_at,reason:r.reason,
 ...custodyRead(db,r),evidence:evidenceRows(db,r),items:db.prepare('SELECT point_id AS pointId,kind,note FROM handover_items WHERE yard_id=? AND handover_id=? ORDER BY point_id').all(r.yard_id,r.id)}
}
export function mandateRow(db,r){
 return {id:r.id,yardId:r.yard_id,revision:r.revision,state:r.state,authorId:r.author_id,createdAt:r.created_at,submittedAt:r.submitted_at,confirmedBy:r.confirmed_by,confirmedAt:r.confirmed_at,reason:r.reason,effectiveFrom:r.effective_from,effectiveTo:r.effective_to,
 items:db.prepare('SELECT point_id AS pointId,service_code AS serviceCode,scope_description AS scopeDescription,pricing_kind AS pricingKind,frequency,fee_limit_minor AS feeLimitMinor,acceptance_mode AS acceptanceMode FROM mandate_items WHERE yard_id=? AND mandate_id=? ORDER BY point_id,service_code').all(r.yard_id,r.id)}
}
function introRow(r){return {id:r.id,yardId:r.yard_id,pointId:r.point_id,revision:r.revision,state:r.state,title:r.title,summary:r.summary,authorId:r.author_id,createdAt:r.created_at,previewedBy:r.previewed_by,publishedBy:r.published_by,publishedAt:r.published_at,withdrawnAt:r.withdrawn_at}}
const routes=new Set(['/api/onboarding','/api/onboarding/eligible-owners','/api/onboarding/demo-owners','/api/onboarding/start','/api/onboarding/activate','/api/zones','/api/points','/api/handover','/api/mandates','/api/public-intros','/api/public-settings'])
const actionPattern=/^\/api\/(handover|mandates|public-intros)\/([A-Za-z0-9_-]{1,100})\/(submit|confirm|return|preview|publish|withdraw)$/
export async function dispatchOnboarding(db,demo,req,res,{identity,context,json,send,fail,validators}){
 const path=new URL(req.url,'http://localhost').pathname,method=req.method, action=path.match(actionPattern)
 const photo=method==='GET'&&path.match(/^\/api\/handover\/([\w-]{1,100})\/evidence\/([\w-]{1,100})\/original$/)
 if(!routes.has(path)&&!action&&!photo)return false
 if(method==='GET'&&!photo&& !['/api/onboarding','/api/onboarding/eligible-owners','/api/onboarding/demo-owners','/api/zones','/api/handover','/api/mandates','/api/public-intros'].includes(path))return false
 if(method!=='GET'&&method!=='POST')return false
 const invalid=m=>fail(400,'INVALID_INPUT',m)
 const deny=m=>fail(403,'FORBIDDEN',m)
 const conflict=m=>fail(409,'STATE_CONFLICT',m)
 const notFound=()=>fail(404,'NOT_FOUND','未找到当前院落可用的记录。')
 const str=(v,label,max,optional=false)=>{
  if(optional&&(v===null||v===undefined||v===''))return ''
  if(typeof v!=='string'||!v.trim()||[...v.trim()].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v))invalid(label+'格式无效。')
  return v.trim()
 }
 const shape=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))invalid('提交字段不正确。');return v}
 const date=(v,label)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))invalid(label+'日期无效。');const d=new Date(v+'T00:00:00Z');if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==v)invalid(label+'日期无效。');return v}
 const choice=(v,vals,label)=>{if(!vals.includes(v))invalid(label+'选项无效。');return v}
 const manager=c=>{if(c.role!=='manager')deny('仅当前管家身份可操作。')}
 const owner=c=>{if(c.role!=='owner')deny('仅当前业主身份可操作。')}
 const onboard=(c)=>{const row=db.prepare('SELECT * FROM onboarding_yards WHERE yard_id=?').get(c.yard.id);if(!row)conflict('请先建立接手草稿。');return row}
 const managerDesignated=c=>{manager(c);const row=onboard(c);if(c.i.id!==row.manager_id)deny('仅本次接手责任人可操作。');if(row.activated_at)conflict('已启用院落的资料或合同变更须在后续独立变更流程处理。');return row}
 const confirmOwner=(c,row)=>{owner(c);if(c.i.id!==row.owner_id)deny('不是本次指定的确认业主。')}
 const point=(yard,p)=>{if(!db.prepare('SELECT 1 FROM points WHERE yard_id=? AND id=?').get(yard,p))notFound()}
 const event=(c,operation,id,reason=null)=>db.prepare('INSERT INTO v02_events VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),c.yard.id,c.i.id,c.role,operation,id,now(),reason)
 const archiveAck=(yard,version,author)=>!!db.prepare("SELECT 1 FROM v02_events WHERE yard_id=? AND object_id=? AND actor_id=? AND role='manager' AND operation='mandate:archive-only:submit'").get(yard,version,author)
 const emit=(r)=>{send(res,r.replayed?200:201,r);return true}
 const handoverAccess=(c)=>{const r=onboard(c);if(!((c.role==='manager'&&c.i.id===r.manager_id)||(c.role==='owner'&&c.i.id===r.owner_id)))deny('仅本次指定接手管家及确认业主可阅览。');return r}
 const handoverActions=(c,r,o,current,eligible)=>{
  if(current?.id!==r.id||o.activated_at)return []
  const valid=r.custody.every(x=>eligible.has(x.custodianId))
  if(c.role==='manager'&&r.authorId===c.i.id&&r.state==='draft'&&valid)return ['submit']
  if(c.role==='owner'&&r.authorId!==c.i.id&&r.state==='submitted')return valid?['confirm','return']:['return']
  return []
 }
 if(method==='GET'){
  if(path==='/api/onboarding/demo-owners'){
   const i=identity(db,req)
   if(!demo)fail(503,'BINDING_NOT_CONFIGURED','真实微信邀请与核验未配置；不能使用演示身份绑定。')
   if(req.headers['x-role']!=='manager'||!db.prepare("SELECT 1 FROM memberships WHERE identity_id=? AND role='manager' AND active=1 AND (expires_at IS NULL OR expires_at>?)").get(i.id,now()))deny('仅当前演示管家可查看合成业主候选。')
   const owners=db.prepare("SELECT DISTINCT i.id,i.name FROM identities i JOIN memberships m ON m.identity_id=i.id WHERE i.id LIKE 'demo-%' AND i.id<>? AND m.role='owner' AND m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?) ORDER BY i.id").all(i.id,now())
   send(res,200,{owners});return true
  }
  const c=context(db,req),yard=c.yard.id
  if(photo){handoverAccess(c);sendEvidence(db,c,photo[1],photo[2],res,notFound);return true}
  if(path==='/api/onboarding/eligible-owners'){
   if(!demo)fail(503,'BINDING_NOT_CONFIGURED','真实微信邀请与核验未配置；不能使用演示身份绑定。')
   manager(c)
   const owners=db.prepare("SELECT i.id,i.name FROM identities i JOIN memberships m ON m.identity_id=i.id WHERE m.yard_id=? AND i.id LIKE 'demo-%' AND i.id<>? AND m.role='owner' AND m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?) ORDER BY i.id").all(yard,c.i.id,now())
   send(res,200,{yardId:yard,owners});return true
  }
  let r
  if(path==='/api/onboarding')r={onboarding:overview(db,yard)}
  if(path==='/api/zones')r={zones:db.prepare('SELECT id,yard_id AS yardId,name,sort_order AS sortOrder FROM zones WHERE yard_id=? ORDER BY sort_order,id').all(yard),points:db.prepare('SELECT p.id,p.yard_id AS yardId,p.name,p.type,p.status,d.zone_id AS zoneId,d.short_no AS shortNo FROM points p LEFT JOIN point_details d ON d.yard_id=p.yard_id AND d.id=p.id WHERE p.yard_id=? ORDER BY p.id').all(yard)}
  if(path==='/api/handover'){
   const o=handoverAccess(c),current=latest(db,'handover_versions',yard)
   const people=managers(db,yard),eligible=new Set(people.map(m=>m.id))
   const rows=db.prepare("SELECT * FROM handover_versions WHERE yard_id=? AND (?=1 OR state NOT IN('draft','superseded')) ORDER BY revision DESC").all(yard,c.role==='manager'?1:0)
   r={capabilities:{custodyVersion:1,evidenceVersion:1},managers:people,
    allowedActions:c.role==='manager'&&!o.activated_at&&current?.state!=='submitted'?['create']:[],
    versions:rows.map(row=>{
     const v=handoverRow(db,row)
     return {...v,allowedActions:handoverActions(c,v,o,current,eligible)}
    })}
  }
  if(path==='/api/mandates'){
   const versions=db.prepare('SELECT * FROM mandate_versions WHERE yard_id=? ORDER BY revision DESC').all(yard).map(row=>mandateRow(db,row))
   const frequencyReviews=versions.map(v=>{
    const e=evidence(db,v),opted=v.state==='confirmed'?e.signed:e.key
    return {yardId:yard,versionId:v.id,...(opted?{weekdayDigest:e.key}:{}),items:v.items.map(x=>reviewRule(x,opted)),managerArchiveAcknowledged:archiveAck(yard,v.id,v.authorId)}
   })
   r={versions,frequencyReviews}
  }
  if(path==='/api/public-intros')r={versions:db.prepare('SELECT * FROM public_intro_versions WHERE yard_id=? ORDER BY scope_key,revision DESC').all(yard).map(introRow),publicEnabled:!!db.prepare('SELECT public_enabled FROM yards WHERE id=?').get(yard).public_enabled}
  send(res,200,{...r,yardId:yard});return true
 }
 // Read session/context both before asynchronous parsing and inside the transaction.
 const globalCreate=path==='/api/onboarding'
 if(globalCreate)identity(db,req);else context(db,req)
 const body=await json(req,path==='/api/handover'?12*1024*1024:undefined)
 const result=tx(db,()=>{
  let c
  if(globalCreate){
   if(!demo)fail(503,'BINDING_NOT_CONFIGURED','真实微信邀请与核验未配置；不能使用演示身份绑定。')
   const i=identity(db,req)
   if(!db.prepare("SELECT 1 FROM memberships WHERE identity_id=? AND role='manager' AND active=1 AND (expires_at IS NULL OR expires_at>?)").get(i.id,now())||req.headers['x-role']!=='manager')deny('仅当前演示管家可开始接手。')
   c={i,role:'manager',yard:{id:''}}
  }else c=context(db,req)
  const yard=c.yard.id
  if(path==='/api/handover'||action?.[1]==='handover')handoverAccess(c)
  const clientId=str(body?.clientRequestId,'提交编号',100)
  const d=digest(canonical(body))
  const old=db.prepare('SELECT * FROM v02_receipts WHERE yard_key=? AND actor_id=? AND role=? AND operation=? AND client_id=?').get(yard,c.i.id,c.role,path,clientId)
  if(old){
   if(old.body_digest!==d)fail(409,'IDEMPOTENCY_CONFLICT','提交编号已对应其他内容。')
   const replay=JSON.parse(old.response_json)
   if((path==='/api/handover'||action?.[1]==='handover')&&replay.version?.evidence?.length){
    const row=db.prepare('SELECT * FROM handover_versions WHERE yard_id=? AND id=?').get(yard,replay.version.id)
    if(!row)notFound()
    checkEvidence(db,c,row,replay.version.evidence.map(a=>a.id))
   }
   if(globalCreate&&!activeMember(db,replay.yard.id,c.i.id,'manager'))deny('新院落管理权限已经撤销。')
   return {...replay,replayed:true}
  }
  let response
  if(globalCreate||path==='/api/onboarding/start'){
   if(!demo)fail(503,'BINDING_NOT_CONFIGURED','真实微信邀请与核验未配置；不能使用演示身份绑定。')
   manager(c)
   shape(body,globalCreate?['name','ownerId','clientRequestId']:['ownerId','clientRequestId'])
   const ownerId=str(body.ownerId,'演示确认业主',100)
   if(ownerId===c.i.id||!ownerId.startsWith('demo-')||!db.prepare("SELECT 1 FROM identities WHERE id=? AND EXISTS(SELECT 1 FROM memberships WHERE identity_id=identities.id AND role='owner' AND active=1 AND (expires_at IS NULL OR expires_at>?))").get(ownerId,now()))invalid('必须选择另一名合成业主。')
   let target
   if(globalCreate){
    target={id:randomUUID(),name:str(body.name,'院落简称',80)}
    db.prepare('INSERT INTO yards(id,name) VALUES(?,?)').run(target.id,target.name)
    db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(c.i.id,target.id,'manager')
    db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(ownerId,target.id,'owner')
   }else{
    target=c.yard
    if(db.prepare('SELECT 1 FROM onboarding_yards WHERE yard_id=?').get(yard))conflict('已有接手草稿。')
    if(!activeMember(db,yard,ownerId,'owner'))deny('所选确认业主没有本院权限。')
   }
   db.prepare('INSERT INTO onboarding_yards(yard_id,manager_id,owner_id,created_at) VALUES(?,?,?,?)').run(target.id,c.i.id,ownerId,now())
   event({...c,yard:target},'onboarding:create',target.id)
   response={yard:target,onboarding:overview(db,target.id)}
  }else if(path==='/api/onboarding/activate'){
   shape(body,['clientRequestId']);const o=managerDesignated(c)
   if(!overview(db,yard).canActivate)conflict('交接现状与有效委托必须分别确认，且覆盖当前全部点位。')
   db.prepare('UPDATE onboarding_yards SET activated_at=? WHERE yard_id=?').run(now(),yard)
   // Generate random internal references only after activation, not actual WeChat labels.
   if(!db.prepare('SELECT 1 FROM scan_codes WHERE yard_id=? AND point_id IS NULL AND active=1').get(yard))db.prepare('INSERT INTO scan_codes(code,yard_id,point_id,active) VALUES(?,?,NULL,1)').run(code(),yard)
   for(const p of db.prepare('SELECT id FROM points WHERE yard_id=?').all(yard)){
    if(!db.prepare('SELECT 1 FROM scan_codes WHERE yard_id=? AND point_id=? AND active=1').get(yard,p.id))db.prepare('INSERT INTO scan_codes(code,yard_id,point_id,active) VALUES(?,?,?,1)').run(code(),yard,p.id)
   }
   event(c,'onboarding:activate',yard);response={onboarding:overview(db,yard),wechatCodeConfigured:false}
  }else if(path==='/api/zones'){
   shape(body,['name','clientRequestId']);managerDesignated(c)
   const name=str(body.name,'分区名',80)
   if(db.prepare('SELECT 1 FROM zones WHERE yard_id=? AND name=?').get(yard,name))conflict('本院分区名称已存在。')
   const zone={id:randomUUID(),yardId:yard,name,sortOrder:db.prepare('SELECT coalesce(max(sort_order),0)+1 AS n FROM zones WHERE yard_id=?').get(yard).n}
   db.prepare('INSERT INTO zones VALUES(?,?,?,?,?)').run(zone.id,yard,name,zone.sortOrder,now())
   event(c,'zone:create',zone.id);response={zone}
  }else if(path==='/api/points'){
   shape(body,['zoneId','name','type','shortNo','clientRequestId']);managerDesignated(c)
   const zoneId=str(body.zoneId,'所属分区',100),name=str(body.name,'点位名',80),type=str(body.type,'类型',80),shortNo=str(body.shortNo,'中性短号',32)
   if(!/^[A-Za-z0-9_-]+$/.test(shortNo))invalid('短号只接受中性英数字、下划线、横线。')
   if(!db.prepare('SELECT 1 FROM zones WHERE yard_id=? AND id=?').get(yard,zoneId))notFound()
   if(db.prepare('SELECT 1 FROM point_details WHERE yard_id=? AND short_no=?').get(yard,shortNo))conflict('本院短号重复。')
   const id=randomUUID()
   db.prepare('INSERT INTO points(id,yard_id,name,type) VALUES(?,?,?,?)').run(id,yard,name,type)
   db.prepare('INSERT INTO point_details VALUES(?,?,?,?,?)').run(yard,id,zoneId,shortNo,now())
   event(c,'point:create',id);response={point:{id,yardId:yard,name,type,zoneId,shortNo,status:'not-recorded',code:null}}
  }else if(path==='/api/handover'||path==='/api/mandates'){
   const h=path.endsWith('handover'),table=h?'handover_versions':'mandate_versions'
   shape(body,h?['items','clientRequestId','custodyDeclaration','custodyReason','custody','photos']:['items','effectiveFrom','effectiveTo','clientRequestId','weekdayPolicy']);managerDesignated(c)
   if(!Array.isArray(body.items)||!body.items.length||body.items.length>150)invalid('必须填写 1 至 150 项。')
   const previous=latest(db,table,yard)
   if(previous?.state==='submitted')conflict('当前版本待业主决定，请先完成该决定。')
   if(previous?.state==='draft')db.prepare(`UPDATE ${table} SET state='superseded' WHERE id=?`).run(previous.id)
   const id=randomUUID(),revision=(previous?.revision??0)+1
   if(h)db.prepare("INSERT INTO handover_versions(id,yard_id,revision,state,author_id,created_at) VALUES(?,?,?,'draft',?,?)").run(id,yard,revision,c.i.id,now())
   else{
    const from=date(body.effectiveFrom,'开始'),to=date(body.effectiveTo,'结束');if(from>to)invalid('委托期限顺序错误。')
    db.prepare("INSERT INTO mandate_versions(id,yard_id,revision,state,author_id,effective_from,effective_to,created_at) VALUES(?,?,?,'draft',?,?,?,?)").run(id,yard,revision,c.i.id,from,to,now())
   }
   const seen=new Set()
   for(const item of body.items){
    shape(item,h?['pointId','kind','note']:['pointId','serviceCode','scopeDescription','pricingKind','frequency','feeLimitMinor','acceptanceMode'])
    const p=str(item.pointId,'点位',100);point(yard,p)
    if(h){
     const kind=choice(item.kind,['normal','existing-damage','not-inspected'],'现状')
     const note=str(item.note,'事实或未检原因',1000,kind==='normal');safeNote(note,invalid,false,1000)
     if(seen.has(p))invalid('同一点位不得重复登记现状。');seen.add(p)
     db.prepare('INSERT INTO handover_items VALUES(?,?,?,?,?)').run(yard,id,p,kind,note)
    }else{
     const service=str(item.serviceCode,'事项',80),key=JSON.stringify([p,service])
     if(seen.has(key))invalid('同一点位相同服务不能重复。');seen.add(key)
     const price=choice(item.pricingKind,['included','quoted','excluded'],'服务归类')
     const amount=item.feeLimitMinor
     if(!Number.isSafeInteger(amount)||amount<0||amount>1000000000||(price==='excluded'&&amount!==0))invalid('费用上限必须为合法非负整数分，不管理项目上限为 0。')
     db.prepare('INSERT INTO mandate_items VALUES(?,?,?,?,?,?,?,?,?)').run(yard,id,p,service,str(item.scopeDescription,'范围',1000),price,str(item.frequency,'频次',100,price==='excluded'),amount,choice(item.acceptanceMode,['owner','manager'],'验收方式'))
    }
   }
   if(h)writeCustody(db,yard,id,body,invalid)
   if(h&&body.photos!==undefined)saveEvidence(db,c,id,body.photos,validators,invalid,shape)
   if(!h&&body.weekdayPolicy!==undefined){
    const v=mandateRow(db,latest(db,table,yard))
    if(body.weekdayPolicy!=='shanghai-weekday-v1'||!v.items.some(weekday))invalid('请明确至少一个套餐项目的单一星期。')
    event(c,operation('draft'),id,weekdayDigest(v,onboard(c).owner_id))
   }
   event(c,h?'handover:draft':'mandate:draft',id)
   const row=db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);response={version:h?handoverRow(db,row):mandateRow(db,row)}
  }else if(action&&action[1]!=='public-intros'){
   const [,kind,id,op]=action,h=kind==='handover',table=h?'handover_versions':'mandate_versions'
   if(!['submit','confirm','return'].includes(op))notFound()
   shape(body,h?['clientRequestId','reason','expectedContentRevision','expectedEvidenceIds']:op==='return'?['clientRequestId','reason']:['clientRequestId','reason','archiveUnrecognized','weekdayDigest'])
   const r=db.prepare(`SELECT * FROM ${table} WHERE yard_id=? AND id=?`).get(yard,id);if(!r)notFound()
   if(h){if(body.expectedEvidenceIds===null)invalid('照片核对列表不正确。');checkEvidence(db,c,r,body.expectedEvidenceIds)}
   if(h&&op!=='return')verifyCustodyAction(db,r,body,conflict)
   if(h&&op==='return'&&(r.custody_declaration!==null||body.expectedContentRevision!==undefined)&&body.expectedContentRevision!==r.content_revision)conflict('内容版本已变化，请重新核对。')
   if(latest(db,table,yard).id!==id)conflict('此版本已经不是当前版本。')
   const checkFrequency=()=>{
    if(h)return
    const v=mandateRow(db,r),e=evidence(db,v)
    if(body.weekdayDigest!==e.key||e.key&&op==='confirm'&&!e.submitted)conflict('请核对同一版本的指定星期并明确勾选，旧版不可补签。')
    if(e.key)event(c,operation(op),id,e.key)
    const unresolved=v.items.map(x=>reviewRule(x,e.key)).find(i=>i.archiveOnly)
    if(unresolved&&op==='confirm'&&!archiveAck(yard,id,r.author_id))
     conflict('该历史待确认版本缺少管家明确的仅存档确认，请先退回并由管家重新提交。')
    if(unresolved&&body.archiveUnrecognized!==true)
     conflict(unresolved.serviceCode+'：'+unresolved.reason+' 请修改、退回或明确仅存档，不可排期或按合同次数派工。')
    return !!unresolved
   }
   if(op==='submit'){
    managerDesignated(c)
    if(r.author_id!==c.i.id||r.state!=='draft')conflict('仅当前责任人草稿可提交。')
    const archiveOnly=checkFrequency()
    const count=db.prepare('SELECT count(*) AS n FROM points WHERE yard_id=?').get(yard).n
    const tableItems=h?'handover_items':'mandate_items',fk=h?'handover_id':'mandate_id'
    const covered=db.prepare(`SELECT count(DISTINCT point_id) AS n FROM ${tableItems} WHERE yard_id=? AND ${fk}=?`).get(yard,id).n
    if(!count||covered!==count)conflict('必须覆盖全部已登记点位；未检查或不管理应明确记录。')
    db.prepare(`UPDATE ${table} SET state='submitted',submitted_at=? WHERE id=?`).run(now(),id)
    if(archiveOnly)event(c,'mandate:archive-only:submit',id)
   }else{
    const o=onboard(c);confirmOwner(c,o)
    if(r.author_id===c.i.id)deny('不得切换身份自行确认。')
    if(r.state!=='submitted')conflict('仅待确认版本可决定。')
    const reason=op==='return'?str(body.reason,'修正原因',1000):null
    if(h&&reason)safeNote(reason,invalid,false,1000)
    if(op==='confirm'){
     const archiveOnly=checkFrequency()
     const n=db.prepare('SELECT count(*) AS n FROM points WHERE yard_id=?').get(yard).n
     const covered=db.prepare(`SELECT count(DISTINCT point_id) AS n FROM ${h?'handover_items':'mandate_items'} WHERE yard_id=? AND ${h?'handover_id':'mandate_id'}=?`).get(yard,id).n
     if(!n||covered!==n)conflict('点位已变化，请退回补充后重新提交。')
     db.prepare(`UPDATE ${table} SET state='confirmed',confirmed_by=?,confirmed_at=? WHERE id=?`).run(c.i.id,now(),id)
     if(archiveOnly)event(c,'mandate:archive-only:confirm',id)
    }else db.prepare(`UPDATE ${table} SET state='returned',reason=? WHERE id=?`).run(reason,id)
   }
   event(c,kind+':'+op,id,op==='return'?body.reason:null)
   const next=db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id)
   response={version:h?handoverRow(db,next):mandateRow(db,next),onboarding:overview(db,yard)}
  }else if(path==='/api/public-intros'){
   shape(body,['pointId','title','summary','clientRequestId'])
   const p=body.pointId==null?null:str(body.pointId,'点位',100)
   if(p)point(yard,p)
   // Text-only draft. Never copy private fields automatically, never accept image references.
   const title=str(body.title,'公开标题',80),summary=str(body.summary,'公开简介',500)
   if(/https?:\/\/|\b\d{11}\b|\b\d{17}[\dXx]\b/u.test(title+' '+summary))invalid('请删除链接或明显个人联系方式等内容。')
   const revision=db.prepare('SELECT coalesce(max(revision),0)+1 AS n FROM public_intro_versions WHERE yard_id=? AND scope_key=?').get(yard,p??'').n,id=randomUUID()
   db.prepare("INSERT INTO public_intro_versions(id,yard_id,point_id,scope_key,revision,title,summary,state,author_id,created_at) VALUES(?,?,?,?,?,?,?,'draft',?,?)").run(id,yard,p,p??'',revision,title,summary,c.i.id,now())
   event(c,'public:draft',id);response={version:introRow(db.prepare('SELECT * FROM public_intro_versions WHERE id=?').get(id))}
  }else if(action&&action[1]==='public-intros'){
   const [,kind,id,op]=action
   if(!['preview','publish','withdraw'].includes(op))notFound()
   shape(body,['clientRequestId','privacyConfirmed'])
   const r=db.prepare('SELECT * FROM public_intro_versions WHERE yard_id=? AND id=?').get(yard,id);if(!r)notFound()
   if(op==='preview'){
    if(r.state!=='draft'&&r.state!=='previewed')conflict('此版本不能预览后发布。')
    if(r.revision!==db.prepare('SELECT max(revision) AS n FROM public_intro_versions WHERE yard_id=? AND scope_key=?').get(yard,r.scope_key).n)conflict('已有更新草稿，请预览新版本。')
    db.prepare("UPDATE public_intro_versions SET state='previewed',previewed_by=?,previewed_at=? WHERE id=?").run(c.i.id,now(),id)
   }else if(op==='publish'){
    owner(c)
    if(body.privacyConfirmed!==true)invalid('必须明确确认任何扫码者可见，且内容不含隐私。')
    if(!db.prepare('SELECT public_enabled FROM yards WHERE id=?').get(yard).public_enabled)conflict('全院公开已关闭。')
    if(r.state!=='previewed'||r.previewed_by!==c.i.id||r.revision!==db.prepare('SELECT max(revision) AS n FROM public_intro_versions WHERE yard_id=? AND scope_key=?').get(yard,r.scope_key).n)conflict('业主本人须先预览最新版。')
    if(r.point_id){
     const p=db.prepare('SELECT name,type FROM points WHERE yard_id=? AND id=?').get(yard,r.point_id)
     if(!p||/门禁|钥匙|安防|监控|门锁|password|security|access.control|\bkey\b|\block\b|camera/iu.test(p.name+' '+p.type))deny('受限点位一期禁止开启访客介绍。')
    }
    if(!db.prepare('SELECT 1 FROM scan_codes WHERE yard_id=? AND point_id IS ? AND active=1').get(yard,r.point_id))conflict('当前目标没有启用的随机入口码，请完成接手核对。')
    db.prepare("UPDATE public_intro_versions SET state='withdrawn',withdrawn_at=? WHERE yard_id=? AND scope_key=? AND state='published'").run(now(),yard,r.scope_key)
    db.prepare("UPDATE public_intro_versions SET state='published',published_by=?,published_at=? WHERE id=?").run(c.i.id,now(),id)
   }else{
    owner(c);if(r.state!=='published')conflict('该版本没有已发布内容。')
    db.prepare("UPDATE public_intro_versions SET state='withdrawn',withdrawn_at=? WHERE id=?").run(now(),id)
   }
   event(c,'public:'+op,id);response={version:introRow(db.prepare('SELECT * FROM public_intro_versions WHERE id=?').get(id))}
  }else if(path==='/api/public-settings'){
   shape(body,['enabled','clientRequestId']);owner(c)
   if(typeof body.enabled!=='boolean')invalid('公开开关必须明确选择。')
   db.prepare('UPDATE yards SET public_enabled=? WHERE id=?').run(body.enabled?1:0,yard)
   if(!body.enabled){
    db.prepare("UPDATE public_intro_versions SET state='withdrawn',withdrawn_at=? WHERE yard_id=? AND state='published'").run(now(),yard)
    // Old legacy projection must not revive through accidental future routing.
    db.prepare('UPDATE public_intros SET published=0 WHERE code IN(SELECT code FROM scan_codes WHERE yard_id=?)').run(yard)
   }
   event(c,body.enabled?'public:enable':'public:disable',yard);response={publicEnabled:body.enabled}
  }else notFound()
  response={...response,yardId:globalCreate?response.yard.id:yard}
  db.prepare('INSERT INTO v02_receipts VALUES(?,?,?,?,?,?,?,?)').run(yard,c.i.id,c.role,path,clientId,d,JSON.stringify(response),now())
  return {...response,replayed:false}
 })
 return emit(result)
}
