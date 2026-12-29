const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const api=require('../utils/api'),{createState}=require('../utils/state'),{materializeOriginal}=require('../utils/private-original')
const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,1,2),sha=crypto.createHash('sha256').update(bytes).digest('hex')
const scope=[{code:'drain',description:'排水清理'}]
const o={id:'w1',yardId:'y1',pointId:'p1',issueId:'i1',originNumber:'i1',responsibleId:'m1',scope,state:'triage',quality:'unreviewed',finance:'pending',version:1,authorization:null,actualMinor:0,unapprovedMinor:0,expenseCount:0}
const draft={id:'d1',orderId:'w1',pointId:'p1',kind:'before',title:'现场处理前',orderVersion:1,state:'open',canWrite:true}
const meta={id:'a1',yardId:'y1',pointId:'p1',draftId:'d1',uploadedBy:'m1',uploaderRole:'manager',sha256:sha,bytes:bytes.length,mimeType:'image/png',receivedAt:'2026-12-29T10:00:00.000Z',capturedAt:null,captureSource:'camera',previewStatus:'not-generated',state:'upload-draft'}
const option={...meta,state:'submitted',orderId:'w1',kind:'before',title:'现场处理前'}
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
let counter=0
function setup(role='manager'){
 const original={request:api.request,requestId:api.requestId,baseUrl:api.baseUrl,buildHeaders:api.buildHeaders,home:api.home}
 const session=createState();session.acceptSession({token:'t'+(++counter),identity:{id:role==='manager'?'m1':'o1',name:'测试'},yards:[{id:'y1',name:'一院',roles:[role]},{id:'y2',name:'二院',roles:[role]}]});session.select('y1',role)
 let order=o,options=[],handler,wxRequest,files=new Map([['/tmp/camera.png',bytes.buffer]])
 const calls=[],fileCalls=[]
 global.getApp=()=>({session})
 global.wx={hideShareMenu(){},env:{USER_DATA_PATH:'/private'},chooseMedia(x){assert.deepEqual(x.sourceType,['camera']);x.success({tempFiles:[{tempFilePath:'/tmp/camera.png',size:bytes.length}]})},arrayBufferToBase64:b=>Buffer.from(b).toString('base64'),
 getFileSystemManager:()=>({stat(x){const f=files.get(x.path);f?x.success({stats:{size:f.byteLength}}):x.fail()},readFile(x){const f=files.get(x.filePath);f?x.success({data:f}):x.fail()},writeFile(x){files.set(x.filePath,x.data);x.success()},unlink(x){files.delete(x.filePath);x.success()},readdir(x){x.success({files:[...files.keys()].filter(p=>p.startsWith('/private/')).map(p=>p.slice(9))})}}),
 request(x){fileCalls.push(x.url);(wxRequest||((x)=>x.success({statusCode:200,data:bytes.buffer,header:{'Cache-Control':'private, no-store','Content-Type':'image/png'}})))(x)}}
 api.requestId=()=> 'req-'+(++counter);api.baseUrl=()=> 'https://example.invalid';api.buildHeaders=()=>({Authorization:'Bearer t'})
 function def(u,p){
  if(u==='/api/work-orders/w1')return {yardId:'y1',order,expenses:[],allowedActions:[],quotes:[],evidenceKinds:role==='manager'?['before']:[],evidenceOptions:options}
  if(u==='/api/work-orders/w1/evidence/drafts')return {yardId:'y1',draft}
  if(u.endsWith('/evidence-drafts/d1'))return {yardId:'y1',draft,attachments:[]}
  if(u.endsWith('/evidence-upload/d1'))return {yardId:'y1',receipt:meta}
  if(u.endsWith('/evidence-finalize/d1')){order={...o,version:2};options=[option];return {yardId:'y1',receipt:{order,attachmentId:'a1',kind:'before',submittedAt:'2026-12-29T10:01:00Z'}}}
  if(u.endsWith('/evidence-abandon/d1'))return {yardId:'y1',receipt:{draftId:'d1',state:'abandoned',originalsRetained:true}}
  if(u.endsWith('/evidence/a1/meta'))return {yardId:'y1',orderId:'w1',attachment:option}
  throw Error('unknown route '+u)
 }
 api.request=async(u,p={})=>{calls.push({url:u,method:p.method||'GET',data:p.data});return handler?handler(u,p,def):def(u,p)}
 function page(name='workorder-detail'){let d;global.Page=v=>d=v;const f=require.resolve('../pages/'+name+'/index');delete require.cache[f];require(f);const p={...d,data:JSON.parse(JSON.stringify(d.data)),setData(x){Object.assign(this.data,x)}};p.onLoad({yardId:'y1',id:'w1'});return p}
 return {page,calls,files,fileCalls,session,handle(f){handler=f},wxRequest(f){wxRequest=f},current(v,opt=[]){order=v;options=opt},done(){Object.assign(api,original);delete global.getApp;delete global.wx;delete global.Page}}
}
function select(p){p.evidenceKind(evt({id:'before'}));p.evidenceTitle(evt({},'现场处理前'))}
test('工单三段独立提交：相机只取camera，上传真实SHA，明确关联后工单版本+1',async()=>{
 const h=setup()
 try{const p=h.page();await p.onShow();select(p);await p.captureEvidence();const posts=h.calls.filter(x=>x.method==='POST');assert.equal(posts.length,2);assert.equal(posts[0].data.expectedVersion,1);assert.equal(posts[1].data.sha256,sha);assert.equal(posts[1].data.captureSource,'camera');assert.equal(posts[1].data.capturedAt,null);assert.equal(p.data.evidenceDraftView.status,'uploaded');assert.equal(p.data.order.version,1);await p.finalizeEvidence();assert.equal(p.data.order.version,2);assert.equal(p.data.evidencePending,false);assert.equal(p.data.evidenceOptions[0].id,'a1');assert.equal(new Set(h.calls.filter(x=>x.method==='POST').map(x=>x.data.clientRequestId)).size,3)}
 finally{h.done()}
})
test('上传回执丢失后重入用同草稿原件SHA读回，不需重复上传；最终关联回执重试不换版本',async()=>{
 const h=setup()
 try{let uploaded=false,finalized=false;h.handle((u,p,f)=>{if(u.endsWith('/evidence-upload/d1')){uploaded=true;throw Object.assign(Error('上传回执丢失'),{network:true})}if(u.endsWith('/evidence-drafts/d1')&&uploaded)return {yardId:'y1',draft,attachments:[meta]};if(u.endsWith('/evidence-finalize/d1')&&!finalized){finalized=true;throw Object.assign(Error('关联回执丢失'),{network:true})}return f(u,p)})
 const p=h.page();await p.onShow();select(p);await p.captureEvidence();assert.equal(p.data.evidenceDraftView.status,'uploading');p.onHide();const q=h.page();await q.onShow();await q.retryEvidence();assert.equal(q.data.evidenceDraftView.status,'uploaded');assert.equal(h.calls.filter(x=>x.url.endsWith('evidence-upload/d1')).length,1);await q.finalizeEvidence();assert.equal(q.data.evidenceDraftView.status,'finalizing');await q.retryEvidence();const f=h.calls.filter(x=>x.url.endsWith('evidence-finalize/d1'));assert.deepEqual(f[0].data,f[1].data);assert.equal(q.data.evidencePending,false)}
 finally{h.done()}
})
test('外院草稿回执不上传；切换院落后不可重试或看到旧照片',async()=>{
 const h=setup()
 try{h.handle((u,p,f)=>u.endsWith('/evidence/drafts')?{yardId:'y2',draft}:f(u,p));const p=h.page();await p.onShow();select(p);await p.captureEvidence();assert.equal(h.calls.filter(x=>x.method==='POST').length,1);assert.equal(p.data.evidenceDraftView.status,'creating');h.session.select('y2','manager');await p.retryEvidence();assert.equal(h.calls.filter(x=>x.method==='POST').length,1);await p.onShow();assert.equal(p.data.blocked,true);assert.equal(p.data.evidenceDraftView,null)}
 finally{h.done()}
})
test('真实版本冲突只允许以新鲜当前版本单独放弃旧草稿，不变更上传或关联；保留服务端原件',async()=>{
 const h=setup()
 try{let after=false;h.handle((u,p,f)=>{if(u.endsWith('/evidence-finalize/d1')){after=true;h.current({...o,version:2});throw Object.assign(Error('版本变化'),{status:409,code:'WORK_CONFLICT'})}if(u.endsWith('/evidence-drafts/d1')&&after)return {yardId:'y1',draft:{...draft,canWrite:false},attachments:[]};return f(u,p)})
 const p=h.page();await p.onShow();select(p);await p.captureEvidence();await p.finalizeEvidence();assert.equal(p.data.evidenceDraftView.status,'conflict');await p.reviewEvidenceConflict();assert.equal(p.data.evidenceDraftView.status,'conflict-abandon');await p.abandonEvidence();const ab=h.calls.find(x=>x.url.endsWith('/evidence-abandon/d1'));assert.equal(ab.data.expectedVersion,2);assert.equal(p.data.evidencePending,false);assert.match(p.data.receipt,/原件保留/)
 }finally{h.done()}
})
test('业主只能核权查看真实工单原件；私有缓存关闭/隐藏删除；无权限不显示照片',async()=>{
 const h=setup('owner')
 try{h.current(o,[option]);const p=h.page();await p.onShow();assert.deepEqual(p.data.evidenceKinds,[]);await p.captureEvidence();assert.equal(h.calls.filter(x=>x.method==='POST').length,0);await p.openOriginal(evt({id:'a1'}));assert.equal(h.fileCalls[0],'https://example.invalid/api/work-orders/w1/evidence/a1/original');const path=p.data.privateOriginal.path;assert.equal(h.files.has(path),true);assert.match(p.data.privateOriginal.previewText,/未生成独立预览/);p.onHide();assert.equal(h.files.has(path),false);const q=h.page();await q.onShow();h.handle((u,p,f)=>u.endsWith('/meta')?Promise.reject(Object.assign(Error('撤权'),{status:404})):f(u,p));await q.openOriginal(evt({id:'a1'}));assert.equal(q.data.privateOriginal,null);assert.match(q.data.evidenceError,/撤权/)}
 finally{h.done()}
})
test('共享私有原件 helper 保持巡查路由，工单路由严格验证ID',async()=>{
 const h=setup()
 try{const p=await materializeOriginal(wx,'https://example.invalid',{},option,()=> 'test',()=>true);assert.equal(h.fileCalls[0],'https://example.invalid/api/attachments/a1/original');await assert.rejects(()=>materializeOriginal(wx,'https://example.invalid',{},option,()=> 'test2',()=>true,'../other'));assert.equal(h.fileCalls.length,1)}
 finally{h.done()}
})
