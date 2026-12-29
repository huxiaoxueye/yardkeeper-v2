const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const root=path.resolve(__dirname,'..'),api=require('../utils/api'),{createState}=require('../utils/state')
const {yuanToMinor,money,chinaISO,validQuote,validReceipt}=require('../utils/v04-workorder')
const scope=[{code:'drain',description:'清除排水口落叶并试水'}]
const order={id:'w1',yardId:'y1',pointId:'p1',issueId:'i1',originNumber:'B-07',responsibleId:'m1',scope,state:'triage',quality:'unreviewed',finance:'pending',version:1,authorization:null,actualMinor:0,unapprovedMinor:0,expenseCount:0}
const auth={sourceType:'quote',sourceId:'q1',sourceVersion:1,scope,limitMinor:18000,reservedMinor:18000,consumedMinor:0,releasedMinor:0}
const quote={yardId:'y1',orderId:'w1',id:'q2',revision:2,authorId:'m1',approverId:'o1',scope:[...scope,{code:'grate',description:'更换格栅'}],lines:[{category:'labor',description:'清理',amountMinor:15000},{category:'travel',description:'交通',amountMinor:3000},{category:'material',description:'格栅',amountMinor:5000}],totalMinor:23000,oldLimitMinor:18000,expiresAt:'2098-12-30T00:00:00.000Z',state:'pending',reason:'现场增项',decidable:true}
const issue={id:'i1',yardId:'y1',pointId:'p1',pointName:'东侧排水口',originNumber:'B-07',title:'落叶堵塞',evidenceRefs:['before-1']}
const evidence=[{id:'before-1',kind:'before',yardId:'y1',pointId:'p1',orderId:'w1',title:'处理前照片'},{id:'expense-1',kind:'expense',yardId:'y1',pointId:'p1',orderId:'w1',title:'实际费用凭证'},{id:'completed-1',kind:'completion',yardId:'y1',pointId:'p1',orderId:'w1',title:'完成对比证据'},{id:'reconcile-1',kind:'reconciliation',yardId:'y1',pointId:'p1',orderId:'w1',title:'核账凭据'},{id:'resolve-1',kind:'dispute-resolution',yardId:'y1',pointId:'p1',orderId:'w1',title:'双方核对依据'},{id:'foreign',kind:'completion',yardId:'y2',pointId:'p1',orderId:'w1'}]
let serial=0
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
function harness(role='manager',opts={}){
 const original={request:api.request,requestId:api.requestId,navigate:api.navigate,relaunch:api.relaunch,home:api.home,entry:api.entry}
 const state=createState(),actor=opts.actor|| (role==='owner'?'o1':'m1')
 state.acceptSession({token:'s-'+(++serial),identity:{id:actor,name:'合成人员'},yards:[{id:'y1',name:'一院',roles:[role]},{id:'y2',name:'二院',roles:[role]}]});state.select('y1',role)
 const calls=[],nav=[]
 global.getApp=()=>({session:state});global.wx={hideShareMenu(){}}
 api.requestId=()=> 'req-'+(++serial);api.navigate=x=>nav.push(x);api.relaunch=x=>nav.push(x);api.home=()=>nav.push('home');api.entry=()=>nav.push('entry')
 const fixCounts=o=>({...o,expenseCount:o.actualMinor>0?(o.unapprovedMinor>0&&o.unapprovedMinor<o.actualMinor?2:1):0});let readOrder=fixCounts(opts.order||order),extra={...opts.extra}
 const def=(u,o)=>{
  if(o.method==='POST')throw Error('unexpected post '+u)
  if(u==='/api/work-orders')return {orders:[readOrder],allowedActions:opts.listActions||[],eligibleIssues:[issue],managers:[{id:'m1',name:'管家'}]}
  if(u==='/api/work-orders/w1')return {order:readOrder,expenses:[...(readOrder.actualMinor>readOrder.unapprovedMinor?[{expenseKey:'paid-1',amountMinor:readOrder.actualMinor-readOrder.unapprovedMinor,authorized:true}]:[]),...(readOrder.unapprovedMinor>0?[{expenseKey:'unpaid-1',amountMinor:readOrder.unapprovedMinor,authorized:false}]:[])],allowedActions:opts.actions||[],issue,quotes:opts.quotes||[],evidenceOptions:opts.evidence??evidence,...extra}
  throw Error('unexpected route '+u)
 }
 let handler=def
 api.request=async(u,o={})=>{calls.push({url:u,method:o.method||'GET',data:o.data,snapshot:o.snapshot});const result=await handler(u,o,def);return {yardId:'y1',...result}}
 function page(name,q={yardId:'y1',id:'w1'}){let d;global.Page=v=>d=v;const f=path.resolve(root,'pages',name,'index.js');delete require.cache[f];require(f);const p={...d,data:JSON.parse(JSON.stringify(d.data)),setData(x){Object.assign(this.data,x)}};p.onLoad(q);return p}
 return {state,calls,nav,page,read(o){readOrder=fixCounts(o)},extra(x){extra={...extra,...x}},handle(fn){handler=fn},posts(){return calls.filter(x=>x.method==='POST')},done(){Object.assign(api,original);delete global.getApp;delete global.wx;delete global.Page}}
}
test('V0.4 四页 JS JSON 原生静态可解析，WXML 事件均有定义，四页已正式注册',()=>{
 const names=['workorders','workorder-create','workorder-detail','workorder-quote'],registered=JSON.parse(fs.readFileSync(path.join(root,'app.json'))).pages
 assert.equal(names.filter(n=>registered.includes('pages/'+n+'/index')).length,4);assert.equal(registered.length,23)
 for(const n of names){const f=path.join(root,'pages',n),js=fs.readFileSync(path.join(f,'index.js'),'utf8'),xml=fs.readFileSync(path.join(f,'index.wxml'),'utf8'),helper=fs.readFileSync(path.join(root,'utils/v04-workorder.js'),'utf8')+fs.readFileSync(path.join(root,'utils/v04-workorder-evidence.js'),'utf8');new vm.Script(js);JSON.parse(fs.readFileSync(path.join(f,'index.json')));for(const [,m]of xml.matchAll(/bind(?:tap|change|input)="([\w]+)"/g))assert.match(js+'\n'+helper,new RegExp('\\b'+m+'\\s*\\('),n+':'+m)}
})
test('金额按整数分换算且界限精确；北京日期转UTC，错误日期拒绝；报价总额不一致拒绝',()=>{
 assert.equal(yuanToMinor('180.50'),18050);assert.equal(yuanToMinor('0'),0);assert.equal(yuanToMinor('180.005'),null);assert.equal(yuanToMinor('1e2'),null);assert.equal(yuanToMinor('1000000000.00'),100000000000);assert.equal(yuanToMinor('1000000000.01'),null);assert.equal(money(21000),'210.00')
 assert.equal(chinaISO('2026-12-30','10:00'),'2026-12-30T02:00:00.000Z');assert.equal(chinaISO('2026-02-30','10:00'),null)
 assert.equal(validQuote(quote),true);assert.equal(validQuote({...quote,totalMinor:18000}),false)
})
test('服务端未给 allowedActions 时无建单权限和执行入口，未知状态不构造资格',async()=>{
 const h=harness()
 try{const list=h.page('workorders',{});await list.onShow();assert.equal(list.data.canCreate,false);list.create();assert.equal(h.nav.length,0);const p=h.page('workorder-detail');await p.onShow();assert.equal(p.data.actionItems.length,0);p.choose(evt({id:'start'}));await p.submit();assert.equal(h.posts().length,0)}
 finally{h.done()}
})
test('问题来源必须来自当前院服务端清单；建单回执必须关联同一来源和点位',async()=>{
 const h=harness('manager',{listActions:['create']})
 try{
 const p=h.page('workorder-create',{yardId:'y1',issueId:'i1'});await p.onShow();assert.equal(p.data.issue.originNumber,'B-07')
 p.chooseManager(evt({},0));p.edit(evt({field:'scopeDescription'},scope[0].description));p.addScope();p.confirm(evt({},['yes']))
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,pointId:'other'}}}:f(u,o))
 await p.submit();assert.equal(p.data.pending,true);assert.equal(p.data.created,null)
 const first=h.posts()[0];assert.equal(first.url,'/api/issues/i1/to-work-order');assert.equal(first.data.issueId,undefined);assert.equal(first.data.scope[0].code,'work-1')
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order}}:f(u,o))
 await p.retry();assert.deepEqual(h.posts()[1].data,first.data);assert.equal(p.data.created.id,'w1');assert.match(p.data.receipt,/不等于授权/)
 }finally{h.done()}
})
test('编报价按完整范围、逐项整数分和明确截止提交，仅保存草稿，不把新增当授权',async()=>{
 const h=harness('manager',{order:{...order,authorization:auth,state:'in-progress'},actions:['create-quote']})
 try{
 const p=h.page('workorder-quote');await p.onShow();p.change(evt({field:'newScope'},'更换格栅'));p.addScope()
 p.chooseCategory(evt({id:'labor'}));p.change(evt({field:'lineDescription'},'人工及清理'));p.change(evt({field:'lineYuan'},'180.00'));p.addLine()
 p.chooseCategory(evt({id:'material'}));p.change(evt({field:'lineDescription'},'格栅'));p.change(evt({field:'lineYuan'},'50'));p.addLine()
 assert.equal(p.data.totalMinor,23000);assert.equal(p.data.differenceText,'+50.00')
 p.expDate(evt({},'2098-12-30'));p.expTime(evt({},'10:00'));p.change(evt({field:'reason'},'新增格栅'));await p.draft();assert.equal(h.posts().length,0)
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:2,state:'progress-paused',authorization:auth},quoteId:'q2',revision:2,oldLimitMinor:18000,newTotalMinor:23000,changeMinor:5000}}:f(u,o))
 p.confirmDraft(evt({},['yes']));await p.draft();const post=h.posts()[0];assert.equal(post.url,'/api/work-orders/w1/quotes');assert.equal(post.data.expectedVersion,1);assert.equal(post.data.lines[1].amountMinor,5000);assert.equal(post.data.scope[0].code,'drain');assert.equal(post.data.expiresAt,'2098-12-30T02:00:00.000Z')
 }finally{h.done()}
})
test('同版二次明确批准方可提交，旧版和本人报价不能自批；上限180→230差额50',async()=>{
 const h=harness('owner',{order:{...order,version:8,state:'progress-paused',authorization:auth},actions:['decide-quote','ask-quote'],quotes:[{...quote,id:'self',authorId:'o1'}, {...quote,id:'old',revision:1,state:'superseded'},quote]})
 try{
 const p=h.page('workorder-quote');await p.onShow()
 assert.equal(p.data.quotes[0].canDecide,false);assert.equal(p.data.quotes[1].canDecide,false);assert.equal(p.data.quotes[2].canDecide,true);assert.equal(p.data.quotes[2].oldText,'180.00');assert.equal(p.data.quotes[2].changeText,'+50.00')
 p.choose(evt({id:'self',action:'approved'}));p.confirmDecision(evt({},['yes']));await p.submitDecision();assert.equal(h.posts().length,0)
 p.choose(evt({id:'q2',action:'approved'}));await p.submitDecision();assert.equal(h.posts().length,0)
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:9,state:'ready',scope:quote.scope,authorization:{...auth,sourceId:'q2',sourceVersion:2,scope:quote.scope,limitMinor:23000,reservedMinor:23000}},quoteId:'q2',revision:2,authorized:true,payment:false,approvedBy:'o1',limitMinor:23000}}:f(u,o))
 p.confirmDecision(evt({},['yes']));await p.submitDecision();const req=h.posts()[0];assert.equal(req.url,'/api/work-orders/w1/quotes/q2/decide');assert.equal(req.data.decision,'approved');assert.equal(req.data.revision,2);assert.equal(req.data.expectedVersion,8);assert.equal(req.data.quoteId,undefined);assert.match(p.data.receipt,/没有在线扣款/)
 }finally{h.done()}
})
test('询问提交回执明确未授权，不因查看或消息批准；过期报价禁止决定',async()=>{
 const h=harness('owner',{order:{...order,version:3},actions:['decide-quote','ask-quote'],quotes:[{...quote,id:'expired',expiresAt:'2000-01-01T00:00:00.000Z'},quote]})
 try{
 const p=h.page('workorder-quote');await p.onShow();assert.equal(p.data.quotes[0].canDecide,false);p.choose(evt({id:'q2',action:'ask'}));p.question(evt({},'费用明细？'));await p.submitDecision();assert.equal(h.posts().length,0)
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:4},quoteId:'q2',questionId:'question-1',authorization:false,payment:false}}:f(u,o))
 p.confirmDecision(evt({},['yes']));await p.submitDecision();assert.equal(h.posts()[0].url,'/api/work-orders/w1/quotes/q2/ask');assert.equal(h.posts()[0].data.question,'费用明细？');assert.equal(h.posts()[0].data.decision,undefined)
 }finally{h.done()}
})
test('实际费用必须服务端真实凭据，范围外与超额度仅登记待核对；不能伪造证据ID',async()=>{
 const h=harness('manager',{order:{...order,version:4,state:'in-progress',authorization:auth},actions:['record-expense']})
 try{
 const p=h.page('workorder-detail');await p.onShow();assert.ok(!p.data.evidenceOptions.some(x=>x.id==='foreign'));p.choose(evt({id:'record-expense'}))
 p.chooseScope(evt({},0));p.chooseCategory(evt({id:'material'}));p.edit(evt({field:'expenseYuan'},'210'));p.expenseDate(evt({},'2026-12-01'));p.expenseTime(evt({},'10:00'));p.chooseEvidence(evt({id:'fake'}));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts().length,0)
 p.outsideScope();p.chooseEvidence(evt({id:'expense-1'}))
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:5,state:'in-progress',authorization:auth,actualMinor:21000,unapprovedMinor:21000,expenseCount:1},expenseKey:o.data.expenseKey,authorized:false,actualAmountMinor:21000}}:f(u,o))
 p.confirm(evt({},['yes']));await p.submit();const post=h.posts()[0];assert.equal(post.data.amountMinor,21000);assert.equal(post.data.evidenceRef,'expense-1');assert.match(post.data.scopeCode,/^unclassified-/);assert.match(p.data.receipt,/未获授权/)
 }finally{h.done()}
})
test('没有真实完工证据不展示完工动作；声明无费用须零上限、零实际费用',async()=>{
 for(const options of [{evidence:[]},{evidence}]){const h=harness('manager',{order:{...order,version:5,state:'in-progress',authorization:auth},actions:['complete'],...options})
 try{const p=h.page('workorder-detail');await p.onShow();assert.equal(p.data.actionItems.length,options.evidence.length?1:0);p.choose(evt({id:'complete'}));p.edit(evt({field:'summary'},'处理后复查'));p.noFee(evt({id:'yes'}));p.completionRefs(evt({},['completed-1','foreign']));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts().length,0)}finally{h.done()}}
})
test('质量确认独立于费用核账，待验收工单确认后仍不得提前结账/关闭',async()=>{
 const h=harness('owner',{order:{...order,version:6,state:'completion-pending',quality:'review-required',authorization:auth},actions:['review-quality','close'],extra:{completions:[{revision:2,summary:'完成',evidenceRefs:['completed-1']}]}})
 try{
 const p=h.page('workorder-detail');await p.onShow();assert.ok(!p.data.actionItems.some(x=>x.id==='close'));p.choose(evt({id:'review-quality'}));p.quality(evt({id:'rework'}));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts().length,0)
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:7,state:'quality-confirmed',quality:'accepted',finance:'pending',authorization:auth},completionRevision:2,qualityKind:'owner'}}:f(u,o))
 p.quality(evt({id:'accepted'}));p.confirm(evt({},['yes']));await p.submit();const post=h.posts()[0];assert.equal(post.url,'/api/work-orders/w1/review');assert.equal(post.data.completionRevision,2);assert.equal(post.data.decision,'accepted')
 }finally{h.done()}
})
test('费用异议未解决及未授权实支不可核账；核账按实际210元非批准230元',async()=>{
 const approved={...auth,limitMinor:23000,consumedMinor:21000,reservedMinor:2000}
 const h=harness('manager',{order:{...order,version:10,state:'quality-confirmed',quality:'accepted',finance:'disputed',authorization:approved,actualMinor:21000},actions:['reconcile','close']})
 try{
 const p=h.page('workorder-detail');await p.onShow();assert.equal(p.data.actionItems.some(x=>x.id==='close'),false);p.choose(evt({id:'reconcile'}));p.chooseEvidence(evt({id:'reconcile-1'}));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts().length,0)
 p.chooseResolution(evt({id:'resolve-1'}));p.confirm(evt({},['yes']))
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:11,state:'quality-confirmed',quality:'accepted',finance:'reconciled',authorization:approved,actualMinor:21000,expenseCount:1},reconciliationId:'r1',actualTotalMinor:21000}}:f(u,o))
 await p.submit();const post=h.posts()[0];assert.equal(post.data.actualTotalMinor,21000);assert.equal(post.data.evidenceRef,'reconcile-1');assert.equal(post.data.resolutionRef,'resolve-1')
 }finally{h.done()}
})
test('结清回执必须 payment:false；无结清或质量认可不能关闭',async()=>{
 const approved={...auth,limitMinor:23000,consumedMinor:21000,reservedMinor:2000},o={...order,version:11,state:'quality-confirmed',quality:'accepted',finance:'reconciled',authorization:approved,actualMinor:21000}
 const h=harness('owner',{order:o,actions:['confirm-settlement','close'],extra:{reconciliations:[{id:'r1',totalMinor:21000,current:true}]}})
 try{
 const p=h.page('workorder-detail');await p.onShow();assert.equal(p.data.actionItems.some(x=>x.id==='close'),false);p.choose(evt({id:'confirm-settlement'}));p.confirm(evt({},['yes']))
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:12,state:'quality-confirmed',quality:'accepted',finance:'settled',authorization:{...approved,reservedMinor:0,releasedMinor:2000},actualMinor:21000,expenseCount:1},reconciliationId:'r1',actualTotalMinor:21000,payment:true}}:f(u,o))
 await p.submit();assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'')
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:12,state:'quality-confirmed',quality:'accepted',finance:'settled',authorization:{...approved,reservedMinor:0,releasedMinor:2000},actualMinor:21000,expenseCount:1},reconciliationId:'r1',actualTotalMinor:21000,payment:false}}:f(u,o))
 await p.retry();assert.deepEqual(h.posts()[0].data,h.posts()[1].data);assert.match(p.data.receipt,/未扣款/)
 }finally{h.done()}
})
test('网络失败同编号重试，切换院落后无旧稿提交；版本冲突必须刷新，不自动重发',async()=>{
 const h=harness('owner',{order:{...order,version:2,authorization:auth},actions:['dispute-fee']})
 try{
 const p=h.page('workorder-detail');await p.onShow();p.choose(evt({id:'dispute-fee'}));p.edit(evt({field:'reason'},'核对人工'));p.confirm(evt({},['yes']))
 h.handle((u,o,f)=>o.method==='POST'?Promise.reject(Object.assign(Error('网络中断'),{network:true})):f(u,o))
 await p.submit();assert.equal(p.data.pending,true);const first=h.posts()[0]
 h.state.select('y2','owner');await p.retry();await p.onShow();assert.equal(p.data.blocked,true);assert.equal(h.posts().length,1);assert.equal(p.data.order,null)
 h.state.select('y1','owner');const again=h.page('workorder-detail');await again.onShow();assert.equal(again.data.pending,true)
 h.handle((u,o,f)=>o.method==='POST'?Promise.reject(Object.assign(Error('版本变化'),{status:409,code:'WORK_CONFLICT'})):f(u,o))
 await again.retry();assert.deepEqual(h.posts()[1].data,first.data);assert.equal(again.data.conflict,true)
 h.read({...order,version:3,authorization:auth});await again.reviewConflict();assert.equal(again.data.pending,false);assert.equal(again.data.order.version,3);assert.equal(h.posts().length,2)
 }finally{h.done()}
})
test('报价草稿需明确提交版本，成功 pending 回执仍然不授权；拒绝新报价保留原授权',async()=>{
 const manager=harness('manager',{actions:['submit-quote'],quotes:[{...quote,state:'draft',decidable:false}]})
 try{
 const p=manager.page('workorder-quote');await p.onShow();p.choose(evt({id:'q2',action:'submit'}));await p.submitDecision();assert.equal(manager.posts().length,0)
 manager.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:2,state:'waiting-authorization'},quoteId:'q2',revision:2,state:'pending',authorization:false}}:f(u,o));p.confirmDecision(evt({},['yes']));await p.submitDecision();assert.equal(manager.posts()[0].url,'/api/work-orders/w1/quotes/q2/submit');assert.equal(manager.posts()[0].data.revision,2)
 }finally{manager.done()}
 const owner=harness('owner',{order:{...order,version:2,state:'progress-paused',authorization:auth},actions:['decide-quote'],quotes:[quote]})
 try{const p=owner.page('workorder-quote');await p.onShow();p.choose(evt({id:'q2',action:'rejected'}));p.decisionReason(evt({},'只执行旧范围'));p.confirmDecision(evt({},['yes']));owner.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:3,state:'progress-paused',authorization:auth},quoteId:'q2',revision:2,authorized:false,oldAuthorizationPreserved:true}}:f(u,o));await p.submitDecision();assert.equal(owner.posts()[0].data.decision,'rejected');assert.match(p.data.receipt,/不代表新范围获授权/)}
 finally{owner.done()}
})
test('合同内明确派工、开始处理、完工分别带版本，真实证据且无费用选择必须明确',async()=>{
 const grant={id:'g1',yardId:'y1',pointId:'p1',pricingKind:'included',version:1,scope,feeLimitMinor:0,label:'已确认合同'}
 const zeroAuth={sourceType:'contract',sourceId:'g1',sourceVersion:1,scope,limitMinor:0,reservedMinor:0,consumedMinor:0,releasedMinor:0}
 const h=harness('manager',{actions:['dispatch-contract','start','complete'],extra:{grants:[grant]}})
 try{
 let current={...order}
 h.handle((u,o,f)=>{
 if(o.method==='POST'&&u.endsWith('/dispatch-contract')){current={...current,version:2,state:'ready',authorization:zeroAuth};h.read(current);return {receipt:{order:current}}}
 if(o.method==='POST'&&u.endsWith('/start')){current={...current,version:3,state:'in-progress'};h.read(current);return {receipt:{order:current}}}
 if(o.method==='POST'&&u.endsWith('/complete')){current={...current,version:4,state:'completion-pending',quality:'review-required',finance:'not-required'};h.read(current);return {receipt:{order:current,completionRevision:1}}}
 return f(u,o)
 })
 const p=h.page('workorder-detail');await p.onShow();p.choose(evt({id:'dispatch-contract'}));p.chooseGrant(evt({},0));p.edit(evt({field:'limitYuan'},'0'));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts()[0].data.limitMinor,0);assert.equal(p.data.order.state,'ready')
 p.choose(evt({id:'start'}));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts()[1].data.expectedVersion,2);assert.equal(p.data.order.state,'in-progress')
 p.choose(evt({id:'complete'}));p.edit(evt({field:'summary'},'已实际清理并试水'));p.completionRefs(evt({},['completed-1']));p.noFee(evt({id:'yes'}));p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts()[2].data.expectedVersion,3);assert.deepEqual(h.posts()[2].data.evidenceRefs,['completed-1']);assert.equal(p.data.order.quality,'review-required');assert.equal(p.data.order.finance,'not-required')
 }finally{h.done()}
})
test('质量认可且结清、余占额归零才允许关闭；主动费用异议独立保持质量',async()=>{
 const closedAuth={...auth,limitMinor:23000,reservedMinor:0,consumedMinor:21000,releasedMinor:2000}
 const h=harness('owner',{order:{...order,version:8,state:'quality-confirmed',quality:'accepted',finance:'pending',authorization:{...auth},actualMinor:0},actions:['dispute-fee','close']})
 try{const p=h.page('workorder-detail');await p.onShow();assert.equal(p.data.actionItems.some(x=>x.id==='close'),false);p.choose(evt({id:'dispute-fee'}));p.edit(evt({field:'reason'},'费用凭据需核对'));p.confirm(evt({},['yes']));h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:9,state:'quality-confirmed',quality:'accepted',finance:'disputed',authorization:auth},disputeId:'d1'}}:f(u,o));await p.submit();assert.equal(h.posts()[0].url,'/api/work-orders/w1/dispute')
 h.read({...order,version:12,state:'quality-confirmed',quality:'accepted',finance:'settled',authorization:closedAuth,actualMinor:21000});await p.refresh();assert.equal(p.data.actionItems.some(x=>x.id==='close'),true);p.choose(evt({id:'close'}));p.confirm(evt({},['yes']))
 h.handle((u,o,f)=>o.method==='POST'?{receipt:{order:{...order,version:13,state:'closed',quality:'accepted',finance:'settled',authorization:closedAuth,actualMinor:21000}}}:f(u,o));await p.submit();assert.equal(h.posts()[1].url,'/api/work-orders/w1/close');assert.equal(h.posts()[1].data.expectedVersion,12)
 }finally{h.done()}
})
test('主页待决定工单只采纳本院真实角色投影，明确转工单而不是旧服务请求；无动作写入',()=>{
 const {rows}=require('../utils/view')
 const list=rows([{id:'w1:quote',kind:'work-order',yardId:'y1',orderId:'w1',decisionType:'quote',status:'pending-quote',amountMinor:23000,title:'东侧排水口'},{id:'foreign:quote',kind:'work-order',yardId:'y2',orderId:'foreign',decisionType:'quote',status:'pending-quote',amountMinor:100,title:'外院隐私'},{id:'missing',kind:'work-order',orderId:'missing',decisionType:'quote',status:'pending-quote',amountMinor:100,title:'缺院号'}],'y1')
 assert.equal(list.length,1);assert.equal(list[0].requestId,'');assert.equal(list[0].workOrderId,'w1');assert.match(list[0].detail,/230\.00/)
 const h=harness('owner');try{const p=h.page('home',{});p.setData({sections:[{key:'pending',items:list}]});p.openWorkDecision(evt({id:'foreign',type:'quote'}));assert.equal(h.nav.length,0);p.openWorkDecision(evt({id:'w1',type:'quote'}));assert.equal(h.nav[0],'/pages/workorder-detail/index?yardId=y1&id=w1');assert.equal(h.posts().length,0)}finally{h.done()}
})
test('同一分钟的实际即时费用可明确选择精确设备时刻，历史分钟仍按原时刻不后移',async()=>{
 const start='2026-12-29T11:12:21.400Z',actual='2026-12-29T11:12:38.520Z',current=Date.now,approved={...auth,sourceId:'q2',sourceVersion:2,limitMinor:23000,reservedMinor:23000}
 const h=harness('manager',{order:{...order,version:4,state:'in-progress',authorization:approved,startedAt:start},actions:['record-expense']})
 try{
  Date.now=()=>Date.parse(actual)
  const p=h.page('workorder-detail');await p.onShow()
  p.choose(evt({id:'record-expense'}));p.chooseScope(evt({},0));p.chooseCategory(evt({id:'labor'}));p.edit(evt({field:'expenseYuan'},'210'));p.chooseEvidence(evt({id:'expense-1'}))
  p.expenseNow();assert.equal(p.data.expenseExactAt,actual);assert.match(p.data.expenseExactText,/19:12:38\.520/)
  assert.ok(Date.parse(p.data.expenseExactAt)>Date.parse(start))
  p.expenseDate(evt({},'2026-12-29'));p.expenseTime(evt({},'19:12'));assert.equal(p.data.expenseTimeMode,'history');assert.equal(p.data.expenseExactAt,'')
  const first=p.data.expenseDate+'T'+p.data.expenseTime;assert.equal(first,'2026-12-29T19:12')
  h.handle((u,opts,f)=>opts.method==='POST'?{receipt:{order:{...order,version:5,state:'in-progress',authorization:approved,actualMinor:21000,unapprovedMinor:21000,expenseCount:1},expenseKey:opts.data.expenseKey,authorized:false,actualAmountMinor:21000}}:f(u,opts))
  p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts()[0].data.incurredAt,'2026-12-29T11:12:00.000Z');assert.match(p.data.receipt,/未获授权/)
  p.choose(evt({id:'record-expense'}));p.chooseScope(evt({},0));p.chooseCategory(evt({id:'labor'}));p.edit(evt({field:'expenseYuan'},'210'));p.chooseEvidence(evt({id:'expense-1'}));p.expenseNow()
  Date.now=()=>Date.parse('2026-12-29T11:12:45.000Z')
  h.handle((u,opts,f)=>opts.method==='POST'?{receipt:{order:{...order,version:5,state:'in-progress',authorization:{...approved,reservedMinor:2000,consumedMinor:21000},actualMinor:21000,unapprovedMinor:0,expenseCount:1},expenseKey:opts.data.expenseKey,authorized:true,actualAmountMinor:21000}}:f(u,opts))
  p.confirm(evt({},['yes']));await p.submit();assert.equal(h.posts()[1].data.incurredAt,actual);assert.equal(p.data.pending,false)
 }finally{Date.now=current;h.done()}
})
