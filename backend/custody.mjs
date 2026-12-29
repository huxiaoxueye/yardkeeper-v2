import {createHash} from 'node:crypto'
const sql=`
ALTER TABLE handover_versions ADD COLUMN custody_declaration TEXT CHECK(custody_declaration IN('listed','none','unverified'));
ALTER TABLE handover_versions ADD COLUMN custody_reason TEXT;
ALTER TABLE handover_versions ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0 CHECK(content_revision>=0);
CREATE TABLE handover_custody(
 yard_id TEXT NOT NULL,handover_id TEXT NOT NULL,point_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('key','access-card','remote','water-meter','electric-meter')),reference TEXT NOT NULL,unit TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('verified','unverified')),amount_text TEXT,reason TEXT NOT NULL,custodian_id TEXT NOT NULL REFERENCES identities(id),custodian_name TEXT NOT NULL,
 PRIMARY KEY(yard_id,handover_id,point_id,kind,reference),
 FOREIGN KEY(yard_id,handover_id,point_id) REFERENCES handover_items(yard_id,handover_id,point_id),
 CHECK((status='verified' AND amount_text IS NOT NULL) OR(status='unverified' AND amount_text IS NULL AND length(reason)>0))
);
CREATE TRIGGER custody_no_update BEFORE UPDATE ON handover_custody BEGIN SELECT RAISE(ABORT,'immutable custody facts'); END;
CREATE TRIGGER custody_no_delete BEFORE DELETE ON handover_custody BEGIN SELECT RAISE(ABORT,'immutable custody facts'); END;
CREATE TRIGGER custody_only_draft BEFORE INSERT ON handover_custody WHEN NOT EXISTS(SELECT 1 FROM handover_versions WHERE yard_id=NEW.yard_id AND id=NEW.handover_id AND state='draft' AND custody_declaration='listed') BEGIN SELECT RAISE(ABORT,'custody not draft'); END;
CREATE TRIGGER custody_declaration_immutable BEFORE UPDATE OF custody_declaration,custody_reason,content_revision ON handover_versions WHEN OLD.custody_declaration IS NOT NULL BEGIN SELECT RAISE(ABORT,'immutable custody declaration'); END;
CREATE TABLE custody_migrations(version INTEGER PRIMARY KEY,checksum TEXT NOT NULL);
`
export const CUSTODY_CHECKSUM=createHash('sha256').update(sql).digest('hex')
export function applyCustodyMigration(db){db.exec(sql);db.prepare('INSERT INTO custody_migrations VALUES(9,?)').run(CUSTODY_CHECKSUM)}
export function verifyCustodyMigration(db){const r=db.prepare('SELECT * FROM custody_migrations').all();if(r.length!==1||r[0].version!==9||r[0].checksum!==CUSTODY_CHECKSUM)throw Error('custody migration mismatch')}
const now=()=>new Date().toISOString()
export function managers(db,yardId){return db.prepare("SELECT i.id,i.name,m.yard_id AS yardId FROM memberships m JOIN identities i ON i.id=m.identity_id WHERE m.yard_id=? AND m.role='manager' AND m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?) ORDER BY i.id").all(yardId,now())}
const units={key:'把','access-card':'张',remote:'个','water-meter':'m³','electric-meter':'kWh'}
const meter=k=>k==='water-meter'||k==='electric-meter'
export function safeNote(v,invalid,required=false,max=200){
 if(typeof v!=='string'||v!==v.trim()||[...v].length>max||(required&&!v.length)||/[\x00-\x1f\x7f]/u.test(v)||/(密码|口令|验证码|护照|PIN|pass(word|code)?|身份证|证件号|手机号|电话号码|详细地址|门牌|钥匙齿纹|https?:\/\/|\d{6,}|[\d一二三四五六七八九十]+[号栋幢室单元]|(?:\d[ -]?){7,})/iu.test(v))invalid('原因须为简短中性说明，不得含密码、证件、联系方式或地址。')
 return v
}
export function writeCustody(db,yard,id,body,invalid){
 const declaration=body.custodyDeclaration,rows=body.custody
 if(!['listed','none','unverified'].includes(declaration)||!Array.isArray(rows)||rows.length>100||(declaration==='listed')!==(rows.length>0))invalid('必须明确填写保管物声明及匹配清单。')
 const reason=safeNote(body.custodyReason,invalid,declaration==='unverified')
 const eligible=new Map(managers(db,yard).map(m=>[m.id,m.name]))
 db.prepare('UPDATE handover_versions SET custody_declaration=?,custody_reason=?,content_revision=1 WHERE yard_id=? AND id=?').run(declaration,reason,yard,id)
 const seen=new Set()
 for(const item of rows){
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['pointId','kind','reference','unit','status','amount','reason','custodianId'].includes(k)))invalid('保管物字段无效。')
  const {pointId,kind,reference,unit,status,amount,custodianId}=item
  if(typeof pointId!=='string'||typeof kind!=='string'||!Object.hasOwn(units,kind)||units[kind]!==unit||typeof reference!=='string'||!/^[A-Z][A-Z-]{0,7}-[0-9]{1,4}$/.test(reference)||!eligible.has(custodianId)||!['verified','unverified'].includes(status))invalid('保管物的点位、类型、中性编号、单位、责任人或核对状态无效。')
  if(!db.prepare('SELECT 1 FROM handover_items WHERE yard_id=? AND handover_id=? AND point_id=?').get(yard,id,pointId))invalid('保管物须属于本版本登记点位。')
  if(status==='unverified'?amount!==null:typeof amount!=='string'||!(meter(kind)?/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,3})?$/:/^(?:0|[1-9][0-9]{0,5})$/).test(amount))invalid('数量或读数需精确填写；未核须留空。')
  const note=safeNote(item.reason??'',invalid,status==='unverified')
  const key=JSON.stringify([pointId,kind,reference]);if(seen.has(key))invalid('保管物编号重复。');seen.add(key)
  db.prepare('INSERT INTO handover_custody VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(yard,id,pointId,kind,reference,unit,status,amount,note,custodianId,eligible.get(custodianId))
 }
}
export function custodyRead(db,r){return {contentRevision:r.content_revision,custodyDeclaration:r.custody_declaration,custodyReason:r.custody_reason??'',custody:db.prepare('SELECT point_id AS pointId,kind,reference,unit,status,amount_text AS amount,reason,custodian_id AS custodianId,custodian_name AS custodianName FROM handover_custody WHERE yard_id=? AND handover_id=? ORDER BY point_id,kind,reference').all(r.yard_id,r.id),evidence:[]}}
export function verifyCustodyAction(db,r,body,conflict){
 if(r.custody_declaration===null){if(body.expectedContentRevision!==undefined&&body.expectedContentRevision!==0)conflict('旧版交接的内容版本不符。');return}
 if(body.expectedContentRevision!==r.content_revision)conflict('内容版本已变化，请重新核对。')
 const rows=custodyRead(db,r).custody,eligible=new Set(managers(db,r.yard_id).map(x=>x.id))
 if(rows.some(x=>!eligible.has(x.custodianId)))conflict('交接实际责任人已失效，请退回并登记新版。')
}
