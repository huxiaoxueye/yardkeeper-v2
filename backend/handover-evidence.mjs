import {createHash,randomUUID} from 'node:crypto'
import {AttachmentError,createAttachmentStore,decodeAttachmentBase64} from './attachments.mjs'

// A version and all its links are created together. Old versions remain without evidence.
const sql=`
CREATE TABLE handover_evidence(
 yard_id TEXT NOT NULL,handover_id TEXT NOT NULL,point_id TEXT NOT NULL,
 attachment_id TEXT NOT NULL,sha256 TEXT NOT NULL CHECK(length(sha256)=64),
 author_id TEXT NOT NULL REFERENCES identities(id),
 PRIMARY KEY(yard_id,handover_id,point_id), UNIQUE(yard_id,attachment_id),
 FOREIGN KEY(yard_id,handover_id,point_id) REFERENCES handover_items(yard_id,handover_id,point_id),
 FOREIGN KEY(yard_id,attachment_id,point_id) REFERENCES attachments(yard_id,id,point_id)
);
CREATE TRIGGER handover_evidence_insert BEFORE INSERT ON handover_evidence WHEN NOT EXISTS(
 SELECT 1 FROM handover_versions WHERE yard_id=NEW.yard_id AND id=NEW.handover_id AND state='draft' AND author_id=NEW.author_id
) BEGIN SELECT RAISE(ABORT,'invalid handover draft'); END;
CREATE TRIGGER handover_evidence_update BEFORE UPDATE ON handover_evidence BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER handover_evidence_delete BEFORE DELETE ON handover_evidence BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
`
export const EVIDENCE_CHECKSUM=createHash('sha256').update(sql).digest('hex')
export function applyEvidence(db){db.exec(sql)}
export function verifyEvidence(db){
 if(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('handover_evidence','handover_evidence_insert','handover_evidence_update','handover_evidence_delete')").get().n!==4)throw Error('Incomplete handover evidence schema')
}
const conflict=()=>{throw new AttachmentError(409,'STATE_CONFLICT','交接照片或版本不一致，须重新核对。')}
export function evidenceRows(db,r){
 const rows=db.prepare(`SELECT e.yard_id yardId,e.handover_id handoverId,e.point_id pointId,e.attachment_id id,
  e.author_id uploadedBy,e.sha256,a.bytes,a.mime_type mimeType,a.received_at receivedAt
  FROM handover_evidence e LEFT JOIN attachments a ON a.yard_id=e.yard_id AND a.id=e.attachment_id
  WHERE e.yard_id=? AND e.handover_id=? ORDER BY e.point_id`).all(r.yard_id,r.id)
 return rows
}
function binding(db,r,a){
 if(a.uploadedBy!==r.author_id||a.draftId!==r.id||a.uploaderRole!=='manager'||a.state!=='attached')return false
 const links=db.prepare('SELECT * FROM attachment_links WHERE yard_id=? AND attachment_id=?').all(r.yard_id,a.id)
 const link=links[0]
 return links.length===1&&link.object_type==='handover_item'&&link.object_id===r.id&&link.point_id===a.pointId&&link.stage==='before'&&link.actor_id===r.author_id&&link.role==='manager'&&
 !!db.prepare('SELECT 1 FROM handover_evidence WHERE yard_id=? AND handover_id=? AND attachment_id=? AND point_id=? AND sha256=? AND author_id=?').get(r.yard_id,r.id,a.id,a.pointId,a.sha256,r.author_id)
}
// Only called from the current designated participant's checked context.
function store(db,c,r,pointId,validators){
 const target={yardId:c.yard.id,actorId:c.i.id,role:c.role,pointId,id:r.id}
 const writing=pointId!==undefined&&r.state==='draft'&&r.author_id===c.i.id&&c.role==='manager'
 return createAttachmentStore({db,validators,
  authorize(action,ctx,a){
   if(ctx.yardId!==r.yard_id||ctx.actorId!==c.i.id||ctx.role!==c.role)return false
   if(action==='scope')return true
   if(action==='read')return binding(db,r,a)
   if(!writing||a.pointId!==pointId)return false
   if(action==='link-target')return a.type==='handover_item'&&a.id===r.id&&a.stage==='before'
   if(action==='upload'||action==='attach')return a.draftId===r.id
   return false
  },
  resolveDraft:(_,id)=>writing&&id===r.id?target:null,
  resolveObject:(_,type,id)=>writing&&id===r.id&&type==='handover_item'?{...target,type}:null
 })
}
const scope=c=>({yardId:c.yard.id,actorId:c.i.id,role:c.role})
export function saveEvidence(db,c,id,photos,validators,invalid,shape){
 if(!Array.isArray(photos)||!photos.length||photos.length>8)invalid('请选择一至八张交接照片，或不传照片。')
 const r=db.prepare('SELECT * FROM handover_versions WHERE yard_id=? AND id=?').get(c.yard.id,id)
 const seen=new Set(),hashes=new Set()
 let total=0
 for(const photo of photos){
  shape(photo,['pointId','sha256','mimeType','base64','captureSource'])
  const {pointId,sha256,mimeType,captureSource}=photo
  if(typeof pointId!=='string'||seen.has(pointId)||hashes.has(sha256)||!['camera','unknown'].includes(captureSource)||
    !db.prepare('SELECT 1 FROM handover_items WHERE yard_id=? AND handover_id=? AND point_id=?').get(c.yard.id,id,pointId))invalid('照片须对应本版不同点位且不得重复。')
  seen.add(pointId);hashes.add(sha256)
  const bytes=decodeAttachmentBase64(photo.base64)
  total+=bytes.length
  if(total>8*1024*1024)invalid('本版交接照片合计超过8 MiB。')
  const s=store(db,c,r,pointId,validators),ctx=scope(c)
  const a=s.uploadWithin(ctx,{draftId:id,pointId,clientRequestId:randomUUID(),bytes,sha256,mimeType,captureSource}).receipt
  s.attachWithin(ctx,a.id,{objectType:'handover_item',objectId:id,stage:'before',clientRequestId:randomUUID()})
  db.prepare('INSERT INTO handover_evidence VALUES(?,?,?,?,?,?)').run(c.yard.id,id,pointId,a.id,sha256,c.i.id)
  s.readOriginal(ctx,a.id)
 }
}
export function checkEvidence(db,c,r,expected){
 const rows=evidenceRows(db,r)
 if(expected!==null&&(rows.length||expected!==undefined)&&JSON.stringify(expected)!==JSON.stringify(rows.map(a=>a.id)))conflict()
 const s=store(db,c,r)
 for(const a of rows)s.readOriginal(scope(c),a.id)
}
export function sendEvidence(db,c,id,aid,res,notFound){
 const r=db.prepare('SELECT * FROM handover_versions WHERE yard_id=? AND id=?').get(c.yard.id,id)
 if(!r||c.role==='owner'&&!['submitted','returned','confirmed'].includes(r.state))notFound()
 const {metadata,bytes}=store(db,c,r).readOriginal(scope(c),aid)
 res.writeHead(200,{'Content-Type':metadata.mimeType,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Length':bytes.length})
 res.end(bytes)
}
