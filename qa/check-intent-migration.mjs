import {enabled,supported} from './private-preview.mjs'
import assert from 'node:assert/strict'
import {mkdtempSync,copyFileSync,writeFileSync,rmSync,readFileSync} from 'node:fs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {historicalBackend} from './history-source.mjs'
import {createBackup,restoreBackup} from '../backend/backup.mjs'
import {openDb} from '../backend/db.mjs'
import {createApp} from '../backend/server.mjs'
const repo=fileURLToPath(new URL('../',import.meta.url)),dir=mkdtempSync(join(tmpdir(),'yk-intent-'))
const dbPath=join(dir,'data.sqlite'),backup=join(dir,'backup.sqlite')
const sha=b=>createHash('sha256').update(b).digest('hex')
function audit(db){
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
 const images=db.prepare('SELECT data,original_sha256 FROM attachment_originals JOIN attachments USING(storage_key)').all()
 assert.ok(images.length)
 for(const r of images)assert.equal(sha(r.data),r.original_sha256)
 return tables.filter(t=>!t.name.startsWith('mandate_intent')).map(({name})=>[name,sha(JSON.stringify(db.prepare('SELECT * FROM "'+name+'"'+(name==='schema_migrations'?' WHERE version<=10':'')).all()))])
}
try{
 const old=historicalBackend(repo,'v0.6.2')
 console.log(old.commit,old.tree)
 execFileSync('tar',['-xf','-','-C',dir],{input:old.archive})
 const {openDb:legacy}=await import(pathToFileURL(join(dir,'backend/db.mjs')))
 const fixture=execFileSync('git',['--no-replace-objects','show',old.commit+':qa/check-mandate-lifecycle.mjs'],{cwd:repo,encoding:'utf8'})
 writeFileSync(join(dir,'seed.mjs'),fixture.replace('../backend/server.mjs','./backend/server.mjs').replace("dbPath:':memory:'",'dbPath:'+JSON.stringify(dbPath)))
 const result=execFileSync(process.execPath,['seed.mjs'],{cwd:dir,encoding:'utf8'})
 assert.match(result,/"passed":8,"failed":0/)
 const first=legacy(dbPath,true),before=audit(first)
 first.close()
 const saved=await createBackup(dbPath,backup)
 const restored=restoreBackup(backup,join(dir,'restored'),saved.manifestSha256)
 assert.ok(restored.attachmentCount>0)
 assert.equal(restored.databaseSha256,saved.databaseSha256)
 for(let i=0;i<2;i++){
  const target=i?join(restored.directory,'database.sqlite'):dbPath
  const db=openDb(target,true)
  assert.deepEqual(audit(db),before)
  assert.equal(db.prepare('SELECT max(version) n FROM schema_migrations').get().n,11)
  assert.equal(db.prepare('SELECT count(*) n FROM mandate_intents').get().n,0)
  db.close()
  const priorHash=sha(readFileSync(target));assert.throws(()=>legacy(target,true),/Unsupported/);assert.equal(sha(readFileSync(target)),priorHash)
  const reopened=openDb(target,true);assert.deepEqual(audit(reopened),before);reopened.close()
 }
 for(const sql of ["UPDATE schema_migrations SET checksum='bad' WHERE version=11",'DROP TRIGGER mandate_intent_events_no_DELETE',"UPDATE schema_migrations SET checksum='bad' WHERE version=10"]){
  const bad=join(dir,'bad.sqlite');copyFileSync(dbPath,bad)
  const db=new DatabaseSync(bad);db.exec(sql);db.close()
  assert.throws(()=>openDb(bad,true),/Invalid intent schema|inconsistent schema/)
 }

 // Reuse the exact legacy-created fixture after migration, not a separate artificial schema.
 const RealDate=globalThis.Date,instant=RealDate.parse('2030-10-01T00:01:00Z')
 globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[instant]))}static now(){return instant}}
 let active,copy
 try{
  const start=async file=>{const a=createApp({demo:true,dbPath:file});await new Promise(r=>a.server.listen(0,'127.0.0.1',r));return a}
  const fetchAPI=async(a,path,headers={},body)=>{const r=await fetch('http://127.0.0.1:'+a.server.address().port+path,{headers,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.status>=200&&r.status<300,await r.clone().text());return r.json()}
  active=await start(dbPath)
  const yard=active.db.prepare("SELECT m.yard_id FROM mandate_versions m JOIN onboarding_yards y ON y.yard_id=m.yard_id WHERE m.state='confirmed' AND y.owner_id='demo-owner' AND m.effective_to='2030-10-01'").get().yard_id
  const auth=await fetchAPI(active,'/api/demo/session',{'Content-Type':'application/json'},{identityId:'demo-owner'})
  const headers={Authorization:'Bearer '+auth.token,'X-Yard-Id':yard,'X-Role':'owner','Content-Type':'application/json'}
  const base=(await fetchAPI(active,'/api/mandate-intents',headers)).base;assert.ok(base)
  const draft=await fetchAPI(active,'/api/mandate-intents',headers,{action:'create',clientRequestId:'qa-restore-intent',baseDigest:base.digest,proposal:{kind:'terminate',effectiveDate:'2030-10-02',endDate:null,reason:'QA 旧库真实意向',items:[],handback:'QA 交还待核',unresolved:'QA 尚未决定'}})
  await fetchAPI(active,'/api/mandate-intents',headers,{action:'submit',clientRequestId:'qa-restore-submit',baseDigest:base.digest,id:draft.id,revision:draft.revision,version:draft.version,digest:draft.digest,acknowledged:true})
  const expected=await fetchAPI(active,'/api/mandate-intents',headers),rows=active.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
  const all=(db)=>rows.map(({name})=>[name,sha(JSON.stringify(db.prepare('SELECT * FROM "'+name+'"').all()))])
  const complete=all(active.db);assert.ok(active.db.prepare('SELECT count(*) n FROM mandate_intent_events').get().n>=2)
  const preview=async app=>enabled(async()=>{
   const row=app.db.prepare("SELECT l.attachment_id,l.yard_id FROM attachment_links l JOIN onboarding_yards y ON y.yard_id=l.yard_id WHERE y.owner_id='demo-owner' AND l.object_type='observation' LIMIT 1").get()
   assert.ok(row)
   const r=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/attachments/'+row.attachment_id+'/preview',{headers:{...headers,'X-Yard-Id':row.yard_id}})
   assert.equal(r.status,200)
   const b=Buffer.from(await r.arrayBuffer());assert.equal(sha(b),r.headers.get('x-preview-sha256'))
   return b
  })
  const thumbnail=supported?await preview(active):null
  const actualBackup=await createBackup(dbPath,join(dir,'new-schema-backup'))
  const actualRestore=restoreBackup(join(dir,'new-schema-backup'),join(dir,'new-schema-restored'),actualBackup.manifestSha256)
  copy=await start(join(actualRestore.directory,'database.sqlite'))
  if(supported)assert.deepEqual(await preview(copy),thumbnail)
  assert.deepEqual(all(copy.db),complete);assert.deepEqual(await fetchAPI(copy,'/api/mandate-intents',headers),expected);assert.deepEqual(all(active.db),complete)
 }finally{for(const a of [active,copy])if(a)await a.close();globalThis.Date=RealDate}
 console.log(JSON.stringify({id:'MI-MIG',state:'PASS',detail:'v0.6.2 原表与照片、备份恢复重迁移、旧程序拒开、损坏拒开'}))
 console.log(JSON.stringify({summary:{passed:1,failed:0,total:1}}))
}finally{rmSync(dir,{recursive:true,force:true})}
