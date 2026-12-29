const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const root=path.resolve(__dirname,'..')
const api=require('../utils/api'),u=require('../utils/v05-report'),{createState}=require('../utils/state')
let counter=0
const month='2026-11',digest='a'.repeat(64),ref='b'.repeat(64),ref2='c'.repeat(64),ref3='d'.repeat(64)
const countKeys='observations actuallyInspected normal notInspected otherRecorded unknownOutcome unknownTime backfilled correctedHistorical plannedCurrentMonth reviewedTasks notInspectedTasks unrecordedTasks inconsistentTaskStates unreviewedWithObservation pausedTasks cancelledTasks overdueCarryoverTasks newIssues openIssuesSnapshot openIssuesFromEarlierMonths newIssuesResolvedBySnapshot openWorkOrdersSnapshot'.split(' ')
const moneyKeys='actualMinor includedActualMinor extraActualMinor unknownScopeActualMinor unapprovedActualMinor authorizedActualMinor expenseCount settlementCount settlementConfirmedMinor priorMonthExpenseSettlementMinor expenseWithPendingFinanceMinor'.split(' ')
const counts={...Object.fromEntries(countKeys.map(x=>[x,0])),observations:2,actuallyInspected:1,normal:1,notInspected:1,openIssuesSnapshot:1}
const money={...Object.fromEntries(moneyKeys.map(x=>[x,0])),actualMinor:21000,extraActualMinor:21000,authorizedActualMinor:21000,expenseCount:1,settlementCount:1,settlementConfirmedMinor:21000,priorMonthExpenseSettlementMinor:21000}
const sources=[{ref,type:'expense',entityId:'work1',entryId:'fee1',amountMinor:21000,pointId:'point1',businessDate:'2026-11-12',authorization:'authorized',billingKind:'extra',financeState:'settled'},{ref:ref2,type:'settlement',entityId:'work1',entryId:'settle1',priorMonthExpenseMinor:21000,amountMinor:21000,state:'confirmed-not-online-payment',businessDate:'2026-11-28'},{ref:ref3,type:'observation',entityId:'obs1',entryId:'',pointId:'point1',state:'active',outcome:'not-inspected',businessDate:'2026-11-12',timeKnown:false,photos:{available:['photo1'],rejected:0}}]
const content={month,periodStart:month+'-01',periodEndExclusive:'2026-12-01',timezone:'Asia/Shanghai',stateBasis:'当前记录快照',counts,money,observationNotice:'未能检查不代表正常',sources}
const published={yardId:'y1',id:'r1',month,revision:1,state:'published',asOf:'2026-12-01T00:00:00.000Z',publishedAt:'2026-12-01T01:00:00.000Z',contentDigest:digest,content}
const draft={...published,id:'r2',revision:2,state:'draft',publishedAt:null}
const head=r=>{const {content,...x}=r;return x}
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
function harness(role='owner'){
 const old={request:api.request,navigate:api.navigate,requestId:api.requestId,entry:api.entry,home:api.home,baseUrl:api.baseUrl}
 const state=createState()
 state.acceptSession({token:'token-'+(++counter),identity:{id:role==='manager'?'m1':'o1',name:'合成人员'},yards:[{id:'y1',name:'示例院甲',roles:[role]},{id:'y2',name:'示例院乙',roles:[role]}]});state.select('y1',role)
 const calls=[],nav=[],copies=[],wxCalls=[]
 global.getApp=()=>({session:state})
 global.wx={hideShareMenu(){},setClipboardData(o){copies.push(o.data);o.success?.()},request(o){wxCalls.push(o);o.success({statusCode:200,header:{'content-type':'text/csv; charset=utf-8'},data:u.exportCsv(published)})}}
 api.requestId=()=> 'req-'+(++counter);api.entry=()=>nav.push('entry');api.home=()=>nav.push('home');api.navigate=url=>nav.push(url);api.baseUrl=()=> 'http://127.0.0.1'
 const exp=()=>u.projection(published)
 function def(p,o){
  if(p.startsWith('/api/reports?'))return {yardId:'y1',reports:p.endsWith(month)?[head(published),...(role==='manager'?[head(draft)]:[])]:[]}
  if(p==='/api/reports/r1')return {yardId:'y1',report:published}
  if(p==='/api/reports/r2')return {yardId:'y1',report:draft}
  if(p==='/api/reports/r1/source/'+ref3)return {yardId:'y1',source:sources[2]}
  if(p==='/api/observations/obs1')return {yardId:'y1',observation:{id:'obs1',yardId:'y1',pointId:'point1',result:'not-inspected',businessDate:'2026-11-12',version:1,note:'无法检查原因'}}
  if(p==='/api/attachments/photo1')return {yardId:'y1',attachment:{id:'photo1',yardId:'y1',pointId:'point1',sha256:'e'.repeat(64),bytes:100,mimeType:'image/png',capturedAt:null,receivedAt:'2026-11-12T00:00:00.000Z',state:'attached',previewStatus:'not-generated'}}
  if(p==='/api/reports/r1/export?format=json')return exp()
  if(o.method==='POST')throw Error('unexpected write '+p)
  throw Error('unexpected read '+p)
 }
 let handler=def,latest=null
 api.request=async(p,o={})=>{calls.push({path:p,...o});let x=await handler(p,o,def)
 if(o.method==='POST'&&x?.report){x={yardId:'y1',currentReport:head(x.report),...x};if(x.report.yardId==='y1')latest=x.currentReport.state==='superseded'?{...x.report,state:'superseded'}:x.report}
 if(o.method!=='POST'&&latest&&p.startsWith('/api/reports?'))x={...x,reports:x.reports.map(v=>v.id===latest.id?head(latest):v)}
 if(o.method!=='POST'&&latest&&p==='/api/reports/'+latest.id)x={yardId:'y1',report:latest}
 return x}
 function page(q={}){
  let d;global.Page=x=>d=x;const file=path.join(root,'pages/reports/index.js');delete require.cache[file];require(file)
  const p={...d,data:JSON.parse(JSON.stringify(d.data)),setData(v){Object.assign(this.data,v)}};p.onLoad(q);return p
 }
 async function open(p){await p.onShow();await p.changeMonth(evt({},month));await p.openReport(evt({id:'r1'}))}
 return {state,calls,nav,copies,wxCalls,page,open,exp,handle(x){handler=x},writes(){return calls.filter(x=>x.method==='POST')},done(){Object.assign(api,old);delete global.getApp;delete global.Page;delete global.wx}}
}
test('01 native page scripts, declared route and all WXML event handlers parse',()=>{
 const page=path.join(root,'pages/reports')
 const js=fs.readFileSync(path.join(page,'index.js'),'utf8'),xml=fs.readFileSync(path.join(page,'index.wxml'),'utf8')
 new vm.Script(js);JSON.parse(fs.readFileSync(path.join(page,'index.json')))
 for(const [,name] of xml.matchAll(/bind(?:tap|change|input)="([\w]+)"/g))assert.match(js,new RegExp('\\b'+name+'\\s*\\('))
 assert.ok(JSON.parse(fs.readFileSync(path.join(root,'app.json'))).pages.includes('pages/reports/index'))
 assert.match(fs.readFileSync(path.join(root,'pages/home/index.wxml'),'utf8'),/bindtap="reports"/)
 assert.match(xml,/非线上|不发起微信扣款/);assert.match(xml,/不代表正常/);assert.match(xml,/尚未.*联调/)
})
test('02 owner published only, no mutation, scope mismatch fail closed',async()=>{
 const h=harness()
 try{
  const p=h.page();await h.open(p);assert.equal(p.data.selected.actualText,'210.00 元');assert.equal(p.data.selected.settlementText,'210.00 元')
  assert.equal(p.data.selected.content.counts.notInspected,1);assert.match(p.data.selected.notice,/不代表正常/)
  p.preview();p.confirmPublish(evt({},['publish']));await p.publish();assert.equal(h.writes().length,0)
  const wrong=h.page({yardId:'y2'});await wrong.onShow();assert.equal(wrong.data.blocked,true)
  h.handle((p,o,f)=>p.startsWith('/api/reports?')?{yardId:'y1',reports:[head(draft)]}:f(p,o))
  const q=h.page();await q.onShow();assert.equal(q.data.blocked,true);assert.equal(q.data.reports.length,0)
 }finally{h.done()}
})
test('03 manager preview and explicit publish, exact receipt validation',async()=>{
 const h=harness('manager')
 try{
  const p=h.page();await p.onShow();await p.changeMonth(evt({},month))
  h.handle((q,o,f)=>o.method==='POST'&&q==='/api/reports/preview'?{report:draft}:o.method==='POST'?{report:{...draft,state:'published',publishedAt:published.publishedAt}}:f(q,o))
  await p.preview();assert.equal(h.writes().length,1);assert.equal(p.data.selected.state,'draft');assert.match(p.data.receipt,/尚未发布/)
  await p.publish();assert.equal(h.writes().length,1)
  p.confirmPublish(evt({},['publish']));await p.publish()
  assert.equal(h.writes().length,2);assert.equal(h.writes()[1].data.expectedDigest,digest);assert.equal(h.writes()[1].data.confirm,true)
  assert.equal(p.data.selected.state,'published');assert.match(p.data.receipt,/发布回执/)
 }finally{h.done()}
})
test('04 network/lost receipt same client key across navigation; version mismatch stays pending',async()=>{
 const h=harness('manager')
 try{
  const p=h.page();await p.onShow();await p.changeMonth(evt({},month))
  h.handle((q,o,f)=>o.method==='POST'?Promise.reject(Error('网络失败')):f(q,o))
  await p.preview();assert.equal(p.data.pending,true);const original=h.writes()[0].data
  p.onHide()
  const fresh=h.page();await fresh.onShow();assert.equal(fresh.data.month,month);assert.equal(fresh.data.pending,true)
  h.handle((q,o,f)=>o.method==='POST'?{report:{...draft,yardId:'y2'}}:f(q,o))
  await fresh.retry();assert.equal(fresh.data.pending,true);assert.equal(fresh.data.selected,null);assert.deepEqual(h.writes().at(-1).data,original)
  h.handle((q,o,f)=>o.method==='POST'?{report:draft,replayed:true}:f(q,o))
  await fresh.retry();assert.equal(fresh.data.pending,false);assert.equal(fresh.data.selected.id,'r2');assert.deepEqual(h.writes().at(-1).data,original)
 }finally{h.done()}
})
test('05 stale report conflict no success or implicit approval',async()=>{
 const h=harness('manager')
 try{
  const p=h.page();await p.onShow();await p.changeMonth(evt({},month))
  h.handle((q,o,f)=>o.method==='POST'&&q==='/api/reports/preview'?{report:draft}:o.method==='POST'?Promise.reject(Object.assign(Error('预览后实际记录变化'),{status:409,code:'REPORT_CONFLICT'})):f(q,o))
  await p.preview();p.confirmPublish(evt({},['publish']));await p.publish()
  assert.equal(p.data.pending,false);assert.equal(p.data.selected,null);assert.equal(p.data.publishConfirmed,false);assert.match(p.data.error,/变化/);assert.equal(p.data.receipt,'')
 }finally{h.done()}
})
test('06 actual source detail, observation original record and photo metadata via authorized GET',async()=>{
 const h=harness()
 try{
  const p=h.page();await h.open(p);await p.openSource(evt({ref:ref3}))
  assert.equal(p.data.source.entityId,'obs1');assert.equal(p.data.source.photoCount,1)
  await p.openOriginal();assert.equal(p.data.original.id,'obs1');assert.match(p.data.original.statusText,/未能检查/)
  await p.openPhoto(evt({id:'photo1'}));assert.equal(p.data.photo.id,'photo1');assert.equal(p.data.photo.capturedAt,'时间未知')
  const count=h.calls.length;await p.openPhoto(evt({id:'unrelated'}));assert.equal(h.calls.length,count)
  p.closeSource();assert.equal(p.data.photo,null);assert.equal(p.data.original,null)
 }finally{h.done()}
})
test('07 stale scope/cross-yard results do not display or publish',async()=>{
 const h=harness()
 try{
  const p=h.page();await p.onShow();await p.changeMonth(evt({},month))
  let resolve
  h.handle((q,o,f)=>q==='/api/reports/r1'?new Promise(r=>{resolve=r}):f(q,o))
  const opening=p.openReport(evt({id:'r1'}));h.state.select('y2','owner');p.onHide();resolve({report:published});await opening
  assert.equal(p.data.selected,null);await p.onShow();assert.equal(p.data.blocked,true)
  assert.equal(h.writes().length,0)
 }finally{h.done()}
})
test('08 redacted JSON and CSV: validate versions, explicit clipboard only, never automatic file',async()=>{
 const h=harness()
 try{
  const p=h.page();await h.open(p);await p.exportReport(evt({format:'json'}))
  assert.equal(p.data.exportFormat,'JSON');assert.match(p._exportText,/21000/);assert.equal(h.copies.length,0)
  p.copyExport();assert.equal(h.copies.length,1)
  await p.exportReport(evt({format:'csv'}));assert.equal(p.data.exportFormat,'CSV');assert.equal(h.wxCalls.length,1);assert.equal(h.wxCalls[0].header['X-Yard-Id'],'y1');assert.equal(h.wxCalls[0].header['X-Role'],'owner');assert.equal(h.copies.length,1)
  h.handle((q,o,f)=>q.includes('format=json')?{...h.exp(),privateLocation:'不能导出'}:f(q,o))
  await p.exportReport(evt({format:'json'}));assert.equal(p._exportText,null);assert.match(p.data.error,/无法核对/)
  p.onHide();assert.equal(p.data.exportPreview,'');assert.equal(p.data.selected,null)
 }finally{h.done()}
})
test('09 financial totals must reconcile with unique sources; invalid invented normal blocked',()=>{
 const h=harness()
 try{
  const s=h.state.snapshot()
  assert.equal(u.contentValid(published,s),true)
  assert.equal(u.contentValid({...published,content:{...content,money:{...money,actualMinor:44000}}},s),false)
  assert.equal(u.contentValid({...published,content:{...content,sources:[...sources,sources[0]]}},s),false)
  assert.equal(u.contentValid({...published,content:{...content,counts:{...counts,normal:3}}},s),false)
  assert.equal(u.money(21000),'210.00 元');assert.equal(u.money(-1),'待核对')
 }finally{h.done()}
})


test('10 historical preview replay reads current superseded version and cannot revive publishing',async()=>{
 const h=harness('manager')
 try{
  const p=h.page();await p.onShow();await p.changeMonth(evt({},month))
  h.handle((q,o,f)=>o.method==='POST'?{report:draft,replayed:true,currentReport:head({...draft,state:'superseded'})}:f(q,o))
  await p.preview();assert.equal(p.data.selected.state,'superseded')
  assert.ok(h.calls.some(q=>q.path==='/api/reports/r2'))
  p.confirmPublish(evt({},['publish']));await p.publish();assert.equal(h.writes().length,1)
 }finally{h.done()}
})
test('11 export must match all fields and source projection, not just the total or version',()=>{
 const x=u.projection(published)
 assert.equal(u.exportJsonValid(x,published),true)
 assert.equal(u.exportJsonValid({...x,money:{...x.money,extraActualMinor:1}},published),false)
 assert.equal(u.exportJsonValid({...x,counts:{...x.counts,normal:0}},published),false)
 assert.equal(u.exportJsonValid({...x,sources:[...x.sources,x.sources[0]]},published),false)
 assert.equal(u.exportJsonValid({...x,sources:x.sources.map(v=>({...v,entityId:'wrong'}))},published),false)
 assert.match(u.exportCsv(published),/contentDigest/)
})
test('12 distinct source references cannot duplicate the same actual expense or distort categories',()=>{
 const h=harness()
 try{
  const s=h.state.snapshot(),x={...published,content:{...content,sources:sources.map(v=>v.type==='expense'?{...v,billingKind:'included'}:v)}}
  assert.equal(u.contentValid(x,s),false)
  const extra={...sources[0],ref:'f'.repeat(64)}
  assert.equal(u.contentValid({...published,content:{...content,sources:[...sources,extra],money:{...money,actualMinor:42000,extraActualMinor:42000,authorizedActualMinor:42000,expenseCount:2}}},s),false)
 }finally{h.done()}
})
