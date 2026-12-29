import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createPillowJpegValidator} from '../pillow-jpeg.mjs'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {attachmentSql,createAttachmentStore,defaultMediaValidators,checkAttachmentIntegrity} from '../attachments.mjs'
const validate=createPillowJpegValidator()
const pillowAvailable=spawnSync('python3',['-I','-c','import PIL'],{stdio:'ignore'}).status===0
const optional={skip:pillowAvailable?false:'Optional administrator-provisioned Python/Pillow runtime not installed'}
function photo(progressive){
  const script='from PIL import Image; import sys; im=Image.new("RGB",(64,32),(123,34,76)); im.save(sys.stdout.buffer,format="JPEG",quality=90,progressive='+ (progressive?'True':'False') +')'
  const p=spawnSync('python3',['-I','-c',script],{maxBuffer:1024*1024})
  assert.equal(p.status,0);return p.stdout
}
test('J01 completely decode locally generated baseline RGB JPEG and progressive JPEG',optional,()=>{
  for(const progressive of [false,true])assert.deepEqual(validate(photo(progressive)),{width:64,height:32})
})
test('J02 reject fake MIME, truncated, trailing payload, concatenated files, dimension cap',optional,()=>{
  const b=photo(false)
  for(const bad of [Buffer.from([255,216,255,217]),b.subarray(0,-4),Buffer.concat([b,Buffer.from('tail')]),Buffer.concat([b,b])])assert.throws(()=>validate(bad),e=>e.status===415)
  assert.throws(()=>validate(b,64,8192),e=>e.status===415)
})
test('J03 unavailable opt-in validator fails closed and reports retryable service state',()=>{
  assert.throws(()=>createPillowJpegValidator({python:'__synthetic_missing_python__'})(Buffer.from([255,216,255,217])),e=>e.status===503)
})

test('J04 opt-in adapter through real SQLite upload retains original JPEG bytes; audit uses same validator',optional,()=>{
  const db=new DatabaseSync(':memory:')
  try{
    db.exec(`PRAGMA foreign_keys=ON;CREATE TABLE yards(id TEXT PRIMARY KEY);CREATE TABLE identities(id TEXT PRIMARY KEY);
      CREATE TABLE points(yard_id TEXT,id TEXT,PRIMARY KEY(yard_id,id),FOREIGN KEY(yard_id) REFERENCES yards(id));
      INSERT INTO yards VALUES ('test-yard');INSERT INTO identities VALUES ('test-owner');INSERT INTO points VALUES ('test-yard','test-point');
      ${attachmentSql}`)
    const c={yardId:'test-yard',actorId:'test-owner',role:'owner'}
    const validators={...defaultMediaValidators,'image/jpeg':validate}
    const store=createAttachmentStore({db,validators,authorize:()=>true,resolveObject:()=>null,resolveDraft:()=>({id:'test-draft',...c,pointId:'test-point'})})
    const bytes=photo(false),sha256=createHash('sha256').update(bytes).digest('hex')
    const {receipt}=store.upload(c,{pointId:'test-point',draftId:'test-draft',clientRequestId:'jpeg-test',mimeType:'image/jpeg',bytes,sha256,captureSource:'unknown'})
    assert.deepEqual(store.readOriginal(c,receipt.id).bytes,bytes)
    assert.equal(receipt.previewStatus,'not-generated')
    assert.equal(checkAttachmentIntegrity(db,{validators}).ok,true)
    assert.equal(checkAttachmentIntegrity(db).ok,false)
  }finally{db.close()}
})
