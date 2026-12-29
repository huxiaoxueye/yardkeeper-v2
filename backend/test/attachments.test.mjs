import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync,backup} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {deflateSync} from 'node:zlib'
import {createHash} from 'node:crypto'
import {attachmentSql,createAttachmentStore,validatePng,crc32,decodeAttachmentBase64,checkAttachmentIntegrity,AttachmentError} from '../attachments.mjs'

const sha=b=>createHash('sha256').update(b).digest('hex')
const at='2027-01-02T03:04:05.000Z'
const admin={yardId:'yard-a',actorId:'manager',role:'manager'}
const owner={yardId:'yard-a',actorId:'owner',role:'owner'}
const outsider={yardId:'yard-b',actorId:'manager',role:'manager'}
function chunk(type,body){const typeBuf=Buffer.from(type),bytes=Buffer.concat([typeBuf,body]);const l=Buffer.alloc(4),crc=Buffer.alloc(4);l.writeUInt32BE(body.length);crc.writeUInt32BE(crc32(bytes));return Buffer.concat([l,bytes,crc])}
function png({width=1,height=1,filter=0,extra=[],trailingData=false,rgba=true,raw=null}={}){
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=rgba?6:2
  const rows=raw??Buffer.alloc((width*(rgba?4:3)+1)*height,filter)
  const data=Buffer.concat([deflateSync(rows),trailingData?Buffer.from([1,2,3]):Buffer.alloc(0)])
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),...extra,chunk('IDAT',data),chunk('IEND',Buffer.alloc(0))])
}
const img=png()
const input=(override={})=>({pointId:'p-a',draftId:'draft-a',clientRequestId:'post-1',mimeType:'image/png',bytes:img,sha256:sha(img),captureSource:'camera',...override})
const imageError=(f,status)=>assert.throws(f,(e)=>e instanceof AttachmentError&&e.status===status)
function prepare(path=':memory:'){
  const db=new DatabaseSync(path)
  db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE yards(id TEXT PRIMARY KEY);
  CREATE TABLE identities(id TEXT PRIMARY KEY);
  CREATE TABLE points(yard_id TEXT,id TEXT,PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id) REFERENCES yards(id));
  INSERT INTO yards VALUES('yard-a'),('yard-b');
  INSERT INTO identities VALUES('manager'),('owner'),('visitor');
  INSERT INTO points VALUES('yard-a','p-a'),('yard-a','p-a2'),('yard-b','p-b');
  ${attachmentSql}`)
  return db
}
function make(db,opts={}){
  const active=new Set(['yard-a/manager/manager','yard-a/owner/owner','yard-b/manager/manager'])
  const ctxKey=c=>[c.yardId,c.actorId,c.role].join('/')
  const drafts=[{id:'draft-a',yardId:'yard-a',pointId:'p-a',actorId:'manager',role:'manager'},{id:'draft-b',yardId:'yard-b',pointId:'p-b',actorId:'manager',role:'manager'}]
  const targetRows=[
    {id:'obs-a',type:'observation',yardId:'yard-a',pointId:'p-a'},
    {id:'issue-a',type:'issue',yardId:'yard-a',pointId:'p-a'},
    {id:'report-a',type:'report',yardId:'yard-a',pointId:'p-a'},
    {id:'obs-a2',type:'observation',yardId:'yard-a',pointId:'p-a2'},
    {id:'obs-b',type:'observation',yardId:'yard-b',pointId:'p-b'}
  ]
  const cfg={db,clock:()=>at,resolveDraft:(ctx,id)=>drafts.find(x=>x.id===id),resolveObject:(ctx,type,id)=>targetRows.find(x=>x.id===id&&x.type===type),
    authorize:(action,c,r)=>active.has(ctxKey(c))&&(action==='scope'||action==='read'||c.role==='manager'&&['upload','attach','link-target'].includes(action)||c.role==='owner'&&action==='review'&&r.uploadedBy!==c.actorId),...opts}
  return {store:createAttachmentStore(cfg),active}
}
const withStore=(fn,opts={})=>{const db=prepare();try{fn(db,make(db,opts))}finally{db.close()}}
const upload=store=>store.upload(admin,input()).receipt.id
const linkData=(override={})=>({objectType:'observation',objectId:'obs-a',stage:'observation',clientRequestId:'link-1',...override})
const count=(db,table)=>db.prepare('SELECT COUNT(*) n FROM '+table).get().n

test('P01 genuine synthetic PNG is accepted without original modification',()=>withStore((db,{store})=>{
  assert.deepEqual(validatePng(img),{width:1,height:1})
  const {receipt,replayed}=store.upload(admin,input())
  assert.equal(replayed,false);assert.equal(receipt.capturedAt,null);assert.equal(receipt.receivedAt,at);assert.equal(receipt.backfilledAt,null)
  assert.equal(receipt.previewStatus,'not-generated');assert.equal(receipt.state,'upload-draft');assert(!Object.hasOwn(receipt,'storage_key'))
  assert.deepEqual(store.readOriginal(admin,receipt.id).bytes,img);assert.equal(store.readOriginal(admin,receipt.id).headers['Cache-Control'],'private, no-store')
  imageError(()=>store.readPreview(admin,receipt.id),404)
  assert.equal(count(db,'attachments'),1);assert.equal(count(db,'attachment_originals'),1)
}))
test('P02 reject forged MIME / HTML, fake magic, invalid CRC, partial, trailing payload',()=>withStore((db,{store})=>{
  const badCRC=Buffer.from(img);badCRC[30]^=1
  for(const b of [Buffer.from('<svg/>'),img.subarray(0,9),badCRC,img.subarray(0,-4),Buffer.concat([img,Buffer.from('payload')])]){
    imageError(()=>store.upload(admin,input({bytes:b,sha256:sha(b)})),415)
  }
  imageError(()=>store.upload(admin,input({mimeType:'image/svg+xml'})),415)
  imageError(()=>store.upload(admin,input({mimeType:'image/jpeg'})),415)
  assert.equal(count(db,'attachments'),0)
}))
test('P03 reject unsupported chunks, invalid filter, malformed compressed length, zlib trailing data',()=>withStore((db,{store})=>{
  for(const b of [png({extra:[chunk('tEXt',Buffer.from('metadata'))]}),png({filter:5}),png({raw:Buffer.from([0,1,2])}),png({trailingData:true})]){
    imageError(()=>store.upload(admin,input({bytes:b,sha256:sha(b)})),415)
  }
  assert.equal(count(db,'attachments'),0)
}))
test('P04 bytes, dimensions, digest, RFC-style canonical base64 and time bounded',()=>withStore((db,{store})=>{
  imageError(()=>store.upload(admin,input({sha256:'0'.repeat(64)})),400)
  imageError(()=>store.upload(admin,input({bytes:Buffer.alloc(0),sha256:sha(Buffer.alloc(0))})),413)
  const wide=png({width:9000,raw:Buffer.from([0])})
  imageError(()=>store.upload(admin,input({bytes:wide,sha256:sha(wide)})),413)
  for(const capturedAt of ['2027-02-30T01:00:00.000Z','2027-01-02','2027-01-02T03:04:06.000Z'])imageError(()=>store.upload(admin,input({capturedAt})),400)
  assert.deepEqual(decodeAttachmentBase64(img.toString('base64')),img)
  for(const value of ['Zg','Zh==',' Zg==','%%%%'])imageError(()=>decodeAttachmentBase64(value),400)
  imageError(()=>decodeAttachmentBase64('YWJj',2),413)
  assert.equal(count(db,'attachments'),0)
}))
test('P05 same request replay, changed content conflict, role/yard isolation',()=>withStore((db,{store,active})=>{
  const first=store.upload(admin,input()),again=store.upload(admin,input())
  assert.equal(again.replayed,true);assert.deepEqual(again.receipt,first.receipt)
  imageError(()=>store.upload(admin,input({captureSource:'album'})),409)
  imageError(()=>store.upload(outsider,input()),404)
  const b=store.upload(outsider,input({pointId:'p-b',draftId:'draft-b'}))
  assert.notEqual(b.receipt.id,first.receipt.id)
  imageError(()=>store.upload(owner,input()),404)
  active.delete('yard-a/manager/manager')
  imageError(()=>store.upload(admin,input()),404)
  assert.equal(count(db,'attachments'),2);assert.equal(count(db,'attachment_originals'),2)
}))
test('P06 point/draft checks before new persistence; unknown policy fails closed',()=>withStore((db,{store})=>{
  imageError(()=>store.upload(admin,input({pointId:'p-a2'})),404)
  imageError(()=>store.upload(admin,input({draftId:'draft-b'})),404)
  imageError(()=>store.upload({yardId:'yard-a',actorId:'visitor',role:'viewer'},input()),404)
  assert.equal(count(db,'attachments'),0)
}))
test('P07 private read reauthorizes on every original/metadata and storage key not route',()=>withStore((db,{store,active})=>{
  const id=upload(store);const key=db.prepare('SELECT storage_key FROM attachments WHERE id=?').get(id).storage_key
  imageError(()=>store.readOriginal(outsider,id),404);imageError(()=>store.readMetadata(admin,key),404)
  assert.equal(store.readOriginal(owner,id).metadata.yardId,'yard-a')
  active.delete('yard-a/owner/owner')
  imageError(()=>store.readOriginal(owner,id),404);imageError(()=>store.readMetadata(owner,id),404)
}))
test('P08 reuse id via same-point observation / issue / monthly report; no copied originals',()=>withStore((db,{store})=>{
  const id=upload(store);const a=store.attach(admin,id,linkData()),again=store.attach(admin,id,linkData())
  assert.equal(again.replayed,true);assert.deepEqual(again.receipt,a.receipt)
  assert.equal(a.receipt.submittedAt,at);assert.equal(store.readMetadata(admin,id).state,'attached')
  store.attach(admin,id,linkData({clientRequestId:'link-2',objectId:'issue-a',objectType:'issue',stage:'before'}))
  store.attach(admin,id,linkData({clientRequestId:'link-3',objectId:'report-a',objectType:'report',stage:'observation'}))
  store.attach(admin,id,linkData({clientRequestId:'link-4'}))
  assert.equal(count(db,'attachment_links'),3);assert.equal(count(db,'attachment_originals'),1)
}))
test('P09 target scope and authorized object resolver stop wrong point/yard and public link',()=>withStore((db,{store})=>{
  const id=upload(store)
  for(const objectId of ['obs-a2','obs-b','nonexistent'])imageError(()=>store.attach(admin,id,linkData({objectId})),404)
  imageError(()=>store.attach(admin,id,linkData({objectType:'public_asset',objectId:'obs-a'})),400)
  imageError(()=>store.attach(outsider,id,linkData()),404)
  assert.equal(count(db,'attachment_links'),0)
}))
test('P10 separate correction/review; reject preserves originals, no new links; review replay checked',()=>withStore((db,{store,active})=>{
  const id=upload(store)
  imageError(()=>store.review(owner,id,{clientRequestId:'review1',decision:'reviewed'}),409)
  store.attach(admin,id,linkData())
  imageError(()=>store.review(admin,id,{clientRequestId:'review1',decision:'reviewed'}),404)
  imageError(()=>store.review(owner,id,{clientRequestId:'review1',decision:'rejected'}),400)
  const r=store.review(owner,id,{clientRequestId:'review1',decision:'rejected',reason:'synthetic test blur'})
  assert.equal(r.receipt.state,'rejected');assert.deepEqual(store.readOriginal(owner,id).bytes,img)
  assert.equal(store.review(owner,id,{clientRequestId:'review1',decision:'rejected',reason:'synthetic test blur'}).replayed,true)
  imageError(()=>store.attach(admin,id,linkData({clientRequestId:'link3',objectId:'issue-a',objectType:'issue',stage:'before'})),409)
  active.delete('yard-a/owner/owner');imageError(()=>store.review(owner,id,{clientRequestId:'review1',decision:'rejected',reason:'synthetic test blur'}),404)
  assert.equal(count(db,'attachment_reviews'),1)
}))
test('P11 upload transaction rollback when binary write fails, retry same ID exactly once',()=>withStore((db,{store})=>{
  db.exec("CREATE TRIGGER fail_blob BEFORE INSERT ON attachment_originals BEGIN SELECT raise(ABORT,'synthetic failure'); END;")
  assert.throws(()=>store.upload(admin,input()),/synthetic failure/)
  for(const table of ['attachments','attachment_originals','attachment_receipts'])assert.equal(count(db,table),0)
  db.exec('DROP TRIGGER fail_blob;');assert.equal(store.upload(admin,input()).replayed,false)
  assert.equal(store.upload(admin,input()).replayed,true);assert.equal(count(db,'attachments'),1)
}))
test('P12 domain submission rollback includes attachment link, replay and state',()=>withStore((db,{store})=>{
  const id=upload(store);db.exec('BEGIN IMMEDIATE')
  store.attachWithin(admin,id,linkData());db.exec('ROLLBACK')
  assert.equal(count(db,'attachment_links'),0);assert.equal(count(db,'attachment_receipts'),1)
  assert.equal(store.readMetadata(admin,id).state,'upload-draft')
  assert.equal(store.attach(admin,id,linkData()).replayed,false)
}))
test('P13 capture unknown, receipt vs backfill and attach time independent',()=>withStore((db,{store})=>{
  const r=store.upload(admin,input({captureSource:'album',backfillReason:'synthetic offline',capturedAt:'2027-01-01T00:00:00.000Z'})).receipt
  assert.equal(r.capturedAt,'2027-01-01T00:00:00.000Z');assert.equal(r.receivedAt,at);assert.equal(r.backfilledAt,at)
  assert(!Object.hasOwn(r,'submittedAt'));assert.equal(store.attach(admin,r.id,linkData()).receipt.submittedAt,at)
}))
test('P14 actual SQLite backup independent restored directory, matching bytes and state, corruption is detected',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'yk-synthetic-attachments-'));const db=prepare(join(dir,'source.sqlite'))
  try{
    const s=make(db).store,id=upload(s);s.attach(admin,id,linkData())
    s.review(owner,id,{clientRequestId:'rv',decision:'reviewed'})
    const expected=checkAttachmentIntegrity(db)
    assert.equal(expected.ok,true);assert.deepEqual(expected.counts,{attachments:1,originals:1,links:1,receipts:3,reviews:1});assert.deepEqual(expected.problems,[]);assert.match(expected.manifestSha256,/^[a-f0-9]{64}$/)
    await backup(db,join(dir,'restore.sqlite'))
    const other=new DatabaseSync(join(dir,'restore.sqlite'))
    try{
      other.exec('PRAGMA foreign_keys=ON')
      assert.deepEqual(checkAttachmentIntegrity(other),expected)
      const restored=make(other).store;assert.deepEqual(restored.readOriginal(owner,id).bytes,img)
      assert.equal(restored.readMetadata(owner,id).state,'reviewed')
      other.prepare('UPDATE attachment_originals SET data=?').run(Buffer.from('bad'))
      assert.equal(checkAttachmentIntegrity(other).ok,false)
      imageError(()=>restored.readOriginal(owner,id),500)
      assert.equal(checkAttachmentIntegrity(db).ok,true)
    }finally{other.close()}
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('P15 append-only storage limits preserve originals and allow identical upload replay',()=>withStore((db,{store})=>{
  const a=store.upload(admin,input());assert.equal(store.upload(admin,input()).replayed,true)
  imageError(()=>store.upload(admin,input({clientRequestId:'more'})),413)
  const b=store.upload(outsider,input({pointId:'p-b',draftId:'draft-b'}))
  assert.notEqual(a.receipt.id,b.receipt.id)
  assert.equal(count(db,'attachments'),2)
}, {maxYardBytes:img.length,maxTotalBytes:img.length*2}))
test('P16 initial attachment requires uploader and caller transaction; cross-role or arbitrary linking fails closed',()=>withStore((db,{store})=>{
  const id=upload(store)
  assert.throws(()=>store.attachWithin(admin,id,linkData()),/requires caller transaction/)
  assert.equal(count(db,'attachment_links'),0)
  // Permissive integration auth must still not allow another actor to take a private draft.
  const broad=make(db,{authorize:()=>true}).store
  imageError(()=>broad.attach(owner,id,linkData()),404)
  broad.attach(admin,id,linkData())
  assert.equal(count(db,'attachment_links'),1)
}))

test('P17 global byte limit spans yards; failed writes do not mutate index or originals',()=>withStore((db,{store})=>{
  store.upload(admin,input())
  store.upload(admin,input({clientRequestId:'extra'}))
  store.upload(outsider,input({pointId:'p-b',draftId:'draft-b'}))
  imageError(()=>store.upload(outsider,input({pointId:'p-b',draftId:'draft-b',clientRequestId:'extra'})),413)
  assert.equal(count(db,'attachments'),3);assert.equal(count(db,'attachment_originals'),3)
},{maxYardBytes:img.length*2,maxTotalBytes:img.length*3}))
