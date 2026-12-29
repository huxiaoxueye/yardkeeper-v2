import {createHash} from 'node:crypto'
const statements=[
`CREATE TABLE mandate_intents(
 yard_id TEXT NOT NULL,id TEXT NOT NULL,mandate_id TEXT NOT NULL,handover_id TEXT NOT NULL,
 owner_id TEXT NOT NULL REFERENCES identities(id),manager_id TEXT NOT NULL REFERENCES identities(id),
 author_role TEXT NOT NULL CHECK(author_role IN ('owner','manager')),
 kind TEXT NOT NULL CHECK(kind IN ('change','renew','terminate')),
 state TEXT NOT NULL CHECK(state IN ('draft','submitted','returned','reviewed','withdrawn','closed')),
 version INTEGER NOT NULL CHECK(version>0),revision INTEGER NOT NULL CHECK(revision>0),
 PRIMARY KEY(yard_id,id),CHECK(owner_id<>manager_id),
 FOREIGN KEY(yard_id,mandate_id) REFERENCES mandate_versions(yard_id,id),
 FOREIGN KEY(yard_id,handover_id) REFERENCES handover_versions(yard_id,id)
)`,
`CREATE TABLE mandate_intent_revisions(
 yard_id TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,content TEXT NOT NULL CHECK(json_valid(content)),
 digest TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(yard_id,id,revision),
 FOREIGN KEY(yard_id,id) REFERENCES mandate_intents(yard_id,id)
)`,
`CREATE TABLE mandate_intent_events(
 yard_id TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,version INTEGER NOT NULL,
 actor TEXT NOT NULL REFERENCES identities(id),role TEXT NOT NULL,action TEXT NOT NULL,
 request_key TEXT NOT NULL,request_digest TEXT NOT NULL,receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 PRIMARY KEY(yard_id,id,version),UNIQUE(yard_id,actor,role,action,request_key),
 FOREIGN KEY(yard_id,id,revision) REFERENCES mandate_intent_revisions(yard_id,id,revision)
)`]
for(const table of ['mandate_intent_revisions','mandate_intent_events']){
 for(const op of ['UPDATE','DELETE'])statements.push(`CREATE TRIGGER ${table}_no_${op} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'immutable intent record'); END`)
}
export const intentSQL=statements.join(';\n')+';'
export const intentChecksum=createHash('sha256').update(intentSQL).digest('hex')
export function verifyIntents(db){
 const lookup=db.prepare('SELECT sql FROM sqlite_master WHERE name=?')
 for(const sql of statements)if(lookup.get(sql.split(/[( ]/)[2])?.sql!==sql)throw Error('Invalid intent schema')
 if(db.prepare('PRAGMA foreign_key_check').get())throw Error('Invalid database references')
}
