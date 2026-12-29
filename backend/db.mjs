import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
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
    tx(db,()=>{
      const mode=db.prepare('SELECT value FROM meta WHERE key=?').get('demo')
      const expected=demo?'1':'0'
      if(mode && mode.value!==expected) throw new Error('Database/demo mode mismatch. Use separate data files.')
      if(!mode) {
        db.prepare('INSERT INTO meta VALUES (?,?)').run('demo',expected)
        if(demo) seed(db)
      }
    })
    return db
  } catch(e){db.close();throw e}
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
