const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const H=require('../utils/inspection'),{createState}=require('../utils/state')
const code='ABCDEFGHIJKLMNOPQRST',e={yardId:'y1',pointId:'p1',identityId:'m1',role:'manager',source:'scan',scanCode:code}
const point={id:'p1',yardId:'y1',name:'排水口',shortNo:'P-01',status:'not-recorded',type:'设施'}
const task={id:'t1',yardId:'y1',pointId:'p1',state:'scheduled',version:1,configId:'c1',serviceCode:'排水检查',slot:'2099-01-01T10:00'}
const config={id:'c1',yardId:'y1',pointId:'p1',serviceCode:'排水检查',enabled:true,photoRule:'required-on-abnormal',problemOptions:['堵塞','其他'],readingRule:null}
const noIssue={yardId:'y1',point,configs:[config],candidates:[task],latestObservation:null,issues:[],tasks:[task],canObserve:true}
const issue={id:'i1',yardId:'y1',pointId:'p1',version:1,status:'open',description:'落叶堵塞',allowedActions:['progress'],attachmentIds:[],progress:[]}
const date='2099-01-02'
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
const nowPayload=()=>({...H.defaultForm('排水检查'),observedAt:new Date().toISOString()})
test('点位回执严格检查院、点，唯一配置仅自动带规则而不默认实际状态',()=>{
 const d=H.pointReply(noIssue,e);assert.equal(d.automaticService,'排水检查');assert.equal(H.defaultForm(d.automaticService).result,'')
 assert.throws(()=>H.pointReply({...noIssue,tasks:[{...task,yardId:'y2'}]},e))
 assert.throws(()=>H.pointReply({...noIssue,issues:[{...issue,pointId:'p2'}]},e))
})
test('观察规则：正常不预设读数、零有效，异常必须图；只有紧急先避险豁免图和读数且必须复查',()=>{
 const d={configs:[{...config,readingRule:{label:'水位',unit:'cm'},photoRule:'always'}],issues:[]}
 assert.throws(()=>H.observationBody({...nowPayload(),result:'normal'},d,[]),/读数/)
 const uploaded=[{status:'uploaded',attachmentId:'a1'}]
 assert.equal(H.observationBody({...nowPayload(),result:'normal',reading:'0'},d,uploaded).reading,0)
 assert.throws(()=>H.observationBody({...nowPayload(),result:'abnormal',problemOption:'堵塞',reading:'0',safeReason:'危险',recheckDate:date},d,[]),/照片/)
 const urgent=H.observationBody({...nowPayload(),result:'urgent',problemOption:'堵塞',safeReason:'危险现场不能接近',recheckDate:date},d,[])
 assert.equal(urgent.safeReason,'危险现场不能接近');assert.equal(urgent.reading,undefined);assert.deepEqual(urgent.attachmentIds,[])
 assert.throws(()=>H.observationBody({...nowPayload(),result:'urgent',problemOption:'堵塞',safeReason:'危险'},d,[]))
 assert.throws(()=>H.observationBody({...nowPayload(),result:'not-inspected',note:'无法进入'},d,[]))
 assert.equal(H.observationBody({...nowPayload(),result:'not-inspected',note:'无法进入',recheckDate:date},d,[]).recheckDate,date)
 assert.throws(()=>H.observationBody({...nowPayload(),result:'site-treated',problemOption:'堵塞'}, {configs:[config],issues:[]},uploaded),/处理措施/)
})
test('有未结问题时另报须明确选择，新旧照片不可混用；未知时间和跨日补录不以当前时间代替',()=>{
 const d={configs:[config],issues:[issue]},photo=[{status:'uploaded',attachmentId:'a1'}]
 const f={...nowPayload(),result:'attention',problemOption:'堵塞'}
 assert.throws(()=>H.observationBody(f,d,photo),/补进展/)
 assert.equal(H.observationBody({...f,newProblemConfirmed:true},d,photo).problemOption,'堵塞')
 assert.throws(()=>H.photoIds([{status:'failed',attachmentId:'a1'}]))
 assert.equal(H.backfillFields({...f,unknownTime:true}).observedAt,null)
 const b=H.backfillFields({...f,backfill:true,observedDate:'2026-01-01',observedTime:'08:30',backfillReason:'当时断网'})
 assert.equal(b.observedAt,'2026-01-01T00:30:00.000Z');assert.equal(b.backfillReason,'当时断网')
})
test('唯一当日、未知时刻唯一候选、多候选和零候选均按合法后端回执核验，不本地完成任务',()=>{
 const base={id:'o1',yardId:'y1',pointId:'p1',source:'scan',result:'normal',version:1,attachmentIds:[]}
 for(const [matching,candidates,taskId] of [['auto-linked',['t1'],'t1'],['needs-selection',['t1'],null],['needs-selection',['t1','t2'],null],['no-match',[],null]]){
  assert.equal(H.checkObservation({yardId:'y1',observation:{...base,matching,candidates,taskId},issue:null},e,{result:'normal',attachmentIds:[]}),true)
 }
 assert.equal(H.checkObservation({yardId:'y1',observation:{...base,matching:'auto-linked',candidates:['t1','t2'],taskId:'t1'}},e,{result:'normal',attachmentIds:[]}),false)
})
function mount(s,handler,wxExtra={}){
 let def;global.Page=p=>{def=p};global.getApp=()=>({session:s});global.wx={hideShareMenu(){},getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),request:handler,stopPullDownRefresh(){},...wxExtra}
 const route='../pages/inspection/index';delete require.cache[require.resolve(route)];require(route)
 return {...def,data:JSON.parse(JSON.stringify(def.data)),setData(v){Object.assign(this.data,v)}}
}
function context(role='manager'){const s=createState();s.acceptSession({token:'test',identity:{id:role==='manager'?'m1':'o1',name:'合成人员'},yards:[{id:'y1',roles:[role]}]});return s}
const good=(o,data)=>o.success({statusCode:200,data})
const query={yardId:'y1',pointId:'p1',source:'scan',scanCode:code}
function draftResponse(o){return {yardId:'y1',draft:{id:'d1',yardId:'y1',pointId:'p1',source:o.data.source,scanCode:o.data.scanCode||'',state:'open'}}}
function obsResponse(o,matching='auto-linked'){return {yardId:'y1',observation:{...o.data,id:'o1',yardId:'y1',pointId:'p1',source:'scan',version:1,status:'active',matching,candidates:matching==='no-match'?[]:['t1'],taskId:matching==='auto-linked'?'t1':null},issue:null}}
test('实际 Page JS：扫码进入不写，主动一键正常含客户端上报时刻；丢失回执沿用同号同内容',async()=>{
 const s=context(),posts=[];let attempts=0
 const p=mount(s,o=>{if(o.method==='GET'){if(o.url.includes('/api/observations?'))return good(o,{yardId:'y1',observations:[]});return good(o,noIssue)}posts.push({url:o.url,body:{...o.data}});if(o.url.endsWith('/api/observation-drafts'))return good(o,draftResponse(o));if(++attempts===1)return o.fail();return good(o,obsResponse(o))})
 p.onLoad(query);await p.onShow();assert.equal(posts.length,0);assert.equal(p.data.form.result,'')
 await p.chooseResult(evt({id:'normal'}));assert.equal(p.data.pending,true);assert.equal(p.data.receipt,null);assert.match(posts[1].body.observedAt,/T/)
 await p.submit();assert.deepEqual(posts[1].body,posts[2].body);assert.equal(p.data.receipt.kind,'observation');assert.equal(p.data.receipt.id,'o1')
})
test('手工选择须明确确认；错位后停止；业主只读不提交',async()=>{
 for(const role of ['manager','owner']){
  const s=context(role);let writes=0
  const p=mount(s,o=>{if(o.method==='POST'){writes++;return}if(o.url.includes('observations?'))return good(o,{yardId:'y1',observations:[]});good(o,{...noIssue,canObserve:role==='manager'})})
  p.onLoad({yardId:'y1',pointId:'p1',source:'manual'});await p.onShow();assert.equal(writes,0);await p.chooseResult(evt({id:'normal'}));assert.equal(writes,0)
  if(role==='manager'){p.confirmManual();p.mismatch();await p.chooseResult(evt({id:'normal'}));assert.equal(writes,0);assert.equal(p.data.blocked,true)}
  else {assert.equal(p.data.canObserve,false);p.confirmManual();await p.submit();assert.equal(writes,0)}
 }
})
test('相机单张上传原回执丢失后沿用同一文件SHA与编号，历史停码回执锁定新操作',async()=>{
 const s=context(),posts=[];let up=0
 const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,1)
 const extra={arrayBufferToBase64:b=>Buffer.from(b).toString('base64'),chooseMedia(o){assert.deepEqual(o.sourceType,['camera']);o.success({tempFiles:[{tempFilePath:'fake-temp',size:bytes.length}]})},getFileSystemManager:()=>({stat(o){o.success({stats:{size:bytes.length}})},readFile(o){o.success({data:bytes.buffer})}})}
 const p=mount(s,o=>{if(o.method==='GET'){if(o.url.includes('observations?'))return good(o,{yardId:'y1',observations:[]});return good(o,noIssue)}posts.push({url:o.url,body:{...o.data}});if(o.url.endsWith('observation-drafts'))return good(o,draftResponse(o));if(o.url.endsWith('attachments')){if(++up===1)return o.fail();return good(o,{receipt:{id:'a1',yardId:'y1',pointId:'p1',draftId:'d1',uploadedBy:'m1',uploaderRole:'manager',sha256:o.data.sha256,bytes:bytes.length,mimeType:'image/png',captureSource:'camera',previewStatus:'not-generated',receivedAt:'time'},historicalReceipt:true,canWrite:false})}throw Error('unexpected observation')},extra)
 p.onLoad(query);await p.onShow();await p.takePhoto();assert.equal(p.data.photoRows[0].status,'failed')
 const id=p.data.photoRows[0].id;await p.uploadPhoto(evt({id}));assert.equal(p.data.photoRows[0].status,'uploaded');assert.equal(p.data.blocked,true)
 assert.deepEqual(posts[1].body,posts[2].body);assert.equal(posts[1].body.sha256,crypto.createHash('sha256').update(bytes).digest('hex'));await p.submit();assert.equal(posts.length,3)
})
test('实际 Page JS：补进展独立路径及服务器草稿，即使无图也不绕失效码；无自动结单',async()=>{
 const s=context(),posts=[]
 const p=mount(s,o=>{if(o.method==='GET'){if(o.url.includes('observations?'))return good(o,{yardId:'y1',observations:[]});return good(o,{...noIssue,issues:[issue]})}
  posts.push({url:o.url,body:o.data});if(o.url.endsWith('observation-drafts'))return good(o,draftResponse(o));return good(o,{yardId:'y1',issue:{...issue,version:2}})})
 p.onLoad(query);await p.onShow();p.changeMode(evt({mode:'progress',id:'i1'}));p.edit(evt({field:'progressText'},'已清除部分落叶'));await p.submit()
 assert.equal(posts.length,2);assert.equal(posts[0].body.scanCode,code);assert.equal(posts[1].url.split('/').at(-1),'progress');assert.equal(posts[1].body.draftId,'d1');assert.equal(posts[1].body.expectedVersion,1);assert.equal(p.data.receipt.kind,'progress');assert.equal(p.data.receipt.id,'i1')
})
test('问题与已关闭工单保持独立状态，业主只可查看经服务端授权的确切关联工单',async()=>{
 const s=context('owner'),nav=[],linked={...issue,orderId:'w1',workOrder:{id:'w1',status:'closed',version:3}},other={...issue,id:'i2',orderId:'w2',workOrder:null}
 const p=mount(s,o=>good(o,o.url.includes('/api/observations?')?{yardId:'y1',observations:[]}:{...noIssue,issues:[linked,other],canObserve:false}),{navigateTo(o){nav.push(o.url)}})
 p.onLoad(query);await p.onShow()
 assert.match(p.data.issues[0].statusText,/待核实/);assert.match(p.data.issues[0].orderLink.statusText,/已关闭/);assert.equal(p.data.issues[1].orderLink,null)
 p.openLinkedOrder(evt({id:'i1',order:'w2'}));p.openLinkedOrder(evt({id:'i2',order:'w2'}));assert.equal(nav.length,0)
 p.openLinkedOrder(evt({id:'i1',order:'w1'}));assert.deepEqual(nav,['/pages/workorder-detail/index?yardId=y1&id=w1'])
})

test('独立明确问题结案：扫码禁止、手工确认真实源工单与双方版本、丢回执同编号、真实读回后才成功',async()=>{
 const s=context(),posts=[],base={...issue,orderId:'w1',workOrder:{id:'w1',status:'closed',version:3},allowedActions:['resolve','progress']}
 let current=base,resolution=null,lost=true
 const p=mount(s,o=>{
  const path=new URL(o.url).pathname
  if(o.method==='POST'){
   posts.push({...o.data})
   resolution={id:'resolution1',yardId:'y1',issueId:'i1',orderId:'w1',pointId:'p1',actorId:'m1',issueVersion:1,orderVersion:3,reason:o.data.reason,confirmedAt:'2026-12-29T00:00:00Z',sourceDigest:'a'.repeat(64),status:'resolved'}
   current={...base,status:'resolved',allowedActions:[]}
   if(lost){lost=false;return o.fail()}
   return good(o,{yardId:'y1',resolution,replayed:true})
  }
  if(path==='/api/issues/i1')return good(o,{yardId:'y1',issue:current})
  if(path==='/api/issues/i1/resolution')return good(o,{yardId:'y1',resolution})
  if(path==='/api/work-orders/w1')return good(o,{yardId:'y1',order:{id:'w1',yardId:'y1',pointId:'p1',issueId:'i1',state:'closed',version:3}})
  if(path==='/api/observations')return good(o,{yardId:'y1',observations:[]})
  return good(o,{...noIssue,issues:[current]})
 })
 p.onLoad(query);await p.onShow();assert.equal(p.data.issues[0].canResolve,false)
 await p.chooseResolve(evt({id:'i1'}));assert.equal(p.data.resolveDraft,null)
 p.onLoad({yardId:'y1',pointId:'p1',source:'manual'});await p.onShow();p.confirmManual()
 await p.chooseResolve(evt({id:'i1'}));assert.equal(p.data.resolveDraft.orderVersion,3)
 await p.submitResolve();assert.equal(posts.length,0)
 p.editResolve(evt({},'复查确认问题实际消除'));await p.submitResolve();assert.equal(posts.length,0)
 p.confirmResolve(evt({},['confirm']));await p.submitResolve()
 assert.equal(posts.length,1);assert.equal(p.data.resolvePending,true);assert.equal(p.data.receipt,null)
 await p.submitResolve();assert.equal(posts.length,2);assert.deepEqual(posts[0],posts[1]);assert.ok(posts[0].clientRequestId)
 assert.equal(p.data.resolvePending,false);assert.equal(p.data.issues[0].status,'resolved');assert.equal(p.data.receipt.kind,'issue-resolution');assert.equal(p.data.resolutionDetail.actorId,'m1')
})
test('已解决问题仅授权业主读取实际结案记录，错误工单回执不展示',async()=>{
 const s=context('owner'),linked={...issue,status:'resolved',allowedActions:[],orderId:'w1',workOrder:{id:'w1',status:'closed',version:3}}
 const record={id:'resolved1',yardId:'y1',pointId:'p1',issueId:'i1',orderId:'w1',actorId:'m1',issueVersion:1,orderVersion:3,reason:'实际已解决',confirmedAt:'2026-12-29T00:00:00Z',sourceDigest:'a'.repeat(64),status:'resolved'}
 let actual={...record,orderId:'wrong'}
 const p=mount(s,o=>good(o,o.url.endsWith('/resolution')?{yardId:'y1',resolution:actual}:o.url.includes('/api/observations?')?{yardId:'y1',observations:[]}:{...noIssue,issues:[linked],canObserve:false}))
 p.onLoad(query);await p.onShow();assert.equal(p.data.issues[0].canResolve,false)
 await p.openResolution(evt({id:'i1'}));assert.equal(p.data.resolutionDetail,null)
 actual=record;await p.openResolution(evt({id:'i1'}));assert.equal(p.data.resolutionDetail.reason,'实际已解决');assert.equal(p.data.resolutionDetail.actorId,'m1')
})
