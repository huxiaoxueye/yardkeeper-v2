import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {createApp} from '../server.mjs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {crc32,checkAttachmentIntegrity} from '../attachments.mjs'
const S1=[{code:'clean',description:'合成清除与试水'}],S2=[...S1,{code:'replace',description:'合成更换格栅'}]
const lines1=[{category:'labor',description:'合成人工',amountMinor:15000},{category:'travel',description:'合成交通',amountMinor:3000}],lines2=[...lines1,{category:'material',description:'合成材料',amountMinor:5000}]
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const future=n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const expires=()=>new Date(Date.now()+86400000).toISOString()
const sha=b=>createHash('sha256').update(b).digest('hex')
const chunk=(type,body)=>{const t=Buffer.from(type),b=Buffer.concat([t,body]),l=Buffer.alloc(4),crc=Buffer.alloc(4);l.writeUInt32BE(body.length);crc.writeUInt32BE(crc32(b));return Buffer.concat([l,b,crc])}
const hdr=Buffer.alloc(13);hdr.writeUInt32BE(1);hdr.writeUInt32BE(1,4);hdr[8]=8;hdr[9]=6
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))])
const ok=(x,s=200)=>{assert.equal(x.s,s,JSON.stringify(x.b));return x.b}
async function launch(t,{factory=createApp,dbPath=':memory:'}={}){
 const app=factory({demo:true,dbPath});let closed=false;const close=async()=>{if(!closed){closed=true;await app.close()}};t.after(close);await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const root='http://127.0.0.1:'+app.server.address().port
 let seq=0
 const http=async(path,token=null,yard=null,role=null,body=undefined,binary=false)=>{
  const h={};if(token)h.Authorization='Bearer '+token;if(yard)h['X-Yard-Id']=yard;if(role)h['X-Role']=role;if(body!==undefined)h['Content-Type']='application/json'
  const r=await fetch(root+path,{headers:h,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)})
  return {s:r.status,b:binary?Buffer.from(await r.arrayBuffer()):await r.json(),cache:r.headers.get('cache-control')}
 }
 const login=async(i)=>ok(await http('/api/demo/session',null,null,null,{identityId:i}),201).token
 const manager=await login('demo-manager'),owner=await login('demo-owner'),dual=await login('demo-dual'),other=await login('demo-owner-other'),third=await login('demo-owner-third')
 const db=app.db,key=()=> 'work-'+(++seq)
 const post=(p,token,y,role,x={})=>http(p,token,y,role,{clientRequestId:key(),...x})
 return {app,db,http,post,manager,owner,dual,other,third,key,close}
}
async function setup(x,{legacy=false,frequency='共2次',feeLimitMinor=40000,mode='owner'}={}){
 const y=ok(await x.post('/api/onboarding',x.manager,null,'manager',{name:'合成测试院',ownerId:'demo-owner'}),201).yard.id
 const m=(p,b)=>x.post(p,x.manager,y,'manager',b),o=(p,b)=>x.post(p,x.owner,y,'owner',b),get=(p,actor=x.manager,role='manager')=>x.http(p,actor,y,role)
 const zone=ok(await m('/api/zones',{name:'测试分区'}),201).zone.id
 const point=ok(await m('/api/points',{zoneId:zone,name:'测试对象',type:'garden',shortNo:'P01'}),201).point.id
 const hand=ok(await m('/api/handover',{...(legacy?{}:{custodyDeclaration:'none',custodyReason:'',custody:[]}),items:[{pointId:point,kind:'normal',note:''}]}),201).version
 ok(await m('/api/handover/'+hand.id+'/submit',legacy?{}:{expectedContentRevision:1}),201);ok(await o('/api/handover/'+hand.id+'/confirm',legacy?{}:{expectedContentRevision:1}),201)
 const mandate=ok(await m('/api/mandates',{effectiveFrom:today,effectiveTo:future(15),items:[{pointId:point,serviceCode:'clean',scopeDescription:S1[0].description,frequency,pricingKind:'included',feeLimitMinor,acceptanceMode:mode}]}),201).version
 ok(await m('/api/mandates/'+mandate.id+'/submit'),201);ok(await o('/api/mandates/'+mandate.id+'/confirm'),201);ok(await m('/api/onboarding/activate'),201)
 const newIssue=async({photo=true,safe=false}={})=>{
  const d=ok(await m('/api/observation-drafts',{pointId:point,source:'manual'}),201).draft
  const a=photo?ok(await m('/api/attachments',{pointId:point,draftId:d.id,mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'}),201).receipt:null
  const obs=ok(await m('/api/observations',{pointId:point,draftId:d.id,result:safe?'urgent':'abnormal',note:'合成问题',observedAt:new Date().toISOString(),attachmentIds:a?[a.id]:[],...(safe?{safeReason:'危险未拍摄',recheckDate:future(1)}:{})}),201)
  return {issue:obs.issue,attachment:a}
 }
 const makeOrder=async(issue,scope=S1)=>ok(await m('/api/issues/'+issue.id+'/to-work-order',{responsibleId:'demo-manager',scope}),201).receipt.order
 const detail=async(w,actor=x.manager,role='manager')=>ok(await get('/api/work-orders/'+w,actor,role))
 const command=async(w,p,body={},actor=x.manager,role='manager',version=null)=>x.post('/api/work-orders/'+w+'/'+p,actor,y,role,{expectedVersion:version??(await detail(w,actor,role)).order.version,...body})
 const addEvidence=async(w,kind)=>{
  const ver=(await detail(w)).order.version
  const d=ok(await m('/api/work-orders/'+w+'/evidence/drafts',{kind,title:'合成证据 '+kind,expectedVersion:ver})).draft
  const a=ok(await m('/api/work-orders/'+w+'/evidence-upload/'+d.id,{mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'})).receipt
  const proof=ok(await m('/api/work-orders/'+w+'/evidence-finalize/'+d.id,{attachmentId:a.id,expectedVersion:ver}))
  return proof.receipt.attachmentId
 }
 const quote=async(w,scope=S1,lines=lines1)=>{
  const q=ok(await command(w,'quotes',{scope,lines,expiresAt:expires(),reason:'合成报价'})).receipt
  ok(await command(w,'quotes/'+q.quoteId+'/submit',{revision:q.revision}));return q
 }
 const approve=(w,q,actor=x.owner,role='owner',v=null)=>command(w,'quotes/'+q.quoteId+'/decide',{revision:q.revision,decision:'approved'},actor,role,v)
 return {y,point,m,o,get,newIssue,makeOrder,detail,command,addEvidence,quote,approve}
}
test('H01 actual v0.3b issue/source uploaded photo, role lists and private order source; duplicates rejected',async t=>{
 const x=await launch(t),s=await setup(x),src=await s.newIssue()
 const mem=x.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();assert.equal(mem.at(-1).version,9)
 const l=ok(await s.get('/api/work-orders'));assert.equal(l.eligibleIssues[0].id,src.issue.id);assert.deepEqual(l.allowedActions,['create'])
 const w=await s.makeOrder(src.issue),d=await s.detail(w.id);assert.equal(d.issue.originNumber,src.issue.id);assert.equal(d.issue.evidenceRefs[0],src.attachment.id)
 assert.equal(d.evidenceOptions[0].kind,'source');assert(!d.allowedActions.includes('start'))
 assert.equal((await s.m('/api/issues/'+src.issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:S1})).s,409)
 assert.equal((await x.http('/api/work-orders/'+w.id,x.other,'yard-b','owner')).s,404)
 assert.equal((await x.http('/api/work-orders/'+w.id)).s,401)
 const bytes=await x.http('/api/work-orders/'+w.id+'/evidence/'+src.attachment.id+'/original',x.owner,s.y,'owner',undefined,true)
 assert.equal(bytes.s,200);assert.deepEqual(bytes.b,png);assert.match(bytes.cache,/no-store/)
 assert.equal(x.db.prepare('SELECT count(*) n FROM wo_orders').get().n,1)
})
test('H02 contract missing explicit count blocks, confirmed count/amount scope permits, overclaim denied',async t=>{
 const x=await launch(t),s=await setup(x,{frequency:'每日'}),w=await s.makeOrder((await s.newIssue()).issue)
 const d=await s.detail(w.id);assert.deepEqual(d.grants,[]);assert(!d.allowedActions.includes('dispatch-contract'))
 assert.equal((await s.command(w.id,'dispatch-contract',{grantId:'made-up',limitMinor:0,scope:S1})).s,404)
 const s2=await setup(x,{frequency:'共1次',feeLimitMinor:5000}),w2=await s2.makeOrder((await s2.newIssue()).issue)
 const g=(await s2.detail(w2.id)).grants[0];assert.equal(g.countLimit,1)
 assert.equal((await s2.command(w2.id,'dispatch-contract',{grantId:g.id,limitMinor:5001,scope:S1})).s,409)
 ok(await s2.command(w2.id,'dispatch-contract',{grantId:g.id,limitMinor:5000,scope:S1}))
 assert.equal((await s2.detail(w2.id)).order.state,'ready')
 assert.equal(x.db.prepare('SELECT count(*) n FROM wo_authorizations').get().n,1)
})
test('H03 actual source image, authorization, same-role designated owner, old/new receipt and replay',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue),q=await s.quote(w.id)
 assert.equal((await s.command(w.id,'start',{scope:S1})).s,409)
 // Other active owner in this yard is a reader, not designated approval.
 x.db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run('demo-owner-third',s.y,'owner')
 const d=await s.detail(w.id,x.third,'owner');assert.equal(d.quotes[0].decidable,false);assert(!d.allowedActions.includes('decide-quote'))
 assert.equal((await s.approve(w.id,q,x.third,'owner')).s,404)
 x.db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run('demo-manager',s.y,'owner')
 assert.equal((await s.approve(w.id,q,x.manager,'owner')).s,404)
 const v=(await s.detail(w.id,x.owner,'owner')).order.version
 const body={quoteId:q.quoteId,revision:q.revision,decision:'approved',clientRequestId:'same-approval',expectedVersion:v}
 const p='/api/work-orders/'+w.id+'/quotes/'+q.quoteId+'/decide'
 const req={...body};delete req.quoteId
 const first=ok(await x.http(p,x.owner,s.y,'owner',req)),again=ok(await x.http(p,x.owner,s.y,'owner',req))
 assert.equal(first.receipt.payment,false);assert.equal(again.replayed,true);assert.deepEqual(again.receipt,first.receipt)
 assert.equal(first.receipt.order.yardId,s.y);assert.equal(x.db.prepare('SELECT count(*) n FROM wo_decisions').get().n,1)
 ok(await s.command(w.id,'start',{scope:S1}))
 const q2=await s.quote(w.id,S2,lines2);assert.equal(q2.changeMinor,5000);assert.equal((await s.command(w.id,'start',{scope:S2})).s,409)
 ok(await s.approve(w.id,q2));assert.equal((await s.detail(w.id)).order.authorization.limitMinor,23000)
 assert.equal((await s.approve(w.id,q)).s,409)
})
test('H04 actual HTTP attachment draft-upload-finalize, evidence stage and same point, bilateral close 230→210→20',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue)
 const q=await s.quote(w.id,S2,lines2);ok(await s.approve(w.id,q))
 ok(await s.command(w.id,'start',{scope:S2}))
 assert.equal((await s.command(w.id,'complete',{scope:S2,summary:'合成完工',evidenceRefs:['fake'],noFee:false})).s,404)
 for(const [k,a,cat,code] of [['e1',15000,'labor','clean'],['e2',3000,'travel','clean'],['e3',3000,'material','replace']]){
  const eid=await s.addEvidence(w.id,'expense')
  ok(await s.command(w.id,'expenses',{expenseKey:k,category:cat,scopeCode:code,amountMinor:a,evidenceRef:eid,incurredAt:new Date().toISOString()}))
 }
 assert.equal((await s.command(w.id,'complete',{scope:S2,summary:'合成错误照片用途',evidenceRefs:[(await s.detail(w.id)).expenses[0].evidenceRef],noFee:false})).s,404)
 const photo=await s.addEvidence(w.id,'completion')
 const co=ok(await s.command(w.id,'complete',{scope:S2,summary:'合成完工',evidenceRefs:[photo],noFee:false})).receipt
 ok(await s.command(w.id,'review',{completionRevision:co.completionRevision,decision:'accepted'},x.owner,'owner'))
 let d=await s.detail(w.id);assert.equal(d.order.quality,'accepted');assert.equal(d.order.actualMinor,21000);assert.equal(d.order.authorization.reservedMinor,2000)
 assert.equal(d.expenses.length,3);assert(d.expenses.every(r=>r.authorized===true));assert.equal((await s.command(w.id,'close',{})).s,409)
 const proof=await s.addEvidence(w.id,'reconciliation');const r=ok(await s.command(w.id,'reconcile',{actualTotalMinor:21000,evidenceRef:proof})).receipt
 ok(await s.command(w.id,'settle',{reconciliationId:r.reconciliationId},x.owner,'owner'))
 d=await s.detail(w.id);assert.equal(d.order.authorization.releasedMinor,2000);assert.equal(d.order.finance,'settled')
 ok(await s.command(w.id,'close',{}));assert.equal((await s.detail(w.id)).order.state,'closed')
 const linked=ok(await s.get('/api/issues/'+w.issueId,x.owner,'owner')).issue
 assert.equal(linked.status,'open');assert.equal(linked.orderId,w.id);assert.equal(linked.workOrder.status,'closed')
 const risk=ok(await s.get('/api/home',x.owner,'owner')).risks.find(r=>r.id===w.issueId);assert.equal(risk.orderId,w.id);assert.equal(risk.status,'open')
 x.db.prepare("INSERT INTO memberships(identity_id,yard_id,role) VALUES('demo-dual',?,'manager')").run(s.y)
 const restricted=ok(await s.get('/api/issues/'+w.issueId,x.dual,'manager')).issue
 assert.equal(restricted.orderId,null);assert.equal(restricted.workOrder,null)
 assert.equal((await x.http('/api/issues/'+w.issueId,x.other,'yard-b','owner')).s,404)

 assert.equal(checkAttachmentIntegrity(x.db).ok,true)
})
test('H05 no photo source prevents start, non-source work photo cannot be used as proof, revoked session denies read',async t=>{
 const x=await launch(t),s=await setup(x),src=await s.newIssue({photo:false,safe:true}),w=await s.makeOrder(src.issue),q=await s.quote(w.id)
 ok(await s.approve(w.id,q));const d=await s.detail(w.id);assert(!d.allowedActions.includes('start'))
 assert.equal((await s.command(w.id,'start',{scope:S1})).s,404)
 await s.addEvidence(w.id,'expense');assert.equal((await s.command(w.id,'start',{scope:S1})).s,404)
 await s.addEvidence(w.id,'before');assert((await s.detail(w.id)).allowedActions.includes('start'));ok(await s.command(w.id,'start',{scope:S1}))
 x.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-manager' AND role='manager'").run(s.y)
 assert.equal((await s.get('/api/work-orders/'+w.id)).s,403)
})

test('H06 same-point distinct order proof never crosses; metadata and private bytes reauthorize',async t=>{
 const x=await launch(t),s=await setup(x),src1=await s.newIssue(),src2=await s.newIssue()
 const w1=await s.makeOrder(src1.issue),w2=await s.makeOrder(src2.issue)
 const q1=await s.quote(w1.id),q2=await s.quote(w2.id);ok(await s.approve(w1.id,q1));ok(await s.approve(w2.id,q2))
 ok(await s.command(w1.id,'start',{scope:S1}));ok(await s.command(w2.id,'start',{scope:S1}))
 const a=await s.addEvidence(w1.id,'completion')
 const meta=ok(await s.get('/api/work-orders/'+w1.id+'/evidence/'+a+'/meta'));assert.equal(meta.attachment.sha256,sha(png));assert.equal(meta.attachment.bytes,png.length)
 assert.equal(meta.attachment.previewStatus,'not-generated')
 assert.equal((await s.get('/api/work-orders/'+w2.id+'/evidence/'+a+'/meta')).s,404)
 assert.equal((await s.get('/api/work-orders/'+w2.id+'/evidence/'+src1.attachment.id+'/meta')).s,404)
 assert.equal((await s.command(w2.id,'complete',{scope:S1,summary:'串单',evidenceRefs:[a],noFee:false})).s,404)
 assert.equal(x.db.prepare('SELECT count(*) n FROM wo_completions').get().n,0)
 x.db.prepare("UPDATE memberships SET active=0 WHERE yard_id=? AND identity_id='demo-owner' AND role='owner'").run(s.y)
 assert.equal((await s.get('/api/work-orders/'+w1.id+'/evidence/'+a+'/meta',x.owner,'owner')).s,403)
})
test('H07 lost receipt same-key replay, genuine stale draft blocked and explicitly abandoned without deleting stored bytes',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue)
 const ver=(await s.detail(w.id)).order.version
 const raw={kind:'before',title:'合成证据',expectedVersion:ver,clientRequestId:'before-draft'}
 const route='/api/work-orders/'+w.id+'/evidence/drafts'
 const first=ok(await x.http(route,x.manager,s.y,'manager',raw)),again=ok(await x.http(route,x.manager,s.y,'manager',raw));assert.equal(again.replayed,true);assert.equal(again.draft.id,first.draft.id)
 const did=first.draft.id,path='/api/work-orders/'+w.id+'/evidence-upload/'+did
 const photo={clientRequestId:'upload-before',mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'unknown'}
 const a=ok(await x.http(path,x.manager,s.y,'manager',photo)),b=ok(await x.http(path,x.manager,s.y,'manager',photo));assert.equal(b.replayed,true);assert.equal(a.receipt.id,b.receipt.id)
 const info=ok(await s.get('/api/work-orders/'+w.id+'/evidence-drafts/'+did));assert(info.draft.canWrite);assert.equal(info.attachments[0].id,a.receipt.id)
 const q=await s.quote(w.id);assert.equal((await s.get('/api/work-orders/'+w.id+'/evidence-drafts/'+did)).b.draft.canWrite,false)
 assert.equal((await s.m('/api/work-orders/'+w.id+'/evidence-finalize/'+did,{attachmentId:a.receipt.id,expectedVersion:ver})).s,409)
 const nowVer=(await s.detail(w.id)).order.version
 const no=ok(await s.m('/api/work-orders/'+w.id+'/evidence-abandon/'+did,{expectedVersion:nowVer}))
 assert.equal(no.receipt.originalsRetained,true);assert.equal((await s.get('/api/work-orders/'+w.id+'/evidence-drafts/'+did)).b.draft.state,'abandoned')
 assert.equal(x.db.prepare('SELECT count(*) n FROM attachment_originals').get().n,2)
 assert.equal(x.db.prepare('SELECT count(*) n FROM wo_evidence').get().n,0)
})
test('H08 actual old 0.3b SQLite database migrates through 6/7/8 to 9 without rewriting issue and original image',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'yk-v04-migrate-')),path=join(dir,'synthetic.sqlite');t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const repo=fileURLToPath(new URL('../..',import.meta.url))
 let prior
 try{prior=execFileSync('git',['rev-parse','v0.3.1^{commit}'],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}catch{t.skip('Prior version tag not available in this distribution; run dedicated migration check using the exact prior source.');return}
 assert.equal(prior,'29f79b0944e99dc0c30e08a955c9cf0156c9e625')
 const archive=execFileSync('git',['archive',prior,'backend'],{cwd:repo,maxBuffer:16*1024*1024})
 execFileSync('tar',['-xf','-','-C',dir],{input:archive})
 const {createApp:createV03}=await import(pathToFileURL(join(dir,'backend','server.mjs')).href)
 const old=await launch(t,{factory:createV03,dbPath:path}),s0=await setup(old,{legacy:true}),src=await s0.newIssue()
 const oldVersions=old.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),oldIssue=old.db.prepare('SELECT * FROM issues WHERE id=?').get(src.issue.id)
 assert.equal(oldVersions.at(-1).version,5);await old.close()
 const x=await launch(t,{dbPath:path})
 assert.deepEqual(x.db.prepare('SELECT * FROM schema_migrations WHERE version<6 ORDER BY version').all(),oldVersions)
 assert.equal(x.db.prepare('SELECT max(version) n FROM schema_migrations').get().n,9)
 assert.deepEqual(x.db.prepare('SELECT * FROM issues WHERE id=?').get(src.issue.id),oldIssue)
 const body=await x.http('/api/attachments/'+src.attachment.id+'/original',x.owner,s0.y,'owner',undefined,true);assert.equal(body.s,200);assert.equal(sha(body.b),sha(png))
 const w=ok(await x.post('/api/issues/'+src.issue.id+'/to-work-order',x.manager,s0.y,'manager',{responsibleId:'demo-manager',scope:S1}),201).receipt.order
 assert.equal(w.issueId,src.issue.id);assert.equal(x.db.prepare('SELECT count(*) n FROM attachment_originals').get().n,1)
 await x.close()
})
test('H09 corrupt completion original blocks approval rather than treating attachment ID as proof',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue),q=await s.quote(w.id)
 ok(await s.approve(w.id,q));ok(await s.command(w.id,'start',{scope:S1}))
 const aid=await s.addEvidence(w.id,'completion'),co=ok(await s.command(w.id,'complete',{scope:S1,summary:'合成完工',evidenceRefs:[aid],noFee:false})).receipt
 x.db.prepare('UPDATE attachment_originals SET data=? WHERE storage_key=(SELECT storage_key FROM attachments WHERE yard_id=? AND id=?)').run(Buffer.from('synthetic-corrupt'),s.y,aid)
 assert.equal((await s.get('/api/work-orders/'+w.id+'/evidence/'+aid+'/meta')).s,500)
 assert.equal((await s.command(w.id,'review',{completionRevision:co.completionRevision,decision:'accepted'},x.owner,'owner')).s,404)
 assert.equal((await s.detail(w.id)).order.quality,'review-required')
 ok(await s.command(w.id,'review',{completionRevision:co.completionRevision,decision:'rework',reason:'证据待补'},x.owner,'owner'))
})
test('H10 final evidence receipt replay increments exactly once; rejected key change cannot duplicate link',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue)
 const ver=(await s.detail(w.id)).order.version
 const d=ok(await s.m('/api/work-orders/'+w.id+'/evidence/drafts',{kind:'before',title:'合成证据',expectedVersion:ver})).draft
 const a=ok(await s.m('/api/work-orders/'+w.id+'/evidence-upload/'+d.id,{mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'})).receipt
 const p='/api/work-orders/'+w.id+'/evidence-finalize/'+d.id,body={attachmentId:a.id,expectedVersion:ver,clientRequestId:'finalize-replay'}
 const first=ok(await x.http(p,x.manager,s.y,'manager',body)),replay=ok(await x.http(p,x.manager,s.y,'manager',body))
 assert.equal(replay.replayed,true);assert.deepEqual(replay.receipt,first.receipt);assert.equal(first.receipt.order.version,ver+1)
 assert.equal((await x.http(p,x.manager,s.y,'manager',{...body,attachmentId:'wrong'})).s,409)
 assert.equal(x.db.prepare('SELECT count(*) n FROM wo_evidence').get().n,1)
 assert.equal(x.db.prepare("SELECT count(*) n FROM attachment_links WHERE object_type='work_order'").get().n,1)
})
test('H11 settlement refuses damaged genuine reconciliation evidence and preserves reserved balance',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue),q=await s.quote(w.id)
 ok(await s.approve(w.id,q));ok(await s.command(w.id,'start',{scope:S1}))
 const aid=await s.addEvidence(w.id,'completion');ok(await s.command(w.id,'complete',{scope:S1,summary:'合成完工',evidenceRefs:[aid],noFee:false}))
 const rec=await s.addEvidence(w.id,'reconciliation'),r=ok(await s.command(w.id,'reconcile',{actualTotalMinor:0,evidenceRef:rec})).receipt
 x.db.prepare('UPDATE attachment_originals SET data=? WHERE storage_key=(SELECT storage_key FROM attachments WHERE yard_id=? AND id=?)').run(Buffer.from('synthetic-corrupt'),s.y,rec)
 assert.equal((await s.command(w.id,'settle',{reconciliationId:r.reconciliationId},x.owner,'owner')).s,404)
 const d=await s.detail(w.id);assert.equal(d.order.finance,'reconciled');assert.equal(d.order.authorization.reservedMinor,18000);assert.equal(d.order.authorization.releasedMinor,0)
})
test('H12 corrected source not current proof, historical source remains readable; new actual progress required',async t=>{
 const x=await launch(t),s=await setup(x),first=await s.newIssue()
 const oid=first.issue.sources[0].observationId
 ok(await s.m('/api/observations/'+oid+'/correct',{expectedVersion:1,reason:'原观察事实需补正'}),201)
 assert.equal((await s.get('/api/work-orders')).b.eligibleIssues.some(i=>i.id===first.issue.id),false)
 assert.equal((await s.m('/api/issues/'+first.issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:S1})).s,404)
 const d=ok(await s.m('/api/observation-drafts',{pointId:s.point,source:'manual'}),201).draft
 const fresh=ok(await s.m('/api/attachments',{pointId:s.point,draftId:d.id,mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'}),201).receipt
 ok(await s.m('/api/issues/'+first.issue.id+'/progress',{draftId:d.id,expectedVersion:first.issue.version,text:'补正后重新核对，仍待处理',attachmentIds:[fresh.id]}),201)
 const created=await s.makeOrder(first.issue)
 const detail=await s.detail(created.id)
 assert.ok(detail.issue.hasCurrentFact)
 assert.ok(detail.issue.evidenceRefs.includes(fresh.id))
 assert.equal(detail.issue.evidenceRefs.includes(first.attachment.id),false)
 assert.ok(detail.issue.historicalEvidenceRefs.includes(first.attachment.id))
 const old=await x.http('/api/work-orders/'+created.id+'/evidence/'+first.attachment.id+'/original',x.owner,s.y,'owner',undefined,true)
 assert.equal(old.s,200);assert.deepEqual(old.b,png)
 const second=await s.newIssue()
 const w=ok(await s.m('/api/issues/'+second.issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:S1,clientRequestId:'existing-source'}),201).receipt.order
 const quote=await s.quote(w.id);ok(await s.approve(w.id,quote))
 ok(await s.m('/api/observations/'+second.issue.sources[0].observationId+'/correct',{expectedVersion:1,reason:'原事实撤销待查'}),201)
 const now=await s.detail(w.id)
 assert.equal(now.issue.hasCurrentFact,false);assert(!now.allowedActions.includes('start'));assert.equal((await s.command(w.id,'start',{scope:S1})).s,404)
 const replay=ok(await s.m('/api/issues/'+second.issue.id+'/to-work-order',{responsibleId:'demo-manager',scope:S1,clientRequestId:'existing-source'}))
 assert.equal(replay.replayed,true);assert.equal(replay.receipt.order.id,w.id)
 assert.equal(x.db.prepare('SELECT COUNT(*) n FROM wo_orders').get().n,2)
})
test('H13 real contractScopes and quote old approved limit read from original create receipt',async t=>{
 const x=await launch(t),s=await setup(x),src=await s.newIssue()
 const listed=ok(await s.get('/api/work-orders')).eligibleIssues[0]
 assert.deepEqual(listed.contractScopes.map(c=>({code:c.code,description:c.description})),S1)
 const w=await s.makeOrder(src.issue),q=await s.quote(w.id)
 ok(await s.approve(w.id,q));ok(await s.command(w.id,'start',{scope:S1}))
 const q2=await s.quote(w.id,S2,lines2)
 const owner=await s.detail(w.id,x.owner,'owner')
 const a=owner.quotes.find(q=>q.id===q2.quoteId)
 assert.equal(a.oldLimitMinor,18000);assert.equal(a.totalMinor,23000);assert.equal(a.newTotalMinor,23000);assert.equal(a.changeMinor,5000)
 assert.equal(a.yardId,s.y);assert.equal(a.orderId,w.id);assert.equal(a.decidable,true)
 assert.equal(owner.order.authorization.limitMinor,18000)
})
test('H14 finalized work evidence upload exact historical replay never creates new bytes; generic image route remains closed',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue),ver=(await s.detail(w.id)).order.version
 const d=ok(await s.m('/api/work-orders/'+w.id+'/evidence/drafts',{kind:'before',title:'合成准备证据',expectedVersion:ver})).draft
 assert.equal(d.yardId,s.y)
 const body={clientRequestId:'photo-work-same',mimeType:'image/png',sha256:sha(png),base64:png.toString('base64'),captureSource:'camera'}
 const path='/api/work-orders/'+w.id+'/evidence-upload/'+d.id
 const photo=ok(await s.m(path,body)).receipt
 ok(await s.m('/api/work-orders/'+w.id+'/evidence-finalize/'+d.id,{attachmentId:photo.id,expectedVersion:ver}))
 const rep=ok(await s.m(path,body));assert.equal(rep.replayed,true);assert.equal(rep.historicalReceipt,true);assert.equal(rep.canWrite,false);assert.equal(rep.receipt.id,photo.id)
 assert.equal((await s.m(path,{...body,clientRequestId:'photo-work-new'})).s,404)
 assert.equal(x.db.prepare('SELECT COUNT(*) n FROM attachment_originals').get().n,2)
 assert.equal((await x.http('/api/attachments/'+photo.id+'/original',x.owner,s.y,'owner')).s,404)
 const exact=await x.http('/api/work-orders/'+w.id+'/evidence/'+photo.id+'/original',x.owner,s.y,'owner',undefined,true)
 assert.equal(exact.s,200);assert.deepEqual(exact.b,png)
})
test('H15 home pending actions only current designated actor and effective latest order decision',async t=>{
 const x=await launch(t),s=await setup(x),w=await s.makeOrder((await s.newIssue()).issue),q=await s.quote(w.id)
 const current=async(actor=x.owner,role='owner')=>ok(await s.get('/api/home',actor,role)).pending.filter(p=>p.kind==='work-order')
 let p=await current();assert.equal(p.length,1);assert.equal(p[0].orderId,w.id);assert.equal(p[0].decisionType,'quote');assert.equal(p[0].amountMinor,18000)
 x.db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run('demo-owner-third',s.y,'owner')
 assert.deepEqual(await current(x.third,'owner'),[])
 x.db.prepare('INSERT INTO memberships(identity_id,yard_id,role) VALUES(?,?,?)').run('demo-manager',s.y,'owner')
 assert.deepEqual(await current(x.manager,'owner'),[])
 // Expired proposal cannot remain eligible. Restore the synthetic fixture only for full workflow.
 const old=x.db.prepare('SELECT expires_at FROM wo_quotes WHERE id=?').get(q.quoteId).expires_at
 x.db.prepare('UPDATE wo_quotes SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z',q.quoteId)
 assert.deepEqual(await current(),[])
 x.db.prepare('UPDATE wo_quotes SET expires_at=? WHERE id=?').run(old,q.quoteId)
 ok(await s.approve(w.id,q));assert.deepEqual(await current(),[])
 ok(await s.command(w.id,'start',{scope:S1}))
 const completion=await s.addEvidence(w.id,'completion')
 const expense=await s.addEvidence(w.id,'expense')
 ok(await s.command(w.id,'expenses',{expenseKey:'home-expense',category:'labor',scopeCode:S1[0].code,amountMinor:100,evidenceRef:expense,incurredAt:new Date().toISOString()}))
 const co=ok(await s.command(w.id,'complete',{scope:S1,summary:'合成完工',evidenceRefs:[completion],noFee:false})).receipt
 p=await current();assert.equal(p.length,1);assert.equal(p[0].decisionType,'quality');assert.equal(p[0].completionRevision,co.completionRevision)
 ok(await s.command(w.id,'review',{completionRevision:co.completionRevision,decision:'accepted'},x.owner,'owner'))
 assert.deepEqual(await current(),[])
 const receipt=await s.addEvidence(w.id,'reconciliation'),rec=ok(await s.command(w.id,'reconcile',{actualTotalMinor:100,evidenceRef:receipt})).receipt
 p=await current();assert.equal(p.length,1);assert.equal(p[0].decisionType,'settlement');assert.equal(p[0].reconciliationId,rec.reconciliationId)
 ok(await s.command(w.id,'settle',{reconciliationId:rec.reconciliationId},x.owner,'owner'))
 assert.deepEqual(await current(),[])
})
