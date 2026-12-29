import {intentSQL,intentChecksum,verifyIntents} from './intent-schema.mjs'
import {applyEvidence,verifyEvidence,EVIDENCE_CHECKSUM} from './handover-evidence.mjs'
import {CUSTODY_CHECKSUM,applyCustodyMigration,verifyCustodyMigration} from './custody.mjs'
import {ISSUE_RESOLUTION_CHECKSUM,applyIssueResolutionMigration,verifyIssueResolutionMigration} from './issue-resolution.mjs'
import {REPORT_SCHEMA_CHECKSUM,applyReportMigration,verifyReportMigration} from './report.mjs'
import {WORKORDER_SCHEMA_CHECKSUM,applyWorkorderMigration,verifyWorkorderMigration} from './workorder-http.mjs'
import {OBSERVATION_SCHEMA_CHECKSUM,applyObservationMigration,verifyObservationMigration} from './observation.mjs'
import {PLANNING_SCHEMA_CHECKSUM,applyPlanningMigration,verifyPlanningMigration} from './planning.mjs'
import {ONBOARDING_SCHEMA_CHECKSUM,applyOnboardingMigration,verifyOnboardingMigration} from './onboarding.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const code = () => randomBytes(15).toString('base64url')
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try { const out=fn(); db.exec('COMMIT'); return out }
  catch (err) { db.exec('ROLLBACK'); throw err }
}
export function openDb(path, demo) {
  if(path!==':memory:') mkdirSync(dirname(path),{recursive:true,mode:0o700})
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
    // Check schema versions before any writes; unsupported databases must fail closed.
    const hasMigrations=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()
    if(hasMigrations) checkMigrations(db)
    tx(db,()=>{
      db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identities (id TEXT PRIMARY KEY,name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS yards (id TEXT PRIMARY KEY,name TEXT NOT NULL,public_enabled INTEGER NOT NULL DEFAULT 0 CHECK(public_enabled IN (0,1)));
      CREATE TABLE IF NOT EXISTS memberships (
        identity_id TEXT NOT NULL REFERENCES identities(id),
        yard_id TEXT NOT NULL REFERENCES yards(id),
        role TEXT NOT NULL CHECK(role IN ('owner','manager')),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        expires_at TEXT,
        PRIMARY KEY(identity_id,yard_id,role)
      );
      CREATE TABLE IF NOT EXISTS points (
        id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),
        name TEXT NOT NULL,type TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'not-recorded',
        UNIQUE(yard_id,id)
      );
      CREATE TABLE IF NOT EXISTS scan_codes (
        code TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),
        point_id TEXT,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_yard_code ON scan_codes(yard_id) WHERE point_id IS NULL AND active=1;
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_point_code ON scan_codes(point_id) WHERE point_id IS NOT NULL AND active=1;
      CREATE TABLE IF NOT EXISTS public_intros (
        code TEXT PRIMARY KEY REFERENCES scan_codes(code),
        title TEXT NOT NULL,summary TEXT NOT NULL,published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1))
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,identity_id TEXT NOT NULL REFERENCES identities(id),
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),
        created_by TEXT NOT NULL REFERENCES identities(id),point_id TEXT,
        title TEXT NOT NULL,description TEXT NOT NULL,
        client_request_id TEXT NOT NULL,desired_date TEXT,
        status TEXT NOT NULL DEFAULT 'awaiting-reply' CHECK(status IN ('awaiting-reply','withdrawn')),
        created_at TEXT NOT NULL,
        UNIQUE(yard_id,created_by,client_request_id),
        FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
      );
      CREATE TABLE IF NOT EXISTS contact_messages (
        id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),
        created_by TEXT NOT NULL REFERENCES identities(id),
        body TEXT NOT NULL,client_request_id TEXT NOT NULL,created_at TEXT NOT NULL,
        UNIQUE(yard_id,created_by,client_request_id)
      );
    `)
      const mode=db.prepare('SELECT value FROM meta WHERE key=?').get('demo')
      const expected=demo?'1':'0'
      if(mode && mode.value!==expected) throw new Error('Database/demo mode mismatch. Use separate data files.')
      if(!mode) {
        db.prepare('INSERT INTO meta VALUES (?,?)').run('demo',expected)
        if(demo) seed(db)
      }
      migrate(db,demo)
    })
    return db
  } catch(e){db.close();throw e}
}
const LIFE_SQL=`
ALTER TABLE requests RENAME TO requests_v1;
CREATE TABLE requests (
  id TEXT PRIMARY KEY,yard_id TEXT NOT NULL REFERENCES yards(id),created_by TEXT NOT NULL REFERENCES identities(id),
  point_id TEXT,title TEXT NOT NULL,description TEXT NOT NULL,client_request_id TEXT NOT NULL,desired_date TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting-reply' CHECK(status IN ('awaiting-reply','withdrawn','accepted','reschedule-proposed','declined')),
  created_at TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  assigned_manager_id TEXT REFERENCES identities(id),reply_due_at TEXT,scheduled_date TEXT,proposal_date TEXT,reply_text TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(yard_id,id),UNIQUE(yard_id,created_by,client_request_id),
  CHECK((status='accepted' AND scheduled_date IS NOT NULL AND proposal_date IS NULL) OR
    (status='reschedule-proposed' AND proposal_date IS NOT NULL) OR
    (status IN ('awaiting-reply','withdrawn','declined') AND scheduled_date IS NULL AND proposal_date IS NULL)),
  FOREIGN KEY(yard_id,point_id) REFERENCES points(yard_id,id)
);
CREATE TABLE request_events(
  id TEXT PRIMARY KEY,yard_id TEXT NOT NULL,request_id TEXT NOT NULL,
  event_kind TEXT NOT NULL,actor_id TEXT REFERENCES identities(id),role TEXT NOT NULL,
  at TEXT NOT NULL,prev_version INTEGER NOT NULL,next_version INTEGER NOT NULL,reason TEXT,from_date TEXT,to_date TEXT,
  UNIQUE(request_id,next_version),FOREIGN KEY(yard_id,request_id) REFERENCES requests(yard_id,id)
);
CREATE TABLE request_responses(
  id TEXT PRIMARY KEY,yard_id TEXT NOT NULL,request_id TEXT NOT NULL,manager_id TEXT NOT NULL REFERENCES identities(id),
  action TEXT NOT NULL,proposal_date TEXT,text TEXT,created_at TEXT NOT NULL,version INTEGER NOT NULL,
  FOREIGN KEY(yard_id,request_id) REFERENCES requests(yard_id,id)
);
CREATE TABLE request_handoffs(
  id TEXT PRIMARY KEY,yard_id TEXT NOT NULL,request_id TEXT NOT NULL,from_manager_id TEXT NOT NULL REFERENCES identities(id),
  to_manager_id TEXT NOT NULL REFERENCES identities(id),created_at TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','accepted','cancelled')),
  accepted_at TEXT,reason TEXT,UNIQUE(yard_id,id),CHECK(from_manager_id<>to_manager_id),
  FOREIGN KEY(yard_id,request_id) REFERENCES requests(yard_id,id)
);
CREATE UNIQUE INDEX one_pending_request_handoff ON request_handoffs(request_id) WHERE status='pending';
CREATE TABLE request_schedules(
  yard_id TEXT NOT NULL,request_id TEXT PRIMARY KEY,manager_id TEXT NOT NULL REFERENCES identities(id),
  scheduled_date TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL,
  FOREIGN KEY(yard_id,request_id) REFERENCES requests(yard_id,id)
);
CREATE TABLE command_receipts(
  yard_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,
  command TEXT NOT NULL,key TEXT NOT NULL,canonical_body_digest TEXT NOT NULL,
  request_id TEXT NOT NULL,response_json TEXT NOT NULL,created_at TEXT NOT NULL,
  PRIMARY KEY(yard_id,actor_id,role,command,key),FOREIGN KEY(yard_id,request_id) REFERENCES requests(yard_id,id)
);
`
const sha=s=>createHash('sha256').update(s).digest('hex')
const checks=[null,sha('yardkeeper-v2-v0.1.0-baseline'),sha(LIFE_SQL),ONBOARDING_SCHEMA_CHECKSUM,PLANNING_SCHEMA_CHECKSUM,OBSERVATION_SCHEMA_CHECKSUM,WORKORDER_SCHEMA_CHECKSUM,REPORT_SCHEMA_CHECKSUM,ISSUE_RESOLUTION_CHECKSUM,CUSTODY_CHECKSUM,EVIDENCE_CHECKSUM,intentChecksum]
function checkMigrations(db) {
  const rows=db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all()
  if(rows.some((r,i)=>r.version!==i+1||r.checksum!==checks[r.version])||rows.length>11)
    throw new Error('Unsupported or inconsistent schema migration. Do not overwrite existing data.')
  if(rows.length>=3)verifyOnboardingMigration(db)
  if(rows.length>=4)verifyPlanningMigration(db)
  if(rows.length>=5)verifyObservationMigration(db)
  if(rows.length>=6)verifyWorkorderMigration(db)
  if(rows.length>=7)verifyReportMigration(db)
  if(rows.length>=8)verifyIssueResolutionMigration(db)
  if(rows.length>=9)verifyCustodyMigration(db)
  if(rows.length>=10)verifyEvidence(db)
  if(rows.length>=11)verifyIntents(db)
  return rows.length
}
export function managerCandidates(db,yardId,exclude=null,at=new Date().toISOString()) {
  // Prefer a dedicated manager, then stable identity ID. Never assign the requester.
  return db.prepare(`SELECT i.id,i.name FROM memberships m JOIN identities i ON i.id=m.identity_id
    WHERE m.yard_id=? AND m.role='manager' AND m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?)
    AND (? IS NULL OR m.identity_id<>?)
    ORDER BY EXISTS(SELECT 1 FROM memberships om WHERE om.yard_id=m.yard_id AND om.identity_id=m.identity_id
                      AND om.role='owner' AND om.active=1 AND (om.expires_at IS NULL OR om.expires_at>?)),i.id`)
    .all(yardId,at,exclude,exclude,at)
}
export const replyDeadline=at=>new Date(new Date(at).getTime()+24*3600*1000).toISOString()
function migrate(db,demo) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL,checksum TEXT NOT NULL)')
  const n=checkMigrations(db)
  const at=new Date().toISOString()
  const log=db.prepare('INSERT INTO schema_migrations VALUES (?,?,?)')
  if(n===0)log.run(1,at,checks[1])
  if(n<=1) {
    db.exec(LIFE_SQL)
    const old=db.prepare('SELECT * FROM requests_v1 ORDER BY id').all()
    const insert=db.prepare('INSERT INTO requests(id,yard_id,created_by,point_id,title,description,client_request_id,desired_date,status,created_at,assigned_manager_id,reply_due_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    for(const r of old) {
      const candidate=r.status==='awaiting-reply'?managerCandidates(db,r.yard_id,r.created_by,at)[0]:null
      insert.run(r.id,r.yard_id,r.created_by,r.point_id,r.title,r.description,r.client_request_id,r.desired_date,r.status,r.created_at,candidate?.id??null,candidate?replyDeadline(at):null,at)
      db.prepare('INSERT INTO request_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),r.yard_id,r.id,'migrated',null,'system',at,0,1,'保留历史原状态；待回复项从升级时起安排现有有效责任人，非原历史承诺。',null,null)
    }
    db.exec('DROP TABLE requests_v1')
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Migration foreign key check failed.')
    log.run(2,at,checks[2])
  }
  if(n<=2){applyOnboardingMigration(db,{demo});log.run(3,at,checks[3])}
  if(n<=3){applyPlanningMigration(db);log.run(4,at,checks[4])}
  if(n<=4){applyObservationMigration(db);log.run(5,at,checks[5])}
  if(n<=5){applyWorkorderMigration(db);log.run(6,at,checks[6])}
  if(n<=6){applyReportMigration(db);log.run(7,at,checks[7])}
  if(n<=7){applyIssueResolutionMigration(db);log.run(8,at,checks[8])}
  if(n<=8){applyCustodyMigration(db);log.run(9,at,checks[9])}
  if(n<=9){applyEvidence(db);log.run(10,at,checks[10])}
  if(n<=10){db.exec(intentSQL);verifyIntents(db);log.run(11,at,checks[11])}
}
function seed(db) {
  const ins=db.prepare('INSERT INTO identities VALUES (?,?)')
  for(const row of [['demo-owner','演示业主甲'],['demo-manager','演示管家'],['demo-dual','演示兼任人员'],['demo-visitor','演示访客'],['demo-owner-other','演示业主乙'],['demo-owner-third','演示业主丙']]) ins.run(...row)
  db.prepare('INSERT INTO yards(id,name) VALUES (?,?)').run('yard-a','示范院甲')
  db.prepare('INSERT INTO yards(id,name) VALUES (?,?)').run('yard-b','示范院乙')
  const member=db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)')
  for(const row of [['demo-owner','yard-a','owner'],['demo-manager','yard-a','manager'],['demo-manager','yard-b','manager'],['demo-dual','yard-a','owner'],['demo-dual','yard-a','manager'],['demo-owner-other','yard-b','owner'],['demo-owner-third','yard-a','owner']]) member.run(...row)
  const pt=db.prepare('INSERT INTO points(id,yard_id,name,type) VALUES(?,?,?,?)')
  for(const row of [['point-a1','yard-a','甲院花架','garden'],['point-a2','yard-a','甲院门窗','building'],['point-b1','yard-b','乙院排水口','drainage']]) pt.run(...row)
  const sc=db.prepare('INSERT INTO scan_codes(code,yard_id,point_id,active) VALUES (?,?,?,?)')
  for(const [yardId,pointId,active] of [['yard-a',null,1],['yard-a','point-a1',1],['yard-a','point-a2',1],['yard-b',null,1],['yard-b','point-b1',1],['yard-a','point-a2',0]]) sc.run(code(),yardId,pointId,active)
  // Explicitly publish just two synthetic demonstration introductions. New yards remain closed by default.
  db.prepare('UPDATE yards SET public_enabled=1 WHERE id=?').run('yard-a')
  const intro=db.prepare('INSERT INTO public_intros VALUES (?,?,?,1)')
  const yardCode=db.prepare('SELECT code FROM scan_codes WHERE yard_id=? AND point_id IS NULL AND active=1').get('yard-a').code
  const pointCode=db.prepare('SELECT code FROM scan_codes WHERE point_id=? AND active=1').get('point-a1').code
  intro.run(yardCode,'演示花园','欢迎来访，请沿步道参观。')
  intro.run(pointCode,'观赏花架','这是一处用于演示的花园景物。')
}
