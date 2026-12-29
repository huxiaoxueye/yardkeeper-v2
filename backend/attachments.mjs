// Private attachment foundation; integrate SQL through the project's versioned migration.
// All caller-supplied authorization and resolvers MUST be synchronous and use this database.
import {createHash,randomUUID,randomBytes} from 'node:crypto'
import {inflateSync} from 'node:zlib'

export const attachmentSql=`
CREATE TABLE attachments (
  yard_id TEXT NOT NULL REFERENCES yards(id), id TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE, point_id TEXT NOT NULL,
  draft_id TEXT NOT NULL, uploaded_by TEXT NOT NULL REFERENCES identities(id),
  uploader_role TEXT NOT NULL CHECK(uploader_role IN ('owner','manager','viewer','contractor')),
  original_sha256 TEXT NOT NULL CHECK(length(original_sha256)=64),
  bytes INTEGER NOT NULL CHECK(bytes>0), mime_type TEXT NOT NULL,
  received_at TEXT NOT NULL, captured_at TEXT, capture_source TEXT NOT NULL CHECK(capture_source IN ('camera','album','unknown')),
  backfill_reason TEXT, backfilled_at TEXT, preview_key TEXT CHECK(preview_key IS NULL),
  state TEXT NOT NULL CHECK(state IN ('upload-draft','attached','reviewed','rejected')),
  PRIMARY KEY(yard_id,id), UNIQUE(yard_id,id,point_id),
  FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id),
  CHECK((backfill_reason IS NULL)=(backfilled_at IS NULL))
);
CREATE TABLE attachment_originals (
  storage_key TEXT PRIMARY KEY REFERENCES attachments(storage_key),
  data BLOB NOT NULL
);
CREATE TABLE attachment_links (
  yard_id TEXT NOT NULL, attachment_id TEXT NOT NULL, point_id TEXT NOT NULL,
  object_type TEXT NOT NULL CHECK(object_type IN ('observation','issue','work_order','handover_item','report')),
  object_id TEXT NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('before','during','after','observation')),
  actor_id TEXT NOT NULL REFERENCES identities(id), role TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY(yard_id,attachment_id,object_type,object_id,stage),
  FOREIGN KEY(yard_id,attachment_id,point_id) REFERENCES attachments(yard_id,id,point_id)
);
CREATE TABLE attachment_receipts (
  yard_id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES identities(id), role TEXT NOT NULL,
  command TEXT NOT NULL, key TEXT NOT NULL, request_digest TEXT NOT NULL,
  attachment_id TEXT NOT NULL,response_json TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(yard_id,actor_id,role,command,key),
  FOREIGN KEY(yard_id,attachment_id) REFERENCES attachments(yard_id,id)
);
CREATE TABLE attachment_reviews (
  yard_id TEXT NOT NULL, attachment_id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES identities(id),
  role TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('reviewed','rejected')),
  reason TEXT, at TEXT NOT NULL,
  PRIMARY KEY(yard_id,attachment_id),
  FOREIGN KEY(yard_id,attachment_id) REFERENCES attachments(yard_id,id)
);
CREATE INDEX attachment_draft_idx ON attachments(yard_id,point_id,draft_id,uploaded_by);
`

export class AttachmentError extends Error {
  constructor(status,code,message){ super(message); this.name='AttachmentError'; this.status=status; this.code=code }
}
const fail=(status,code,message)=>{throw new AttachmentError(status,code,message)}
const invalid=(message)=>fail(400,'INVALID_ATTACHMENT_INPUT',message)
const missing=()=>fail(404,'ATTACHMENT_NOT_AVAILABLE','附件或关联对象不可用')
const conflict=(message)=>fail(409,'ATTACHMENT_CONFLICT',message)
const integrity=()=>fail(500,'ATTACHMENT_INTEGRITY','附件完整性检查失败')
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const requestDigest=values=>digest(JSON.stringify(values))
const token=(v,max=120)=>typeof v==='string'&&v.length>=1&&v.length<=max&&/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(v)
const allowedRoles=new Set(['owner','manager','viewer','contractor'])
const sources=new Set(['camera','album','unknown'])
const types=new Set(['observation','issue','work_order','handover_item','report'])
const stages=new Set(['before','during','after','observation'])
const iso=(v)=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString()===v
const requireId=(v,label)=>{if(!token(v))invalid(label+' 无效');return v}
const note=(v,required=false)=>{if(v===undefined||v===null){if(required)invalid('需要说明原因');return null}
  if(typeof v!=='string'||v.trim().length===0||v.length>500||/[\u0000-\u001f\u007f]/.test(v))invalid('说明原因无效');return v.trim()}

const pngSig=Buffer.from([137,80,78,71,13,10,26,10])
const crcTable=new Uint32Array(256)
for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;crcTable[i]=c>>>0}
export function crc32(bytes){let c=0xffffffff;for(const x of bytes)c=crcTable[(c^x)&255]^(c>>>8);return (c^0xffffffff)>>>0}

// Fully validate bounded, non-interlaced 8-bit PNG; conservative ancillary whitelist.
// IDAT decompression and every scanline must be valid, not merely magic bytes.
export function validatePng(buf,maxPixels=12_000_000,maxDimension=8192){
  const bad=()=>fail(415,'INVALID_IMAGE','图像内容无效或不支持')
  if(!Buffer.isBuffer(buf)||buf.length<45||!buf.subarray(0,8).equals(pngSig))bad()
  let pos=8, width,height,channels, ended=false, seenHeader=false, seenData=false, dataDone=false, count=0
  const idats=[]
  const ancillaryLengths={gAMA:4,cHRM:32,sRGB:1,pHYs:9,sBIT:null}
  const seenAncillary=new Set()
  while(pos<buf.length){
    if(++count>2048||pos+12>buf.length)bad()
    const len=buf.readUInt32BE(pos),end=pos+12+len
    if(end>buf.length)bad()
    const kind=buf.toString('ascii',pos+4,pos+8),data=buf.subarray(pos+8,pos+8+len)
    if(crc32(buf.subarray(pos+4,pos+8+len))!==buf.readUInt32BE(pos+8+len))bad()
    if(!seenHeader&&kind!=='IHDR')bad()
    if(kind==='IHDR'){
      if(seenHeader||len!==13)bad()
      width=data.readUInt32BE(0);height=data.readUInt32BE(4)
      if(width<1||height<1||width>maxDimension||height>maxDimension||width*height>maxPixels)fail(413,'IMAGE_DIMENSIONS','图像像素超限')
      channels=({0:1,2:3,4:2,6:4})[data[9]]
      if(data[8]!==8||!channels||data[10]||data[11]||data[12])bad()
      seenHeader=true
    }else if(kind==='IDAT'){
      if(dataDone||len===0)bad()
      seenData=true;idats.push(data)
    }else if(kind==='IEND'){
      if(len!==0||!seenData||end!==buf.length)bad()
      ended=true
    }else if(Object.hasOwn(ancillaryLengths,kind)){
      if(seenAncillary.has(kind)||seenData||ancillaryLengths[kind]!==null&&len!==ancillaryLengths[kind])bad()
      if(kind==='sRGB'&&data[0]>3||kind==='pHYs'&&data[8]>1||kind==='gAMA'&&data.readUInt32BE(0)===0)bad()
      if(kind==='sBIT'&&(len!==channels||[...data].some(b=>b<1||b>8)))bad()
      seenAncillary.add(kind)
    }else bad() // reject animation, EXIF/text, unknown chunks and palette variants
    if(kind!=='IDAT'&&seenData)dataDone=true
    pos=end
  }
  if(!ended||!seenHeader||!seenData)bad()
  const stride=width*channels+1,expected=stride*height
  const compressed=Buffer.concat(idats)
  let decoded
  try {const out=inflateSync(compressed,{maxOutputLength:expected,info:true}); if(out.engine.bytesWritten!==compressed.length)bad();decoded=out.buffer}
  catch(error){if(error instanceof AttachmentError)throw error;bad()}
  if(decoded.length!==expected)bad()
  for(let row=0;row<height;row++)if(decoded[row*stride]>4)bad()
  return {width,height}
}
export const defaultMediaValidators=Object.freeze({'image/png':validatePng})
export function decodeAttachmentBase64(value,maxBytes=8*1024*1024){
  if(typeof value!=='string'||value.length===0||value.length>4*Math.ceil(maxBytes/3))fail(413,'IMAGE_SIZE','文件超过允许大小或内容为空')
  if(value.length%4!==0||/[^A-Za-z0-9+/=]/.test(value))invalid('图片编码无效')
  const out=Buffer.from(value,'base64')
  if(!out.length||out.length>maxBytes)fail(413,'IMAGE_SIZE','文件超过允许大小或内容为空')
  if(out.toString('base64')!==value)invalid('图片编码不规范')
  return out
}
const metadataColumns='yard_id,id,point_id,draft_id,uploaded_by,uploader_role,original_sha256,bytes,mime_type,received_at,captured_at,capture_source,backfill_reason,backfilled_at,state'
const present=r=>({id:r.id,yardId:r.yard_id,pointId:r.point_id,draftId:r.draft_id,uploadedBy:r.uploaded_by,uploaderRole:r.uploader_role,
  sha256:r.original_sha256,bytes:r.bytes,mimeType:r.mime_type,receivedAt:r.received_at,capturedAt:r.captured_at,captureSource:r.capture_source,
  backfillReason:r.backfill_reason,backfilledAt:r.backfilled_at,previewStatus:'not-generated',state:r.state})

export function createAttachmentStore({db,authorize,resolveDraft,resolveObject,clock=()=>new Date().toISOString(),
  validators=defaultMediaValidators,maxBytes=8*1024*1024,maxPixels=12_000_000,maxDimension=8192,
  maxYardBytes=1024**3,maxTotalBytes=4*1024**3}){
  if(!db||typeof authorize!=='function'||typeof resolveDraft!=='function'||typeof resolveObject!=='function')throw Error('Explicit authorization, draft/object resolvers and database required')
  if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('SQLite foreign keys must be enabled')
  if(!Number.isSafeInteger(maxYardBytes)||!Number.isSafeInteger(maxTotalBytes)||maxYardBytes<1||maxTotalBytes<maxYardBytes)throw Error('Invalid storage limits')
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>32*1024*1024||!Number.isSafeInteger(maxPixels)||maxPixels<1||maxPixels>24_000_000||!Number.isSafeInteger(maxDimension)||maxDimension<1||maxDimension>8192)throw Error('Unsafe image size limits')
  const trustedValidators={...validators}
  const now=()=>{const at=clock();if(!iso(at))throw Error('Invalid server clock');return at}
  function context(ctx){
    if(!ctx||!token(ctx.yardId)||!token(ctx.actorId)||!allowedRoles.has(ctx.role))missing()
    return Object.freeze({yardId:ctx.yardId,actorId:ctx.actorId,role:ctx.role})
  }
  function permit(action,ctx,resource){
    // false/undefined/promises are all denied; never trust client's role/yard or cached approval.
    if(authorize(action,ctx,Object.freeze({...resource}))!==true)missing()
  }
  function inYard(ctx,pointId){if(!db.prepare('SELECT id FROM points WHERE yard_id=? AND id=?').get(ctx.yardId,pointId))missing()}
  function record(ctx,id){requireId(id,'附件编号');const row=db.prepare('SELECT '+metadataColumns+' FROM attachments WHERE yard_id=? AND id=?').get(ctx.yardId,id);if(!row)missing();return row}
  function authorizedRecord(ctx,id,action='read'){permit('scope',ctx,{attachmentId:id});const row=record(ctx,id);permit(action,ctx,present(row));return row}
  function tx(fn){
    // This API owns a transaction. Composition inside caller transaction is explicit via supplied wrapper below.
    db.exec('BEGIN IMMEDIATE')
    try{const result=fn();db.exec('COMMIT');return result}
    catch(err){db.exec('ROLLBACK');throw err}
  }
  function receipt(ctx,command,key,hash){
    const r=db.prepare('SELECT request_digest,response_json FROM attachment_receipts WHERE yard_id=? AND actor_id=? AND role=? AND command=? AND key=?').get(ctx.yardId,ctx.actorId,ctx.role,command,key)
    if(!r)return null;if(r.request_digest!==hash)conflict('同一提交编号的内容发生变化')
    return {receipt:JSON.parse(r.response_json),replayed:true}
  }
  function storeReceipt(ctx,command,key,hash,r,at){
    db.prepare('INSERT INTO attachment_receipts VALUES(?,?,?,?,?,?,?,?,?)').run(ctx.yardId,ctx.actorId,ctx.role,command,key,hash,r.id??r.attachmentId,JSON.stringify(r),at)
    return {receipt:r,replayed:false}
  }
  function draftFor(ctx,draftId,pointId){
    const d=resolveDraft(ctx,draftId)
    if(!d||d.id!==draftId||d.yardId!==ctx.yardId||d.pointId!==pointId||d.actorId!==ctx.actorId||d.role!==ctx.role)missing()
    return d
  }
  function targetFor(ctx,type,id,pointId){
    const obj=resolveObject(ctx,type,id)
    if(!obj||obj.id!==id||obj.type!==type||obj.yardId!==ctx.yardId||obj.pointId!==pointId)missing()
    return obj
  }
  function upload(rawCtx,input,within=false){
    const ctx=context(rawCtx)
    permit('scope',ctx,{})
    if(!input||typeof input!=='object')invalid('附件请求无效')
    const pointId=requireId(input.pointId,'点位'),draftId=requireId(input.draftId,'草稿'),key=requireId(input.clientRequestId,'提交编号')
    const mime=input.mimeType
    if(typeof mime!=='string'||!Object.hasOwn(trustedValidators,mime)||typeof trustedValidators[mime]!=='function')fail(415,'UNSUPPORTED_IMAGE','暂不支持该图像格式')
    if(!Buffer.isBuffer(input.bytes)||input.bytes.length<1||input.bytes.length>maxBytes)fail(413,'IMAGE_SIZE','文件超过允许大小或内容为空')
    const bytes=Buffer.from(input.bytes)
    if(typeof input.sha256!=='string'||!/^[a-f0-9]{64}$/.test(input.sha256)||digest(bytes)!==input.sha256)invalid('图片校验值不匹配')
    const capturedAt=input.capturedAt??null
    const source=input.captureSource
    if(capturedAt!==null&&!iso(capturedAt)||!sources.has(source))invalid('拍摄时间或来源无效')
    const reason=note(input.backfillReason)
    const at=now()
    if(capturedAt!==null&&capturedAt>at)invalid('拍摄时间大于接收时间')
    const hash=requestDigest([pointId,draftId,mime,input.sha256,bytes.length,capturedAt,source,reason])
    const run=within?fn=>{if(!db.isTransaction)throw Error("caller transaction required");return fn()}:tx
    return run(()=>{
      inYard(ctx,pointId)
      const existing=receipt(ctx,'upload',key,hash)
      if(existing){
        permit('upload',ctx,{yardId:ctx.yardId,pointId,draftId,replay:true})
        const old=record(ctx,existing.receipt.id)
        if(old.uploaded_by!==ctx.actorId||old.uploader_role!==ctx.role||old.point_id!==pointId||old.draft_id!==draftId)missing()
        verifyOriginal(ctx,old);return existing
      }
      draftFor(ctx,draftId,pointId)
      permit('upload',ctx,{yardId:ctx.yardId,pointId,draftId})
      const yardBytes=db.prepare('SELECT COALESCE(sum(bytes),0) n FROM attachments WHERE yard_id=?').get(ctx.yardId).n
      const totalBytes=db.prepare('SELECT COALESCE(sum(bytes),0) n FROM attachments').get().n
      if(yardBytes+bytes.length>maxYardBytes||totalBytes+bytes.length>maxTotalBytes)fail(413,'ATTACHMENT_STORAGE_LIMIT','附件存储已达限额，请联系管理员核对保留和备份安排')
      // Validate bytes only after scope and membership checks; no file is served as preview.
      const geometry=trustedValidators[mime](bytes,maxPixels,maxDimension)
      if(!geometry||!Number.isInteger(geometry.width)||!Number.isInteger(geometry.height)||geometry.width<1||geometry.height<1||geometry.width>maxDimension||geometry.height>maxDimension||geometry.width*geometry.height>maxPixels)fail(415,'INVALID_IMAGE','图像验证器未返回有效尺寸')
      const id=randomUUID(),storage=randomBytes(32).toString('hex')
      db.prepare(`INSERT INTO attachments(yard_id,id,storage_key,point_id,draft_id,uploaded_by,uploader_role,original_sha256,bytes,mime_type,received_at,captured_at,capture_source,backfill_reason,backfilled_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'upload-draft')`)
        .run(ctx.yardId,id,storage,pointId,draftId,ctx.actorId,ctx.role,input.sha256,bytes.length,mime,at,capturedAt,source,reason,reason?at:null)
      db.prepare('INSERT INTO attachment_originals VALUES(?,?)').run(storage,bytes)
      return storeReceipt(ctx,'upload',key,hash,present(record(ctx,id)),at)
    })
  }
  // Link in the transaction of the caller's record submission (attachWithin) or standalone (attach).
  // Caller must use BEGIN IMMEDIATE and rollback entire submission on errors.
  function attachWithin(rawCtx,id,input){
    if(db.isTransaction!==true)throw Error('attachWithin requires caller transaction');
    const ctx=context(rawCtx),row=authorizedRecord(ctx,id,'attach')
    if(!input||typeof input!=='object'||!types.has(input.objectType)||!stages.has(input.stage))invalid('关联类型或阶段无效')
    const objectId=requireId(input.objectId,'业务对象'),key=requireId(input.clientRequestId,'提交编号')
    const type=input.objectType,stage=input.stage
    const target=targetFor(ctx,type,objectId,row.point_id)
    permit('link-target',ctx,{...target,attachmentId:id,stage})
    const hash=requestDigest([id,type,objectId,stage])
    const existing=receipt(ctx,'attach',key,hash);if(existing)return existing
    if(row.state==='rejected')conflict('已退回的附件不能新关联')
    if(row.state==='upload-draft'){
      if(row.uploaded_by!==ctx.actorId||row.uploader_role!==ctx.role)missing()
      draftFor(ctx,row.draft_id,row.point_id)
    }
    const at=now()
    let linked=db.prepare('SELECT at,actor_id,role FROM attachment_links WHERE yard_id=? AND attachment_id=? AND object_type=? AND object_id=? AND stage=?').get(ctx.yardId,id,type,objectId,stage)
    if(!linked){
      db.prepare('INSERT INTO attachment_links VALUES(?,?,?,?,?,?,?,?,?)').run(ctx.yardId,id,row.point_id,type,objectId,stage,ctx.actorId,ctx.role,at)
      linked={at,actor_id:ctx.actorId,role:ctx.role}
    }
    db.prepare("UPDATE attachments SET state='attached' WHERE yard_id=? AND id=? AND state='upload-draft'").run(ctx.yardId,id)
    return storeReceipt(ctx,'attach',key,hash,{attachmentId:id,objectType:type,objectId,stage,submittedAt:linked.at,linkedBy:linked.actor_id,role:linked.role},at)
  }
  function review(rawCtx,id,input){
    const ctx=context(rawCtx)
    if(!input||typeof input!=='object'||!['reviewed','rejected'].includes(input.decision))invalid('复核决定无效')
    const key=requireId(input.clientRequestId,'提交编号'),reason=note(input.reason,input.decision==='rejected')
    const hash=requestDigest([id,input.decision,reason])
    return tx(()=>{
      const r=authorizedRecord(ctx,id,'review')
      const replay=receipt(ctx,'review',key,hash);if(replay)return replay
      if(r.state!=='attached')conflict('附件不是待复核状态')
      const at=now()
      db.prepare('INSERT INTO attachment_reviews VALUES(?,?,?,?,?,?,?)').run(ctx.yardId,id,ctx.actorId,ctx.role,input.decision,reason,at)
      db.prepare('UPDATE attachments SET state=? WHERE yard_id=? AND id=?').run(input.decision,ctx.yardId,id)
      return storeReceipt(ctx,'review',key,hash,{attachmentId:id,state:input.decision,reviewedBy:ctx.actorId,reviewedAt:at,reason},at)
    })
  }
  function readMetadata(rawCtx,id){const ctx=context(rawCtx);return present(authorizedRecord(ctx,id))}
  function verifyOriginal(ctx,r){
    const blob=db.prepare('SELECT o.data FROM attachments a JOIN attachment_originals o ON o.storage_key=a.storage_key WHERE a.yard_id=? AND a.id=?').get(ctx.yardId,r.id)
    if(!blob||blob.data.length!==r.bytes||digest(blob.data)!==r.original_sha256)integrity()
    return blob.data
  }
  function readOriginal(rawCtx,id){
    const ctx=context(rawCtx),r=authorizedRecord(ctx,id)
    // No external URL, private file key, or permanent signed link is returned.
    return {metadata:present(r),bytes:Buffer.from(verifyOriginal(ctx,r)),headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':r.mime_type,'Content-Length':String(r.bytes),'Content-Disposition':'inline; filename="attachment"'}}
  }
  const readPreview=(ctx,id)=>{readMetadata(ctx,id);fail(404,'PREVIEW_NOT_GENERATED','预览未生成')}
  return Object.freeze({upload:(ctx,input)=>upload(ctx,input),uploadWithin:(ctx,input)=>upload(ctx,input,true),attach:(ctx,id,input)=>tx(()=>attachWithin(ctx,id,input)),attachWithin,review,readMetadata,readOriginal,readPreview})
}

// Maintenance-only integrity audit. Do not expose via a public or routine user API.
// Caller holds a consistent maintenance snapshot and appropriate backup permissions.
export function checkAttachmentIntegrity(db,{validators=defaultMediaValidators,maxBytes=8*1024*1024,maxPixels=12_000_000,maxDimension=8192}={}){
  const manifest=createHash('sha256');const problems=[],counts={attachments:0,originals:0,links:0,receipts:0,reviews:0}
  for(const row of db.prepare('SELECT a.*,o.data FROM attachments a LEFT JOIN attachment_originals o ON o.storage_key=a.storage_key ORDER BY a.yard_id,a.id').iterate()){
    counts.attachments++
    manifest.update(JSON.stringify(['attachment',row.yard_id,row.id,row.storage_key,row.point_id,row.draft_id,row.uploaded_by,row.uploader_role,row.original_sha256,row.bytes,row.mime_type,row.received_at,row.captured_at,row.capture_source,row.backfill_reason,row.backfilled_at,row.preview_key,row.state])+'\n')
    if(!row.data||row.data.length!==row.bytes||row.bytes>maxBytes||digest(row.data)!==row.original_sha256){problems.push({id:row.id,code:'ORIGINAL_MISMATCH'});continue}
    try{if(!Object.hasOwn(validators,row.mime_type))throw new Error();const dim=validators[row.mime_type](Buffer.from(row.data),maxPixels,maxDimension);if(!dim||!Number.isInteger(dim.width)||!Number.isInteger(dim.height)||dim.width<1||dim.height<1||dim.width>maxDimension||dim.height>maxDimension||dim.width*dim.height>maxPixels)throw new Error()}
    catch{problems.push({id:row.id,code:'MEDIA_INVALID'})}
  }
  counts.originals=db.prepare('SELECT COUNT(*) n FROM attachment_originals').get().n
  counts.links=db.prepare('SELECT COUNT(*) n FROM attachment_links').get().n
  counts.receipts=db.prepare('SELECT COUNT(*) n FROM attachment_receipts').get().n
  counts.reviews=db.prepare('SELECT COUNT(*) n FROM attachment_reviews').get().n
  if(counts.attachments!==counts.originals)problems.push({code:'ORIGINAL_COUNT'})
  for(const row of db.prepare('SELECT * FROM attachment_links ORDER BY yard_id,attachment_id,object_type,object_id,stage').iterate())manifest.update(JSON.stringify(['link',row])+'\n')
  for(const row of db.prepare('SELECT * FROM attachment_reviews ORDER BY yard_id,attachment_id').iterate())manifest.update(JSON.stringify(['review',row])+'\n')
  for(const row of db.prepare('SELECT * FROM attachment_receipts ORDER BY yard_id,actor_id,role,command,key').iterate()){
    manifest.update(JSON.stringify(['receipt',row])+'\n')
    try{const r=JSON.parse(row.response_json);if((r.id??r.attachmentId)!==row.attachment_id||!/^[a-f0-9]{64}$/.test(row.request_digest))throw Error()}catch{problems.push({id:row.attachment_id,code:'RECEIPT_INVALID'})}
  }
  if(db.prepare('PRAGMA foreign_key_check').all().length)problems.push({code:'FK_CHECK'})
  if(db.prepare('PRAGMA integrity_check').all().some(r=>Object.values(r)[0]!=='ok'))problems.push({code:'DB_INTEGRITY'})
  for(const a of db.prepare(`SELECT a.id,a.state,(SELECT count(*) FROM attachment_links l WHERE l.yard_id=a.yard_id AND l.attachment_id=a.id) AS links,
    (SELECT decision FROM attachment_reviews v WHERE v.yard_id=a.yard_id AND v.attachment_id=a.id) AS review
    FROM attachments a`).iterate()){
    if((a.state==='upload-draft'&&a.links!==0)||(a.state!=='upload-draft'&&!a.links)||(['reviewed','rejected'].includes(a.state)?a.review!==a.state:!!a.review))problems.push({id:a.id,code:'LIFECYCLE'})
  }
  return {ok:problems.length===0,counts,problems,manifestSha256:manifest.digest('hex')}
}
