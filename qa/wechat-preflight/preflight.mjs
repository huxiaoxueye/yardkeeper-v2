import {createHash,createHmac,randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {realpathSync} from 'node:fs'
import {basename,dirname} from 'node:path'
import {tmpdir} from 'node:os'

// Test-only extension of an EMPTY schema-10 fixture. No migration or live adapter.
const schema=`
CREATE TABLE pf_fixture(marker TEXT PRIMARY KEY CHECK(marker='synthetic-v1'));
INSERT INTO pf_fixture VALUES('synthetic-v1');
CREATE TABLE pf_codes(digest TEXT PRIMARY KEY,at INTEGER NOT NULL);
CREATE TABLE pf_bindings(subject TEXT PRIMARY KEY,identity_id TEXT UNIQUE NOT NULL REFERENCES identities(id));
CREATE TABLE pf_pre(hash TEXT PRIMARY KEY,subject TEXT NOT NULL,until_ms INTEGER NOT NULL);
CREATE TABLE pf_reservations(
 id TEXT PRIMARY KEY, yard TEXT NOT NULL REFERENCES yards(id),
 target TEXT UNIQUE NOT NULL REFERENCES identities(id), inviter TEXT NOT NULL REFERENCES identities(id),
 role TEXT NOT NULL CHECK(role IN ('owner','manager')), contact TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),CHECK(target<>inviter));
CREATE TABLE pf_invites(
 hash TEXT PRIMARY KEY,reservation TEXT NOT NULL REFERENCES pf_reservations(id),
 until_ms INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN('open','revoked','used')),
 challenge TEXT,pre_hash TEXT,challenge_until INTEGER);
CREATE TABLE pf_proofs(hash TEXT PRIMARY KEY,invite TEXT UNIQUE NOT NULL REFERENCES pf_invites(hash),at INTEGER NOT NULL);
CREATE TRIGGER pf_manager_off AFTER UPDATE OF active,expires_at ON memberships
WHEN old.role='manager' AND (new.active=0 OR new.expires_at IS NOT old.expires_at)
BEGIN
 UPDATE pf_invites SET state='revoked' WHERE state='open' AND reservation IN
 (SELECT id FROM pf_reservations WHERE inviter=old.identity_id AND yard=old.yard_id);
END;
CREATE TRIGGER pf_manager_deleted AFTER DELETE ON memberships WHEN old.role='manager'
BEGIN
 UPDATE pf_invites SET state='revoked' WHERE state='open' AND reservation IN
 (SELECT id FROM pf_reservations WHERE inviter=old.identity_id AND yard=old.yard_id);
END;
CREATE TRIGGER pf_fixed_target BEFORE UPDATE OF id,yard,target,inviter,role,contact ON pf_reservations
BEGIN SELECT RAISE(ABORT,'fixed reservation'); END;
CREATE TRIGGER pf_disable AFTER UPDATE OF enabled ON pf_reservations WHEN new.enabled=0
BEGIN UPDATE pf_invites SET state='revoked' WHERE reservation=new.id AND state='open'; END;
`
class Rejection extends Error{
 constructor(status,code){super(code);this.status=status}
}
function stop(status,code){throw new Rejection(status,code)}
const feedback={
 400:'请检查请求字段，身份和角色由服务端核对。',
 401:'请重新登录获取新的临时代码。',
 403:'当前资格或独立核验未通过，请联系指定负责人核对。',
 404:'入口或邀请不可用，请核实是否已撤回、使用或过期。',
 409:'请求已处理或正在核验，请重新核对状态。',
 413:'请求内容过长。',
 502:'临时代码交换失败，请重新登录。',
 503:'核验服务未就绪，未获得权限。'
}
const disabled=()=>stop(503,'WECHAT_NOT_CONFIGURED')
const random=()=>randomBytes(32).toString('base64url')
const sha=v=>createHash('sha256').update(v).digest('hex')
const synthetic=v=>typeof v==='string'&&/^syn-[A-Za-z0-9_-]{1,100}$/.test(v)
// This component accepts only a temporary test-process database with the exact expected core schema.
const FIXTURE_SCHEMA=10
function fixtureScope(db){
 if(!process.env.NODE_TEST_CONTEXT||!db)disabled()
 let file
 try{file=realpathSync(db.location('main'))}catch{disabled()}
 const parent=dirname(file)
 if(basename(file)!=='test.sqlite'||!basename(parent).startsWith('yk-synthetic-')||dirname(parent)!==realpathSync(tmpdir()))disabled()
 if(db.prepare("SELECT value FROM meta WHERE key='demo'").get()?.value!=='0'||
    db.prepare('SELECT max(version) v FROM schema_migrations').get().v!==FIXTURE_SCHEMA||
    db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().some((r,i)=>r.version!==i+1)||
    db.prepare('SELECT count(*) n FROM schema_migrations').get().n!==FIXTURE_SCHEMA||
    db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)disabled()
 if(db.prepare('SELECT id FROM identities').all().some(x=>!synthetic(x.id))||
    db.prepare('SELECT id FROM yards').all().some(x=>!synthetic(x.id)))disabled()
}
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE')
 try{const result=fn();db.exec('COMMIT');return result}
 catch(e){db.exec('ROLLBACK');throw e}
}
export function initializeEmptyFixture(db){
 fixtureScope(db)
 tx(db,()=>{
  if(db.prepare('SELECT 1 FROM identities UNION ALL SELECT 1 FROM yards LIMIT 1').get())disabled()
  db.exec(schema)
 })
}
function exact(body,keys){
 if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).length!==keys.length||
    !keys.every(k=>Object.hasOwn(body,k)&&typeof body[k]==='string'&&body[k].length>0&&body[k].length<=256))
  stop(400,'INVALID_FIELDS')
}
const bearer=req=>{
 const match=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization??'')
 if(!match)stop(401,'LOGIN_REQUIRED')
 return match[1]
}
export function createPreflight({db,mode,appId,key,transport,verifyContact,clock=Date.now}={}){
 function ready(){
  if(mode!=='isolated-synthetic'||!synthetic(appId)||!Buffer.isBuffer(key)||key.length!==32||
    typeof transport!=='function'||typeof verifyContact!=='function'||!db)disabled()
  fixtureScope(db)
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pf_fixture'").get()||
     !db.prepare("SELECT 1 FROM pf_fixture WHERE marker='synthetic-v1'").get()||
     db.prepare("SELECT value FROM meta WHERE key='demo'").get()?.value!=='0'||
     db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)disabled()
 }
 const mac=(kind,value)=>createHmac('sha256',key).update(JSON.stringify([appId,kind,value])).digest('hex')
 const at=t=>new Date(t).toISOString()
 const active=(id,t,yard,role)=>db.prepare(`SELECT 1 FROM memberships WHERE identity_id=? AND active=1
   AND (expires_at IS NULL OR expires_at>?) AND (? IS NULL OR (yard_id=? AND role=?))`)
  .get(id,at(t),yard??null,yard??null,role??null)
 // Server-only fixture provisioning. Never exposed as HTTP registration.
 function provision({id,yard,inviter,target,role,contact}){
  ready()
  if(![id,yard,inviter,target,contact].every(synthetic)||target===inviter||!['owner','manager'].includes(role))stop(400,'INVALID_RESERVATION')
  db.prepare('INSERT INTO pf_reservations(id,yard,inviter,target,role,contact) VALUES(?,?,?,?,?,?)')
   .run(id,yard,inviter,target,role,mac('contact',contact))
 }
 function seedBinding(identity,openid){
  ready()
  if(!synthetic(identity)||!synthetic(openid))disabled()
  db.prepare('INSERT INTO pf_bindings VALUES(?,?)').run(mac('subject',openid),identity)
 }
 function authorize(r,t){
  if(!r||!r.enabled||![r.yard,r.inviter,r.target].every(synthetic)||!active(r.inviter,t,r.yard,'manager')||
     db.prepare('SELECT 1 FROM memberships WHERE identity_id=?').get(r.target)||
     db.prepare('SELECT 1 FROM pf_bindings WHERE identity_id=?').get(r.target))stop(403,'INVITATION_DENIED')
 }
 function actor(req,t){
  const id=db.prepare('SELECT identity_id FROM sessions WHERE token_hash=? AND expires_at>?').get(sha(bearer(req)),at(t))?.identity_id
  if(!synthetic(id)||!db.prepare('SELECT 1 FROM pf_bindings WHERE identity_id=?').get(id))stop(401,'LOGIN_REQUIRED')
  return id
 }
 function session(id,t){
  if(!synthetic(id)||!active(id,t))stop(403,'NO_ACTIVE_MEMBERSHIP')
  const token=random(),expiresAt=at(t+900000)
  db.prepare('INSERT INTO sessions(token_hash,identity_id,expires_at) VALUES(?,?,?)').run(sha(token),id,expiresAt)
  return {token,expiresAt}
 }
 async function login({code}){
  if(!synthetic(code))stop(400,'INVALID_SYNTHETIC_CODE')
  // Commit the attempt before awaiting the injected exchange, even on failure.
  if(!db.prepare('INSERT OR IGNORE INTO pf_codes VALUES(?,?)').run(mac('code',code),clock()).changes)
   stop(409,'NEW_LOGIN_CODE_REQUIRED')
  let data,timer
  try{
   const signal=AbortSignal.timeout(2000)
   data=await Promise.race([transport({appId,code,signal}),new Promise((_,reject)=>{timer=setTimeout(reject,2000)})])
  }catch{stop(502,'EXCHANGE_FAILED')}finally{clearTimeout(timer)}
  if(!data||data.ok!==true||!synthetic(data.openid)||data.appId!==appId)stop(401,'LOGIN_REJECTED')
  ready()
  return tx(db,()=>{
   const t=clock(),subject=mac('subject',data.openid)
   const id=db.prepare('SELECT identity_id FROM pf_bindings WHERE subject=?').get(subject)?.identity_id
   if(id)return session(id,t)
   const preToken=random(),expiresMs=t+300000
   db.prepare('INSERT INTO pf_pre VALUES(?,?,?)').run(mac('pre',preToken),subject,expiresMs)
   return {preToken,expiresMs}
  })
 }
 function command(route,req,b){
  return tx(db,()=>{
   const t=clock()
   if(route==='invite'){
    const id=actor(req,t),r=db.prepare('SELECT * FROM pf_reservations WHERE id=? AND inviter=?').get(b.reservationId,id)
    authorize(r,t)
    const invite=random(),expiresMs=t+600000
    db.prepare("UPDATE pf_invites SET state='revoked' WHERE reservation=? AND state='open'").run(r.id)
    db.prepare("INSERT INTO pf_invites(hash,reservation,until_ms,state) VALUES(?,?,?,'open')").run(mac('invite',invite),r.id,expiresMs)
    return {invite,expiresMs}
   }
   const hash=mac('invite',b.invite)
   const r=db.prepare(`SELECT r.*,i.challenge,i.challenge_until,i.pre_hash,i.until_ms FROM pf_invites i
    JOIN pf_reservations r ON r.id=i.reservation WHERE i.hash=? AND i.state='open' AND i.until_ms>?`).get(hash,t)
   if(!r)stop(404,'INVITE_UNAVAILABLE')
   authorize(r,t)
   if(route==='revoke'){
    if(actor(req,t)!==r.inviter)stop(403,'INVITATION_DENIED')
    db.prepare("UPDATE pf_invites SET state='revoked' WHERE hash=?").run(hash)
    return {revoked:true}
   }
   const pre=mac('pre',bearer(req))
   const login=db.prepare('SELECT subject,until_ms FROM pf_pre WHERE hash=? AND until_ms>?').get(pre,t)
   if(!login)stop(401,'NEW_LOGIN_REQUIRED')
   if(route==='challenge'){
    if(r.challenge_until>t&&r.pre_hash!==pre)stop(409,'CHALLENGE_PENDING')
    const challenge=random(),expiresMs=Math.min(login.until_ms,r.until_ms,t+120000)
    db.prepare('UPDATE pf_invites SET challenge=?,pre_hash=?,challenge_until=? WHERE hash=?')
     .run(mac('challenge',challenge),pre,expiresMs,hash)
    return {challenge,expiresMs}
   }
   if(r.pre_hash!==pre||r.challenge!==mac('challenge',b.challenge)||r.challenge_until<=t)stop(403,'CHALLENGE_INVALID')
   // Synchronous local receipt lookup only. No network inside transaction.
   let proof
   try{proof=verifyContact(b.opaqueProof)}catch{stop(503,'VERIFICATION_UNAVAILABLE')}
   const now=clock()
   if(!proof||proof.verified!==true||!synthetic(proof.contact)||!synthetic(proof.id)||
      proof.subject!==login.subject||proof.challenge!==b.challenge||proof.reservationId!==r.id||
      mac('contact',proof.contact)!==r.contact||!Number.isSafeInteger(proof.expiresMs)||
      proof.expiresMs<=now||proof.expiresMs>now+300000||r.challenge_until<=now)stop(403,'PROOF_REJECTED')
   authorize(r,now)
   if(!db.prepare('INSERT OR IGNORE INTO pf_proofs VALUES(?,?,?)').run(mac('proof',proof.id),hash,now).changes)
    stop(409,'PROOF_ALREADY_USED')
   db.prepare('INSERT INTO pf_bindings VALUES(?,?)').run(login.subject,r.target)
   db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run(r.target,r.yard,r.role)
   db.prepare("UPDATE pf_invites SET state='used' WHERE hash=?").run(hash)
   db.prepare('DELETE FROM pf_pre WHERE subject=?').run(login.subject)
   return session(r.target,now)
  })
 }
 // Trusted verifier lookup. Never return this server-side association to the client.
 function verificationContext(challenge){
  ready()
  const row=db.prepare(`SELECT p.subject,i.reservation AS reservationId FROM pf_invites i
    JOIN pf_pre p ON p.hash=i.pre_hash WHERE i.challenge=? AND i.challenge_until>? AND i.state='open'`)
   .get(mac('challenge',challenge),clock())
  if(!row)stop(403,'CHALLENGE_INVALID')
  return {...row,challenge}
 }
 const fields=new Map([['session',['code']],['invite',['reservationId']],['revoke',['invite']],
  ['challenge',['invite']],['claim',['invite','challenge','opaqueProof']]])
 const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
  const send=(status,body)=>{
   res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
   res.end(JSON.stringify({...body,synthetic:true}))
  }
  try{
   ready()
   if(req.socket.localAddress!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1')disabled()
   const route=/^\/api\/wechat\/([a-z]+)$/.exec(req.url)?.[1]
   if(req.method!=='POST'||!fields.has(route))stop(404,'ROUTE_UNAVAILABLE')
   if(req.headers['x-role']!==undefined||req.headers['x-yard-id']!==undefined||
      req.headers['content-type']!=='application/json')stop(400,'INVALID_CONTEXT')
   let raw=''
   for await(const chunk of req){raw+=chunk;if(raw.length>4096)stop(413,'BODY_TOO_LARGE')}
   let body
   try{body=JSON.parse(raw)}catch{stop(400,'INVALID_JSON')}
   exact(body,fields.get(route))
   send(201,route==='session'?await login(body):command(route,req,body))
  }catch(e){
   req.resume()
   const status=e instanceof Rejection?e.status:503
   send(status,{error:{code:e instanceof Rejection?e.message:'PREFLIGHT_UNAVAILABLE',message:feedback[status]}})
  }
 })
 // Only ephemeral IPv4 loopback listening is permitted through this test component.
 const listen=server.listen.bind(server)
 server.listen=(port,host,...rest)=>{
  if(port!==0||host!=='127.0.0.1')disabled()
  return listen(port,host,...rest)
 }
 return {server,provision,seedBinding,verificationContext}
}
