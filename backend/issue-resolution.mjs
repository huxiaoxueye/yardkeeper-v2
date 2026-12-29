import {createHash,randomUUID} from 'node:crypto'
const sql=`
CREATE TABLE issue_resolutions(
 yard_id TEXT NOT NULL,id TEXT NOT NULL,issue_id TEXT NOT NULL,order_id TEXT NOT NULL,point_id TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES identities(id),issue_version INTEGER NOT NULL,order_version INTEGER NOT NULL,
 reason TEXT NOT NULL,confirmed_at TEXT NOT NULL,source_digest TEXT NOT NULL,
 PRIMARY KEY(yard_id,id),UNIQUE(yard_id,issue_id),UNIQUE(yard_id,order_id),
 FOREIGN KEY(yard_id,issue_id) REFERENCES issues(yard_id,id),FOREIGN KEY(yard_id,order_id) REFERENCES wo_orders(yard_id,id),FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE issue_resolution_receipts(yard_id TEXT NOT NULL,actor_id TEXT NOT NULL,client_id TEXT NOT NULL,digest TEXT NOT NULL,resolution_id TEXT NOT NULL,response_json TEXT NOT NULL,PRIMARY KEY(yard_id,actor_id,client_id),FOREIGN KEY(yard_id,resolution_id) REFERENCES issue_resolutions(yard_id,id));
CREATE TABLE v052_issue_migrations(name TEXT PRIMARY KEY,checksum TEXT NOT NULL);
CREATE TRIGGER issue_resolution_immutable_update BEFORE UPDATE ON issue_resolutions BEGIN SELECT RAISE(ABORT,'resolution immutable'); END;
CREATE TRIGGER issue_resolution_immutable_delete BEFORE DELETE ON issue_resolutions BEGIN SELECT RAISE(ABORT,'resolution immutable'); END;
CREATE TRIGGER resolved_issue_no_update BEFORE UPDATE ON issues WHEN EXISTS(SELECT 1 FROM issue_resolutions r WHERE r.yard_id=OLD.yard_id AND r.issue_id=OLD.id) BEGIN SELECT RAISE(ABORT,'resolved issue immutable'); END;
CREATE TRIGGER resolved_issue_no_source BEFORE INSERT ON issue_sources WHEN EXISTS(SELECT 1 FROM issue_resolutions r WHERE r.yard_id=NEW.yard_id AND r.issue_id=NEW.issue_id) BEGIN SELECT RAISE(ABORT,'resolved issue requires new issue'); END;
CREATE TRIGGER resolved_issue_no_progress BEFORE INSERT ON issue_progress WHEN EXISTS(SELECT 1 FROM issue_resolutions r WHERE r.yard_id=NEW.yard_id AND r.issue_id=NEW.issue_id) BEGIN SELECT RAISE(ABORT,'resolved issue requires new issue'); END;
CREATE TRIGGER resolved_source_no_correction BEFORE UPDATE OF status ON inspection_observations WHEN EXISTS(SELECT 1 FROM issue_sources s JOIN issue_resolutions r ON r.yard_id=s.yard_id AND r.issue_id=s.issue_id WHERE s.yard_id=OLD.yard_id AND s.observation_id=OLD.id) BEGIN SELECT RAISE(ABORT,'resolved observation requires independent correction policy'); END;
`
const sha=x=>createHash('sha256').update(x).digest('hex')
export const ISSUE_RESOLUTION_CHECKSUM=sha(sql+'\npolicy:explicit-manager-facts-1')
export function applyIssueResolutionMigration(db){if(!db.isTransaction)throw Error('migration transaction required');db.exec(sql);db.prepare('INSERT INTO v052_issue_migrations VALUES(?,?)').run('issue-resolution-1',ISSUE_RESOLUTION_CHECKSUM)}
export function verifyIssueResolutionMigration(db){const x=db.prepare('SELECT * FROM v052_issue_migrations').all();if(x.length!==1||x[0].name!=='issue-resolution-1'||x[0].checksum!==ISSUE_RESOLUTION_CHECKSUM)throw Error('unsupported resolution migration')}
export const resolutionRow=(db,yard,id)=>db.prepare('SELECT * FROM issue_resolutions WHERE yard_id=? AND issue_id=?').get(yard,id)
export const issueStatus=(db,row)=>resolutionRow(db,row.yard_id,row.id)?'resolved':row.status
export const sourceLocked=(db,yard,id)=>!!db.prepare('SELECT 1 FROM issue_sources s JOIN issue_resolutions r ON r.yard_id=s.yard_id AND r.issue_id=s.issue_id WHERE s.yard_id=? AND s.observation_id=?').get(yard,id)
const present=r=>({id:r.id,yardId:r.yard_id,issueId:r.issue_id,orderId:r.order_id,pointId:r.point_id,actorId:r.actor_id,issueVersion:r.issue_version,orderVersion:r.order_version,reason:r.reason,confirmedAt:r.confirmed_at,sourceDigest:r.source_digest,status:'resolved'})
const now=()=>new Date().toISOString()
const tx=(db,f)=>{db.exec('BEGIN IMMEDIATE');try{const r=f();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
function evaluate(db,yard,issueId,orderId,fail){
 const conflict=m=>fail(409,'RESOLUTION_CONFLICT',m)
 const i=db.prepare('SELECT * FROM issues WHERE yard_id=? AND id=?').get(yard,issueId),o=db.prepare('SELECT * FROM wo_orders WHERE yard_id=? AND id=? AND issue_id=?').get(yard,orderId,issueId)
 if(!i||!o||o.point_id!==i.point_id||o.origin_number!==issueId)conflict('没有同源真实工单。')
 if(o.state!=='closed'||o.quality_state!=='accepted'||!['settled','not-required'].includes(o.finance_state))conflict('工单未完成质量验收和账清并关闭。')
 const sources=db.prepare('SELECT * FROM issue_sources WHERE yard_id=? AND issue_id=? ORDER BY id').all(yard,issueId)
 const active=sources.filter(s=>s.observation_id&&db.prepare("SELECT 1 FROM inspection_observations WHERE yard_id=? AND id=? AND point_id=? AND status='active' AND result IN('attention','abnormal','urgent','site-treated')").get(yard,s.observation_id,i.point_id))
 if(!active.length)conflict('缺少仍有效的原始异常观察来源。')
 const co=db.prepare('SELECT * FROM wo_completions WHERE yard_id=? AND order_id=? ORDER BY revision DESC LIMIT 1').get(yard,orderId)
 const review=co&&db.prepare("SELECT * FROM wo_reviews WHERE yard_id=? AND order_id=? AND completion_revision=? AND decision='accepted'").get(yard,orderId,co.revision)
 if(!co||!review)conflict('没有实际完工及认可记录。')
 const a=db.prepare('SELECT * FROM wo_authorizations WHERE yard_id=? AND order_id=?').get(yard,orderId)
 const expenses=db.prepare('SELECT * FROM wo_expenses WHERE yard_id=? AND order_id=? ORDER BY expense_key').all(yard,orderId)
 const reconciled=db.prepare('SELECT * FROM wo_reconciliations WHERE yard_id=? AND order_id=? AND confirmed_at IS NOT NULL').all(yard,orderId)
 if(!a||a.reserved_minor!==0||expenses.some(e=>e.authorized!==1)||db.prepare('SELECT 1 FROM wo_disputes WHERE yard_id=? AND order_id=? AND settlement_id IS NULL').get(yard,orderId))conflict('存在未清额度或费用争议。')
 const total=expenses.reduce((t,e)=>t+e.amount_minor,0)
 if(!Number.isSafeInteger(total)||total!==a.consumed_minor||o.finance_state==='settled'&&(reconciled.length!==1||reconciled[0].total_minor!==total)||o.finance_state==='not-required'&&(total!==0||co.no_fee!==1||reconciled.length!==0))conflict('实际费用和核账事实不一致。')
 const required=[]
 for(const id of JSON.parse(co.evidence_json))required.push(['completion',id])
 for(const e of expenses)required.push(['expense',e.evidence_ref])
 for(const r of reconciled){required.push(['reconciliation',r.evidence_ref]);if(r.resolution_ref)required.push(['dispute-resolution',r.resolution_ref])}
 if(!required.length)conflict('缺少完工证据。')
 const ids=new Set()
 for(const [kind,id] of required){
  const stage=kind==='completion'?'after':'observation'
  if(!db.prepare("SELECT 1 FROM wo_evidence e JOIN attachment_links l ON l.yard_id=e.yard_id AND l.attachment_id=e.attachment_id AND l.point_id=e.point_id WHERE e.yard_id=? AND e.order_id=? AND e.attachment_id=? AND e.kind=? AND e.point_id=? AND l.object_type='work_order' AND l.object_id=? AND l.stage=?").get(yard,orderId,id,kind,i.point_id,orderId,stage))conflict('工单证据没有真实同源关联。')
  ids.add(id)
 }
 for(const s of sources)if(s.observation_id)for(const r of db.prepare("SELECT attachment_id FROM attachment_links WHERE yard_id=? AND point_id=? AND object_type='observation' AND object_id=?").all(yard,i.point_id,s.observation_id))ids.add(r.attachment_id)
 for(const r of db.prepare("SELECT attachment_id FROM attachment_links WHERE yard_id=? AND point_id=? AND object_type IN('issue','work_order') AND ((object_type='issue' AND object_id=?) OR (object_type='work_order' AND object_id=?))").all(yard,i.point_id,issueId,orderId))ids.add(r.attachment_id)
 const evidence=[]
 for(const id of [...ids].sort()){
  const r=db.prepare('SELECT a.id,a.original_sha256,a.bytes,a.state,b.data FROM attachments a LEFT JOIN attachment_originals b ON b.storage_key=a.storage_key WHERE a.yard_id=? AND a.id=? AND a.point_id=?').get(yard,id,i.point_id)
  if(!r||!['attached','reviewed'].includes(r.state)||!r.data||r.data.length!==r.bytes||sha(r.data)!==r.original_sha256)conflict('照片或证据原件损坏/退回，不得结案。')
  evidence.push([id,r.original_sha256])
 }
 return {i,o,digest:sha(JSON.stringify({sources,co,review,expenseKeys:expenses.map(e=>e.expense_key),settlement:reconciled,evidence}))}
}
export async function dispatchIssueResolution(db,_demo,req,res,{context,json,send,fail}){
 const m=new URL(req.url,'http://localhost').pathname.match(/^\/api\/issues\/([A-Za-z0-9_-]{1,100})\/(resolve|resolution)$/)
 if(!m||!(m[2]==='resolve'&&req.method==='POST'||m[2]==='resolution'&&req.method==='GET'))return false
 const id=m[1],authorize=(write)=>{const c=context(db,req);if(write&&(c.role!=='manager'||!db.prepare('SELECT 1 FROM onboarding_yards WHERE yard_id=? AND manager_id=?').get(c.yard.id,c.i.id)))fail(403,'FORBIDDEN','仅指定有效管家可核实结案。');return c}
 let c=authorize(req.method==='POST')
 if(req.method==='GET'){const r=resolutionRow(db,c.yard.id,id);const allowed=r&&(c.role==='owner'||db.prepare('SELECT 1 FROM wo_orders o LEFT JOIN onboarding_yards y ON y.yard_id=o.yard_id WHERE o.yard_id=? AND o.id=? AND (o.responsible_id=? OR y.manager_id=?)').get(c.yard.id,r.order_id,c.i.id,c.i.id));if(!allowed)fail(404,'NOT_FOUND','暂无可访问结案记录。');send(res,200,{yardId:c.yard.id,resolution:present(r)});return true}
 const body=await json(req)
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['orderId','expectedIssueVersion','expectedOrderVersion','reason','confirm','clientRequestId'].includes(k))||body.confirm!==true||typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>1000||typeof body.orderId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(body.orderId)||typeof body.clientRequestId!=='string'||!/^[A-Za-z0-9_.:-]{1,100}$/.test(body.clientRequestId)||!Number.isSafeInteger(body.expectedIssueVersion)||!Number.isSafeInteger(body.expectedOrderVersion))fail(400,'INVALID_RESOLUTION','须明确核对理由、工单及双方版本。')
 const out=tx(db,()=>{
  c=authorize(true);const yard=c.yard.id,reason=body.reason.trim(),digest=sha(JSON.stringify([id,body.orderId,body.expectedIssueVersion,body.expectedOrderVersion,reason,true]))
  const old=db.prepare('SELECT * FROM issue_resolution_receipts WHERE yard_id=? AND actor_id=? AND client_id=?').get(yard,c.i.id,body.clientRequestId)
  if(old){if(old.digest!==digest)fail(409,'IDEMPOTENCY_CONFLICT','提交编号对应不同内容。');return {...JSON.parse(old.response_json),replayed:true}}
  if(resolutionRow(db,yard,id))fail(409,'RESOLUTION_CONFLICT','该问题已核实结案，保留原记录。')
  const {i,o,digest:source}=evaluate(db,yard,id,body.orderId,fail)
  if(i.version!==body.expectedIssueVersion||o.version!==body.expectedOrderVersion)fail(409,'RESOLUTION_CONFLICT','问题或工单版本变化，请重新核对。')
  const rid=randomUUID()
  db.prepare('INSERT INTO issue_resolutions VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(yard,rid,id,o.id,i.point_id,c.i.id,i.version,o.version,reason,now(),source)
  const result={yardId:yard,resolution:present(resolutionRow(db,yard,id))}
  db.prepare('INSERT INTO issue_resolution_receipts VALUES(?,?,?,?,?,?)').run(yard,c.i.id,body.clientRequestId,digest,rid,JSON.stringify(result))
  return {...result,replayed:false}
 })
 send(res,out.replayed?200:201,out);return true
}
