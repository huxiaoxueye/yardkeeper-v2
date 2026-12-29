import {DatabaseSync,backup as sqliteBackup} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {mkdirSync,lstatSync,openSync,closeSync,readSync,readFileSync,writeFileSync,copyFileSync,constants} from 'node:fs'
import {resolve,join,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
const VERSION=1, DB='database.sqlite',MANIFEST='manifest.json'
const sha=x=>createHash('sha256').update(x).digest('hex')
const quote=s=>'"'+s.replaceAll('"','""')+'"'
const hex64=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const error=m=>{throw Error(m)}
function regular(path){const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink())error('Expected regular, non-symlink file.');return s}
function dir(path){const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink())error('Expected non-symlink backup directory.')}
function newDir(path){try{lstatSync(path);error('Destination already exists; never overwrite an existing directory.')}catch(e){if(e.code!=='ENOENT')throw e}
 const parent=dirname(path);dir(parent);mkdirSync(path,{mode:0o700})}
function hashFile(path){const s=regular(path),fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW),h=createHash('sha256'),chunk=Buffer.allocUnsafe(1024*1024);let total=0
 try{for(;;){const n=readSync(fd,chunk,0,chunk.length,null);if(!n)break;h.update(chunk.subarray(0,n));total+=n}}finally{closeSync(fd)}
 if(total!==s.size)error('File length changed during hashing.')
 return {bytes:total,sha256:h.digest('hex')}
}
function typed(v){if(v===null)return ['null'];if(typeof v==='bigint')return ['int',v.toString()];if(typeof v==='number')return ['real',Object.is(v,-0)?'-0':String(v)];if(typeof v==='string')return ['text',v];if(v instanceof Uint8Array)return ['blob',v.byteLength,sha(v)];error('Unsupported database value.')}
function scanTables(db){
 const tables=db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
 const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
 const out=[]
 for(const t of tables){
  const info=db.prepare('PRAGMA table_info('+quote(t.name)+')').all(),cols=info.map(x=>x.name)
  if(!cols.length)error('Table schema unavailable.')
  // All values are encoded with explicit SQLite-compatible types; sort by all columns
  // rather than relying on rowid, PK layout, or insertion order.
  const sql='SELECT '+cols.map(quote).join(',')+' FROM '+quote(t.name)+' ORDER BY '+cols.map(c=>quote(c)+' COLLATE BINARY').join(',')
  const st=db.prepare(sql);st.setReadBigInts(true)
  const h=createHash('sha256');let rowCount=0
  h.update(JSON.stringify(cols)+'\n')
  for(const row of st.iterate()){h.update(JSON.stringify(cols.map(c=>typed(row[c])))+'\n');rowCount++}
  out.push({name:t.name,rowCount,sha256:h.digest('hex')})
 }
 return {schemaSha256:sha(JSON.stringify(schema)),tables:out}
}
function scanAttachments(db){
 const names=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(x=>x.name))
 if(!names.has('attachments')||!names.has('attachment_originals'))error('Attachment schema missing; this backup format requires the integrated attachment store.')
 const refs=[]
 const query=db.prepare('SELECT a.yard_id,a.id,a.original_sha256,a.bytes,o.data FROM attachments a LEFT JOIN attachment_originals o ON o.storage_key=a.storage_key ORDER BY a.yard_id,a.id')
 for(const row of query.iterate()){
  if(!(row.data instanceof Uint8Array)||!Number.isSafeInteger(row.bytes)||row.bytes<=0||row.bytes!==row.data.byteLength||!hex64(row.original_sha256)||sha(row.data)!==row.original_sha256)error('Attachment original bytes or digest mismatch.')
  refs.push({yardId:row.yard_id,id:row.id,bytes:row.bytes,sha256:row.original_sha256})
 }
 const n=db.prepare('SELECT count(*) AS n FROM attachment_originals').get().n
 if(n!==refs.length)error('Missing or unreferenced attachment originals.')
 return refs
}
function inspectSnapshot(file){
 regular(file)
 const db=new DatabaseSync(file,{readOnly:true});try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA query_only=ON;')
  const integrity=db.prepare('PRAGMA integrity_check').all()
  if(integrity.length!==1||Object.values(integrity[0])[0]!=='ok')error('SQLite integrity check failed.')
  if(db.prepare('PRAGMA foreign_key_check').all().length)error('SQLite foreign key check failed.')
  const core=db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all()
  if(!core.length||core.some((r,i)=>r.version!==i+1||!hex64(r.checksum)))error('Unexpected schema migration sequence.')
  if(!db.prepare("SELECT 1 FROM meta WHERE key='demo'").get())error('Database mode marker missing.')
  return {core,...scanTables(db),attachments:scanAttachments(db)}
 }finally{db.close()}
}
function same(a,b){return JSON.stringify(a)===JSON.stringify(b)}
function parseManifest(file,expected){
 if(!hex64(expected))error('Supply the trusted backup manifest SHA-256 returned at creation; unsigned manifest alone is not authenticity.')
 const s=regular(file);if(s.size>64*1024*1024)error('Manifest too large.')
 const bytes=readFileSync(file);if(sha(bytes)!==expected)error('Trusted manifest digest mismatch.')
 let m;try{m=JSON.parse(bytes.toString('utf8'))}catch{error('Invalid manifest JSON.')}
 if(!m||m.format!=='yardkeeper-consistent-sqlite-backup'||m.version!==VERSION||m.database?.name!==DB||!hex64(m.database.sha256)||!Number.isSafeInteger(m.database.bytes)||m.database.bytes<1||
 !m.inspect||!Array.isArray(m.inspect.tables)||!Array.isArray(m.inspect.attachments)||!Array.isArray(m.inspect.core)||!hex64(m.inspect.schemaSha256))error('Invalid manifest structure.')
 return m
}
export async function createBackup(sourcePath,destination){
 const source=resolve(sourcePath),dest=resolve(destination)
 regular(source)
 // A consistent SQLite online snapshot includes attached original BLOB bytes in the same DB.
 // No source overwrite; destination must not exist.
 newDir(dest)
 const file=join(dest,DB),db=new DatabaseSync(source,{readOnly:true})
 try{await sqliteBackup(db,file)}finally{db.close()}
 const inspected=inspectSnapshot(file),database={name:DB,...hashFile(file)}
 const manifest={format:'yardkeeper-consistent-sqlite-backup',version:VERSION,createdAt:new Date().toISOString(),database,inspect:inspected}
 const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n')
 writeFileSync(join(dest,MANIFEST),bytes,{flag:'wx',mode:0o600})
 return {directory:dest,manifestSha256:sha(bytes),databaseSha256:database.sha256,tableCount:inspected.tables.length,attachmentCount:inspected.attachments.length}
}
export function verifyBackup(backupDirectory,manifestSha256){
 const src=resolve(backupDirectory);dir(src)
 const manifest=parseManifest(join(src,MANIFEST),manifestSha256),file=join(src,DB)
 const digest=hashFile(file)
 if(digest.bytes!==manifest.database.bytes||digest.sha256!==manifest.database.sha256)error('Database backup digest mismatch.')
 const live=inspectSnapshot(file);if(!same(live,manifest.inspect))error('Database rows, schema, or attachment manifest differs.')
 return {manifest,file}
}
export function restoreBackup(backupDirectory,destination,manifestSha256){
 const verified=verifyBackup(backupDirectory,manifestSha256),dest=resolve(destination)
 // Validate before creating destination; old databases and directories are never replaced.
 newDir(dest)
 const out=join(dest,DB)
 copyFileSync(verified.file,out,constants.COPYFILE_EXCL)
 const h=hashFile(out)
 if(h.bytes!==verified.manifest.database.bytes||h.sha256!==verified.manifest.database.sha256||!same(inspectSnapshot(out),verified.manifest.inspect))error('Restored database integrity verification failed.')
 const receipt={format:VERSION,restoredAt:new Date().toISOString(),manifestSha256,databaseSha256:h.sha256,tableCount:verified.manifest.inspect.tables.length,attachmentCount:verified.manifest.inspect.attachments.length}
 writeFileSync(join(dest,'RESTORE-VERIFIED.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600})
 return {directory:dest,...receipt}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  const [action,src,dest,digest]=process.argv.slice(2)
  if(action==='create'&&src&&dest&&!digest)console.log(JSON.stringify(await createBackup(src,dest)))
  else if(action==='restore'&&src&&dest&&digest)console.log(JSON.stringify(restoreBackup(src,dest,digest)))
  else if(action==='verify'&&src&&dest&&!digest){const r=verifyBackup(src,dest);console.log(JSON.stringify({ok:true,databaseSha256:r.manifest.database.sha256,attachmentCount:r.manifest.inspect.attachments.length}))}
  else error('Usage: backup.mjs create SOURCE_DB NEW_DIR | verify BACKUP_DIR TRUSTED_MANIFEST_SHA | restore BACKUP_DIR NEW_DIR TRUSTED_MANIFEST_SHA')
 }catch(e){console.error(String(e.message));process.exitCode=1}
}
