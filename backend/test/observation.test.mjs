import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../server.mjs'
import {crc32,checkAttachmentIntegrity} from '../attachments.mjs'
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const future=n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const ok=(r,status=201)=>{assert.equal(r.s,status,JSON.stringify(r.b));return r.b}
const chunk=(type,body)=>{const t=Buffer.from(type),b=Buffer.concat([t,body]),l=Buffer.alloc(4),crc=Buffer.alloc(4);l.writeUInt32BE(body.length);crc.writeUInt32BE(crc32(b));return Buffer.concat([l,b,crc])}
const hdr=Buffer.alloc(13);hdr.writeUInt32BE(1);hdr.writeUInt32BE(1,4);hdr[8]=8;hdr[9]=6
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))])
const sha=b=>createHash('sha256').update(b).digest('hex')
async function launch(t){
 const a=createApp({demo:true});t.after(()=>a.close());await new Promise(r=>a.server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+a.server.address().port
 let n=0
 const http=async(path,token=null,yard=null,role=null,body=undefined,binary=false)=>{
  const h={}
  if(token)h.Authorization='Bearer '+token;if(yard)h['X-Yard-Id']=yard;if(role)h['X-Role']=role;if(body!==undefined)h['Content-Type']='application/json'
  const r=await fetch(base+path,{headers:h,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)})
  return {s:r.status,b:binary?Buffer.from(await r.arrayBuffer()):await r.json(),cache:r.headers.get('cache-control')}
 }
 const login=async(id)=>ok(await http('/api/demo/session',null,null,null,{identityId:id})).token
 const mgr=await login('demo-manager'),owner=await login('demo-owner'),dual=await login('demo-dual'),other=await login('demo-owner-other')
 const post=(path,token,yard,role,b={})=>http(path,token,yard,role,{clientRequestId:'key-'+(++n),...b})
 const m=(path,b={},yard='yard-a')=>post(path,mgr,yard,'manager',b)
 const o=(path,b={},yard='yard-a')=>post(path,owner,yard,'owner',b)
 const draft=(pointId='point-a1',extra={},yard='yard-a')=>m('/api/observation-drafts',{pointId,source:'manual',...extra},yard)
 const photo=(draft,over={})=>m('/api/attachments',{pointId:draft.pointId,draftId:draft.id,mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera',...over},draft.yardId)
 const obs=(draft,over={})=>m('/api/observations',{pointId:draft.pointId,draftId:draft.id,result:'normal',observedAt:new Date().toISOString(),attachmentIds:[],...over},draft.yardId)
 return {a,db:a.db,http,post,m,o,draft,photo,obs,mgr,owner,dual,other}
}
test('01 manual factual record, no fabricated plan/issue, correction immutable and historical receipt',async t=>{
 const x=await launch(t),d=ok(await x.draft()).draft
 const p=ok(await x.http('/api/points/point-a1',x.mgr,'yard-a','manager'),200)
 assert.equal(p.point.status,'not-recorded');assert.equal(p.latestObservation,null)
 const body={pointId:d.pointId,draftId:d.id,result:'normal',observedAt:new Date().toISOString(),attachmentIds:[],clientRequestId:'quick-normal'}
 const a=ok(await x.http('/api/observations',x.mgr,'yard-a','manager',body))
 assert.equal(a.observation.result,'normal');assert.equal(a.observation.matching,'no-match');assert.equal(a.issue,null)
 assert.equal(x.db.prepare('SELECT count(*) n FROM task_occurrences').get().n,0)
 assert.deepEqual(ok(await x.http('/api/observations',x.mgr,'yard-a','manager',body),200).observation,a.observation)
 assert.equal((await x.o('/api/observations/'+a.observation.id+'/correct',{reason:'不能代补正',expectedVersion:1})).s,403)
 const corrected=ok(await x.m('/api/observations/'+a.observation.id+'/correct',{reason:'误点状态',expectedVersion:1})).observation
 assert.equal(corrected.status,'corrected');assert.equal(corrected.result,'normal');assert.equal(corrected.version,2)
 const historical=ok(await x.http('/api/observations',x.mgr,'yard-a','manager',body),200)
 assert.equal(historical.historicalReceipt,true);assert.deepEqual(historical.observation.allowedActions,[])
 assert.equal(ok(await x.http('/api/points/point-a1',x.owner,'yard-a','owner'),200).point.status,'not-recorded')
 assert.equal(x.db.prepare('SELECT count(*) n FROM inspection_observations').get().n,1)
})
test('02 verified PNG upload and issue/observation linkage in one transaction, private read and evidence progress',async t=>{
 const x=await launch(t),d=ok(await x.draft()).draft
 assert.equal((await x.obs(d,{result:'abnormal',note:'堵塞'})).s,400)
 assert.equal(x.db.prepare('SELECT count(*) n FROM inspection_observations').get().n,0)
 assert.equal((await x.photo(d,{sha256:'0'.repeat(64)})).s,400)
 const upload=ok(await x.photo(d,{clientRequestId:'photo-a'})).receipt
 assert.equal(upload.state,'upload-draft');assert.equal(upload.previewStatus,'not-generated')
 assert.equal((await x.http('/api/attachments/'+upload.id,x.owner,'yard-a','owner')).s,404)
 assert.deepEqual(ok(await x.photo(d,{clientRequestId:'photo-a'}),200).receipt,upload)
 const d2=ok(await x.draft('point-a2')).draft
 assert.equal((await x.obs(d2,{result:'abnormal',note:'错点位',attachmentIds:[upload.id]})).s,404)
 const o=ok(await x.obs(d,{result:'abnormal',note:'堵塞',attachmentIds:[upload.id]}))
 assert.equal(o.issue.status,'open');assert.equal(o.issue.sources[0].observationId,o.observation.id)
 assert.equal(x.db.prepare('SELECT count(*) n FROM attachment_originals').get().n,1)
 assert.equal(x.db.prepare('SELECT count(*) n FROM attachment_links').get().n,2)
 const actual=await x.http('/api/attachments/'+upload.id+'/original',x.owner,'yard-a','owner',undefined,true)
 assert.equal(actual.s,200);assert.equal(actual.cache,'private, no-store');assert.deepEqual(actual.b,png)
 assert.equal((await x.http('/api/attachments/'+upload.id+'/preview',x.owner,'yard-a','owner')).s,404)
 assert.equal((await x.http('/api/attachments/'+upload.id,x.other,'yard-b','owner')).s,404)
 assert.equal((await x.http('/api/attachments/'+upload.id)).s,401)
 const d3=ok(await x.draft()).draft
 const updated=ok(await x.m('/api/issues/'+o.issue.id+'/progress',{draftId:d3.id,text:'继续观察，未处理',attachmentIds:[],expectedVersion:o.issue.version,clientRequestId:'progress-once'})).issue
 assert.equal(updated.status,'open');assert.equal(updated.version,2);assert.equal(updated.sources.length,2);assert.equal(updated.progress.length,1)
 const integrity=checkAttachmentIntegrity(x.db)
 assert.equal(integrity.ok,true,JSON.stringify(integrity.problems))
})
test('03 stopped or wrong scan code blocks all new drafts, upload, observation and progress; old receipt only',async t=>{
 const x=await launch(t),p=ok(await x.http('/api/points',x.mgr,'yard-a','manager'),200).points
 const a=p.find(y=>y.id==='point-a1'),b=p.find(y=>y.id==='point-a2')
 assert.equal((await x.draft(b.id,{source:'scan',scanCode:a.code})).s,409)
 const d=ok(await x.draft(a.id,{source:'scan',scanCode:a.code})).draft
 const prior=ok(await x.obs(d,{clientRequestId:'scan-observation'})).observation
 const pending=ok(await x.draft(a.id,{source:'scan',scanCode:a.code})).draft
 ok(await x.m('/api/labels/'+a.code+'/mismatch',{reason:'合成错贴'}))
 assert.equal((await x.draft(a.id,{source:'scan',scanCode:a.code})).s,409)
 assert.equal((await x.obs(pending)).s,409)
 assert.equal((await x.photo(pending)).s,409)
 assert.equal(x.db.prepare('SELECT count(*) n FROM inspection_observations').get().n,1)
 assert.equal(x.db.prepare('SELECT count(*) n FROM attachments').get().n,0)
 const manual=ok(await x.draft(a.id)).draft
 assert.equal(ok(await x.obs(manual)).observation.source,'manual')
 assert.equal(prior.source,'scan')
})
async function setup(x){
 const y=ok(await x.m('/api/onboarding',{name:'现场合成院',ownerId:'demo-owner'},null)).yard.id
 const m=(p,b={})=>x.m(p,b,y),o=(p,b={})=>x.o(p,b,y)
 const zone=ok(await m('/api/zones',{name:'观察分区'})).zone.id
 const point=ok(await m('/api/points',{zoneId:zone,name:'测试观察对象',type:'garden',shortNo:'P01'})).point.id
 const h=ok(await m('/api/handover',{custodyDeclaration:'none',custodyReason:'',custody:[],items:[{pointId:point,kind:'normal',note:''}]})).version
 ok(await m('/api/handover/'+h.id+'/submit',{expectedContentRevision:1}));ok(await o('/api/handover/'+h.id+'/confirm',{expectedContentRevision:1}))
 const items=['alpha','beta','gamma'].map(serviceCode=>({pointId:point,serviceCode,scopeDescription:'目视测试',frequency:'每日',pricingKind:'included',feeLimitMinor:0,acceptanceMode:'manager'}))
 const v=ok(await m('/api/mandates',{effectiveFrom:today,effectiveTo:future(15),items})).version
 ok(await m('/api/mandates/'+v.id+'/submit'));ok(await o('/api/mandates/'+v.id+'/confirm'));ok(await m('/api/onboarding/activate'))
 const tasks=[]
 for(const serviceCode of ['alpha','beta','gamma']){
  const c=ok(await m('/api/configs',{pointId:point,serviceCode,assigneeId:'demo-manager',enabled:true,photoRule:'none',problemOptions:['堵塞','其他']})).config
  const p=ok(await m('/api/plans/preview',{configId:c.id,dates:[today],time:'23:59'})).preview
  tasks.push(ok(await m('/api/plans/'+p.id+'/publish')).occurrences[0])
 }
 return {y,m,o,point,tasks}
}
test('04 zero/multiple/unique matching, explicit manual link, review and correction preserve facts and original period',async t=>{
 const x=await launch(t),s=await setup(x),d=ok(await x.draft(s.point,{},s.y)).draft
 const a=ok(await x.obs(d)).observation
 assert.equal(a.matching,'needs-selection');assert.equal(a.candidates.length,3);assert.equal(a.taskId,null)
 assert.equal(x.db.prepare("SELECT count(*) n FROM task_occurrences WHERE state='scheduled'").get().n,3)
 const linked=ok(await s.m('/api/observations/'+a.id+'/link',{taskId:s.tasks[0].id,expectedVersion:a.version})).observation
 assert.equal(linked.matching,'manually-linked');assert.equal(linked.taskId,s.tasks[0].id)
 const task=x.db.prepare('SELECT * FROM task_occurrences WHERE id=?').get(linked.taskId);assert.equal(task.state,'review-pending')
 assert.equal((await s.o('/api/tasks/'+task.id+'/review',{expectedVersion:task.version,decision:'review'})).s,403)
 const reviewed=ok(await s.m('/api/tasks/'+task.id+'/review',{expectedVersion:task.version,decision:'review'})).occurrence
 assert.equal(reviewed.state,'reviewed');assert.equal(reviewed.originSlot,s.tasks[0].originSlot)
 const corrected=ok(await s.m('/api/observations/'+a.id+'/correct',{reason:'原观察事实需补正',expectedVersion:linked.version})).observation
 assert.equal(corrected.status,'corrected')
 assert.equal(x.db.prepare('SELECT state FROM task_occurrences WHERE id=?').get(task.id).state,'in-progress')
 assert.equal(x.db.prepare('SELECT count(*) n FROM inspection_links WHERE active=0').get().n,1)
 const d2=ok(await x.draft(s.point,{},s.y)).draft
 const b=ok(await x.obs(d2,{serviceCode:'beta'})).observation
 assert.equal(b.matching,'auto-linked');assert.equal(b.taskId,s.tasks[1].id)
 const pending=x.db.prepare('SELECT version FROM task_occurrences WHERE id=?').get(b.taskId).version
 const returned=ok(await s.m('/api/tasks/'+b.taskId+'/review',{expectedVersion:pending,decision:'return',reason:'待补事实'})).occurrence
 assert.equal(returned.state,'in-progress')
 assert.equal(x.db.prepare('SELECT status FROM inspection_observations WHERE id=?').get(b.id).status,'active')
 assert.equal((await s.m('/api/observations/'+b.id+'/link',{taskId:b.taskId,expectedVersion:b.version})).s,409)
 assert.equal(x.db.prepare('SELECT count(*) n FROM inspection_observations').get().n,2)
})
test('05 unable to inspect and dangerous exception explicitly preserve recheck; no false completion',async t=>{
 const x=await launch(t),s=await setup(x)
 const d=ok(await x.draft(s.point,{},s.y)).draft
 assert.equal((await x.obs(d,{serviceCode:'alpha',result:'not-inspected',note:'未进入'})).s,400)
 const a=ok(await x.obs(d,{serviceCode:'alpha',result:'not-inspected',note:'未进入',recheckDate:future(1)})).observation
 assert.equal(a.result,'not-inspected');assert.equal(x.db.prepare('SELECT state FROM task_occurrences WHERE id=?').get(a.taskId).state,'not-inspected')
 const d2=ok(await x.draft(s.point,{},s.y)).draft
 assert.equal((await x.obs(d2,{serviceCode:'beta',result:'urgent',problemOption:'堵塞',note:'不宜进入'})).s,400)
 const b=ok(await x.obs(d2,{serviceCode:'beta',result:'urgent',problemOption:'堵塞',safeReason:'危险区域先离开',recheckDate:future(1)}))
 assert.equal(b.issue.status,'open');assert.equal(b.observation.safeReason,'危险区域先离开')
 const task=x.db.prepare('SELECT * FROM task_occurrences WHERE id=?').get(b.observation.taskId)
 assert.equal(task.state,'not-inspected')
 assert.equal((await s.m('/api/tasks/'+task.id+'/review',{expectedVersion:task.version,decision:'review'})).s,409)
 assert.equal(x.db.prepare("SELECT count(*) n FROM task_occurrences WHERE state='reviewed'").get().n,0)
})
test('06 cross-day backfill preserves observation time and requires explicit reason for task link',async t=>{
 const x=await launch(t),s=await setup(x),oldDay=future(-2),tid=s.tasks[0].id
 // Time-displaced synthetic occurrence only: original slot remains immutable.
 x.db.prepare('UPDATE task_occurrences SET current_slot=?,current_period=? WHERE yard_id=? AND id=?').run(oldDay+'T11:00','D:'+oldDay,s.y,tid)
 const d=ok(await x.draft(s.point,{},s.y)).draft
 const at=oldDay+'T03:00:00.000Z'
 assert.equal((await x.obs(d,{serviceCode:'alpha',observedAt:at})).s,400)
 const a=ok(await x.obs(d,{serviceCode:'alpha',observedAt:at,backfillReason:'事后按现场记录补录'})).observation
 assert.equal(a.observedAt,at);assert.equal(a.businessDate,oldDay);assert.equal(a.matching,'needs-selection');assert.equal(a.taskId,null)
 assert.equal(x.db.prepare('SELECT state FROM task_occurrences WHERE id=?').get(tid).state,'scheduled')
 assert.equal((await s.m('/api/observations/'+a.id+'/link',{taskId:tid,expectedVersion:a.version})).s,400)
 assert.equal(ok(await s.m('/api/observations/'+a.id+'/link',{taskId:tid,expectedVersion:a.version,reason:'核实实际补录与原任务对应'})).observation.taskId,tid)
 assert.equal(x.db.prepare('SELECT origin_slot FROM task_occurrences WHERE id=?').get(tid).origin_slot,s.tasks[0].originSlot)
})
test('07 stopped scan cannot upload new image, exact old upload receipt remains history only',async t=>{
 const x=await launch(t),p=ok(await x.http('/api/points',x.mgr,'yard-a','manager'),200).points[0]
 const d=ok(await x.draft(p.id,{source:'scan',scanCode:p.code})).draft
 const a=ok(await x.photo(d,{clientRequestId:'upload-scan-once'})).receipt
 ok(await x.m('/api/labels/'+p.code+'/mismatch',{reason:'位置待核实'}))
 const history=ok(await x.photo(d,{clientRequestId:'upload-scan-once'}),200)
 assert.equal(history.receipt.id,a.id);assert.equal(history.historicalReceipt,true);assert.equal(history.canWrite,false)
 assert.equal((await x.photo(d,{clientRequestId:'upload-scan-new'})).s,409)
 assert.equal((await x.obs(d,{result:'abnormal',note:'未确认位置',attachmentIds:[a.id]})).s,409)
 assert.equal(x.db.prepare('SELECT count(*) n FROM attachment_originals').get().n,1)
 assert.equal(x.db.prepare('SELECT count(*) n FROM inspection_observations').get().n,0)
})

test('06 cross-yard field tasks read-only aggregate retains overdue and paused, excludes revoked role and keeps requests independent',async t=>{
 const x=await launch(t),a=await setup(x),b=await setup(x)
 const [a0,a1,a2]=a.tasks,[b0,b1,b2]=b.tasks
 x.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(a.y)
 x.db.prepare('UPDATE task_occurrences SET backup_id=? WHERE id=?').run('demo-dual',a0.id)
 x.db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(future(-1)+'T23:59',a0.id)
 x.db.prepare('UPDATE task_occurrences SET state=?,current_slot=? WHERE id=?').run('paused',future(1)+'T23:59',a1.id)
 const d=ok(await x.draft(b.point,{},b.y)).draft
 const ob=ok(await x.obs(d,{serviceCode:'alpha'})).observation;assert.equal(ob.taskId,b0.id)
 const d2=ok(await x.draft(b.point,{},b.y)).draft
 ok(await x.obs(d2,{serviceCode:'beta',result:'not-inspected',note:'未检查',recheckDate:future(1)}))
 x.db.prepare('UPDATE task_occurrences SET current_slot=? WHERE id=?').run(future(2)+'T23:59',b2.id)
 const req=ok(await b.o('/api/requests',{title:'安排沟通',description:'合成请求'}))
 const before=x.db.prepare('SELECT * FROM task_occurrences ORDER BY id').all()
 const res=ok(await x.http('/api/today',x.mgr,null,'manager'),200)
 assert.equal(res.items.length,1);assert.equal(res.counts.needsReply,1)
 const resMap=new Map(res.fieldTasks.map(r=>[r.id,r]))
 assert.equal(res.fieldTasks.length,5);assert.equal(resMap.get(a0.id).overdue,true);assert.equal(resMap.get(a0.id).originSlot,a0.originSlot)
 assert.equal(resMap.get(a1.id).category,'paused');assert.equal(resMap.get(a1.id).overdue,false)
 assert.equal(resMap.get(b0.id).category,'needs-review')
 assert.equal(resMap.get(b1.id).category,'not-inspected')
 assert.equal(resMap.has(b2.id),false)
 assert.deepEqual(res.fieldTaskCounts,{needsExecution:2,needsReview:1,notInspected:1,paused:1,qualificationReview:0,backupSupport:0,overdue:1})
 assert.deepEqual(x.db.prepare('SELECT * FROM task_occurrences ORDER BY id').all(),before)
 const backup=ok(await x.http('/api/today',x.dual,null,'manager'),200)
 assert.equal(backup.fieldTasks.length,1);assert.equal(backup.fieldTasks[0].category,'backup-support');assert.deepEqual(backup.fieldTasks[0].allowedActions,[])
 assert.equal((await x.http('/api/today',x.owner,null,'owner')).s,403)
 x.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-owner' AND role='owner'").run(b.y)
 const blocked=ok(await x.http('/api/today',x.mgr,null,'manager'),200)
 assert.equal(blocked.fieldTasks.filter(r=>r.yardId===b.y).every(r=>r.category==='qualification-review'&&!r.allowedActions.length),true)
 x.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(b.y)
 const revoked=ok(await x.http('/api/today',x.mgr,null,'manager'),200)
 assert.equal(revoked.fieldTasks.some(r=>r.yardId===b.y),false)
})
