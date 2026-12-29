const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const root=path.resolve(__dirname,'..')
const api=require('../utils/api'),{createState}=require('../utils/state')
const {dateVal,chinaMinute}=require('../utils/v03-planning-page')
let counter=0
const point={id:'p1',yardId:'y1',name:'后院排水口'},point2={id:'p2',yardId:'y1',name:'花架'}
const included={yardId:'y1',pointId:'p1',serviceCode:'排水检查',pricingKind:'included',planningEligible:true,frequency:'每周',cadence:'weekly',scopeDescription:'只检查'}
const quoted={yardId:'y1',pointId:'p2',serviceCode:'花架修剪',pricingKind:'quoted',planningEligible:false,frequency:'每周',cadence:'weekly'}
const unknown={yardId:'y1',pointId:'p2',serviceCode:'花架养护',pricingKind:'included',planningEligible:false,frequency:'视情况'}
const config={id:'c1',yardId:'y1',pointId:'p1',serviceCode:'排水检查',enabled:true,frequency:'weekly',photoRule:'required-on-abnormal',problemOptions:['堵塞'],readingRule:null,assigneeId:'m1',backupId:null}
const managers=[{id:'m1',name:'演示管家'},{id:'m2',name:'演示替补'}]
const code='ABCDEFGHIJKLMNOPQRST',newCode='ZYXWVUTSRQPONMLKJIHG'
const label={id:code,yardId:'y1',code,pointId:'p1',shortNo:'P-03',state:'pending-check',active:true}
const plan={id:'pl1',yardId:'y1',configId:'c1',state:'published'}
const day='2098-08-02',day2='2098-08-10',slot=day+'T10:00'
const occ={id:'t1',yardId:'y1',planId:'pl1',configId:'c1',pointId:'p1',state:'scheduled',date:day,time:'10:00',slot,version:1,assigneeId:'m1'}
const oldOcc={...occ,id:'old',date:'2000-01-01',slot:'2000-01-01T10:00',state:'scheduled'}
const busyOcc={...occ,id:'busy',state:'in-progress'}
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
function h(role='manager',options={}){
 const old={request:api.request,requestId:api.requestId,entry:api.entry,home:api.home,navigate:api.navigate}
 const state=createState()
 state.acceptSession({token:'test-'+(++counter),identity:{id:role==='manager'?'m1':'o1',name:'合成人员'},yards:[{id:'y1',name:'一院',roles:[role]},{id:'y2',name:'二院',roles:[role]}]})
 state.select('y1',role)
 const calls=[],nav=[]
 global.getApp=()=>({session:state});global.wx={hideShareMenu(){}}
 api.requestId=()=> 'request-'+(++counter);api.entry=()=>nav.push('entry');api.home=()=>nav.push('home');api.navigate=url=>nav.push(url)
 function def(u,o){
  if(o.method==='POST')throw Error('unexpected post: '+u)
  return {
  '/api/configs':{yardId:'y1',configs:options.configs||[config],eligibleServices:[included,quoted,unknown],authorizationEffective:true},
  '/api/zones':{yardId:'y1',zones:[],points:[point,point2]},
  '/api/managers':{managers},
  '/api/config-templates':{yardId:'y1',templates:[{id:'drainage',label:'排水模板',photoRule:'required-on-abnormal',problemOptions:['堵塞','积水'],readingRule:null}]},
  '/api/labels':{yardId:'y1',labels:options.labels||[label],wechatCodeConfigured:false,physicalVerification:false,printConfigured:false},
  '/api/plans':{yardId:'y1',plans:options.plans||[plan],occurrences:options.occurrences||[occ,oldOcc,busyOcc]}
  }[u]
 }
 let handler=def
 api.request=async(u,o={})=>{calls.push({url:u,method:o.method||'GET',data:o.data,snapshot:o.snapshot});return handler(u,o,def)}
 function page(name,q={}){
  let def;global.Page=v=>def=v
  const file=path.resolve(root,'pages',name,'index.js');delete require.cache[file];require(file)
  const p={...def,data:JSON.parse(JSON.stringify(def.data)),setData(x){Object.assign(this.data,x)}}
  p.onLoad(q);return p
 }
 return {calls,state,nav,page,handle(f){handler=f},posts(){return calls.filter(x=>x.method==='POST')},done(){Object.assign(api,old);delete global.Page;delete global.wx;delete global.getApp}}
}
test('V0.3a 三个页面原生 JS/JSON 静态可解析，WXML bind 事件有定义，页面全部注册或在 staging 全部未注册',()=>{
 const names=['service-config','labels','plans']
 const registered=JSON.parse(fs.readFileSync(path.join(root,'app.json'))).pages
 assert.ok([0,3].includes(names.filter(n=>registered.includes('pages/'+n+'/index')).length))
 for(const n of names){
 const folder=path.join(root,'pages',n),js=fs.readFileSync(path.join(folder,'index.js'),'utf8'),xml=fs.readFileSync(path.join(folder,'index.wxml'),'utf8'),helper=fs.readFileSync(path.join(root,'utils/v03-planning-page.js'),'utf8')
 new vm.Script(js);JSON.parse(fs.readFileSync(path.join(folder,'index.json')))
 for(const [,method] of xml.matchAll(/bind(?:tap|change|input)="([\w]+)"/g))assert.match(js+'\n'+helper,new RegExp('\\b'+method+'\\s*\\('),n+':'+method)
 assert.match(xml,/wx:if/)
 }
 assert.equal(dateVal('2098-02-31'),false)
 assert.equal(chinaMinute(Date.UTC(2026,0,1,16,15)),'2026-01-02T00:15')
})
test('业主身份无法读取这些管家配置页面，错误院落入口同样拒绝',async()=>{
 for(const role of ['owner','manager']){
 const x=h(role)
 try{const p=x.page('service-config',role==='manager'?{yardId:'not-current'}:{});await p.onShow();assert.equal(p.data.blocked,true);assert.equal(x.calls.length,0)}finally{x.done()}
 }
})
test('模板只提供规则，不自动带入人员、授权或价格；另报价和未知频次不可配置',async()=>{
 const x=h('manager',{configs:[]})
 try{
 const p=x.page('service-config');await p.onShow();p.chooseService(evt({},0));p.chooseTemplate(evt({},0));assert.equal(p.data.photoRule,'required-on-abnormal');assert.equal(p.data.assigneeId,'');assert.equal(p.data.problemText,'堵塞\n积水')
 p.confirm(evt({},['yes']));await p.save();assert.equal(x.posts().length,0)
 p.chooseManager(evt({},0));p.confirm(evt({},['yes']))
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',config:{...config,problemOptions:o.data.problemOptions}}:f(u,o))
 await p.save();const d=x.posts()[0].data;assert.equal(d.templateId,'drainage');assert.equal(d.assigneeId,'m1');assert.equal(d.pointId,'p1');assert.equal(d.frequency,'每周');assert.equal(d.enabled,true);assert.equal(d.feeLimitMinor,undefined)
 p.chooseService(evt({},1));p.chooseManager(evt({},0));p.choosePhoto(evt({id:'none'}));p.confirm(evt({},['yes']));await p.save()
 p.chooseService(evt({},2));p.chooseManager(evt({},0));p.choosePhoto(evt({id:'none'}));p.confirm(evt({},['yes']));await p.save()
 assert.equal(x.posts().length,1)
 }finally{x.done()}
})
test('停用须明确确认，使用原规则；未结任务冲突不伪装已停用',async()=>{
 const x=h()
 try{
 const p=x.page('service-config');await p.onShow();p.chooseService(evt({},0));await p.disable();assert.equal(x.posts().length,0)
 x.handle((u,o,f)=>o.method==='POST'?Promise.reject(Object.assign(Error('当前有未结任务'),{status:409,code:'STATE_CONFLICT'})):f(u,o))
 p.disableConfirm(evt({},['disable']));await p.disable();assert.equal(x.posts()[0].data.enabled,false);assert.equal(p.data.pending,false);assert.equal(p.data.receipt,'');assert.match(p.data.error,/未结任务/)
 }finally{x.done()}
})
test('标签首读 virtual ID 与实际 materialized ID 按同码同点位核对；演示核对不是现场回扫',async()=>{
 const x=h()
 try{
 const p=x.page('labels');await p.onShow();p.select(evt({id:code}));p.action(evt({action:'verify'}));p.edit(evt({field:'scannedCode'},newCode));p.confirm(evt({},['yes']));await p.submit();assert.equal(x.posts().length,0);assert.match(p.data.error,/不符/)
 p.edit(evt({field:'scannedCode'},code));p.confirm(evt({},['yes']))
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',label:{...label,id:'materialized',state:'demo-verified',physicalVerification:false}}:f(u,o))
 await p.submit();assert.equal(x.posts().length,1);assert.equal(p.data.pending,false);assert.match(p.data.receipt,/服务端回执/);assert.equal(x.posts()[0].data.scannedCode,code)
 }finally{x.done()}
})
test('错贴停用与换发必须核实服务端旧码 active:false 回执，不把新码单独当作成功',async()=>{
 const x=h()
 try{
 const p=x.page('labels');await p.onShow();p.select(evt({id:code}));p.action(evt({action:'mismatch'}));p.confirm(evt({},['yes']));await p.submit();assert.equal(x.posts().length,0)
 p.edit(evt({field:'reason'},'实物与预期点位不符'));p.confirm(evt({},['yes']))
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',label:{...label,id:'materialized',state:'mismatch',active:false}}:f(u,o))
 await p.submit();assert.equal(p.data.pending,false);assert.match(p.data.receipt,/服务端回执/)
 p.select(evt({id:code}));p.action(evt({action:'reissue'}));p.edit(evt({field:'reason'},'换新码'));p.confirm(evt({},['yes']))
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',label:{...label,id:'new-id',code:newCode,previousId:'materialized'}}:f(u,o))
 await p.submit();assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'');const first=x.posts().at(-1)
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',label:{...label,id:'new-id',code:newCode,previousId:'materialized'},previousLabel:{...label,id:'materialized',state:'reissued',active:false}}:f(u,o))
 await p.retry();assert.deepEqual(x.posts().at(-1).data,first.data);assert.equal(p.data.pending,false)
 }finally{x.done()}
})
function chooseDates(p,dates){p.chooseConfig(evt({},0));p.chooseTime(evt({},'10:00'));for(const d of dates){p.chooseDate(evt({},d));p.addDate()}}
function preview(id,dates,mode='normal'){
 const occurrences=dates.map((date,i)=>({slot:date+'T10:00',period:'W:'+date,status:mode==='existing'||mode==='mixed'&&i===0?'existing':'new'}))
 const conflicts=mode==='conflict'?[{slot:occurrences.pop().slot,reason:'授权频次周期重复'}]:[]
 return {yardId:'y1',preview:{id,yardId:'y1',configId:'c1',assigneeId:'m1',backupId:null,occurrences,conflicts,counts:{new:occurrences.filter(x=>x.status==='new').length,existing:occurrences.filter(x=>x.status==='existing').length,conflicts:conflicts.length}}}
}
test('计划预览明确点位/频次冲突/新增与已有发生项；有冲突禁止发布',async()=>{
 const x=h()
 try{
 const p=x.page('plans');await p.onShow();chooseDates(p,[day,day2]);p.chooseDate(evt({},day));p.addDate();assert.equal(p.data.dates.length,2)
 x.handle((u,o,f)=>o.method==='POST'?preview('draft-1',o.data.dates,'conflict'):f(u,o))
 await p.previewPlan();assert.equal(p.data.preview.newCount,1);assert.equal(p.data.preview.conflicts.length,1);assert.match(p.data.receipt,/尚未发布/);p.confirmPreview(evt({},['yes']));await p.publish();assert.equal(x.posts().length,1)
 }finally{x.done()}
})
test('混合已有和新增安排，发布需明确确认并使用服务端预览号；修改日期清除旧预览',async()=>{
 const x=h()
 try{
 const p=x.page('plans');await p.onShow();chooseDates(p,[day,day2])
 x.handle((u,o,f)=>{
 if(o.method==='POST'&&u.endsWith('/preview'))return preview('draft-2',o.data.dates,'mixed')
 if(o.method==='POST'&&u.endsWith('/publish'))return {yardId:'y1',plan:{...plan,id:'draft-2'},occurrences:[{...occ,planId:'draft-2',date:day2}],counts:{new:1,existing:1,conflicts:0}}
 return f(u,o)
 })
 await p.previewPlan();assert.equal(p.data.preview.existingCount,1);await p.publish();assert.equal(x.posts().length,1)
 p.confirmPreview(evt({},['yes']));p.chooseDate(evt({},day2));assert.equal(p.data.preview,null);await p.publish();assert.equal(x.posts().length,1)
 await p.previewPlan();p.confirmPreview(evt({},['yes']));await p.publish();assert.equal(x.posts().at(-1).url,'/api/plans/draft-2/publish');assert.match(p.data.receipt,/新增 1 项未来安排/)
 }finally{x.done()}
})
test('全为已有发生项不重复发布，错误预览回执不伪装成功',async()=>{
 const x=h()
 try{
 const p=x.page('plans');await p.onShow();chooseDates(p,[day])
 x.handle((u,o,f)=>o.method==='POST'?preview('draft-3',o.data.dates,'existing'):f(u,o))
 await p.previewPlan();p.confirmPreview(evt({},['yes']));await p.publish();assert.equal(p.data.preview.newCount,0);assert.equal(x.posts().length,1)
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',preview:{...preview('draft-wrong',o.data.dates).preview,configId:'wrong'}}:f(u,o))
 await p.previewPlan();assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'')
 }finally{x.done()}
})
test('暂停/恢复先从服务端预览准确影响与保留数量，并提交同预览 token；不改写其他任务',async()=>{
 const x=h()
 try{
 const p=x.page('plans');await p.onShow()
 let currentPlan=plan,task=occ
 x.handle((u,o,f)=>{
 if(u.endsWith('pause-preview'))return {yardId:'y1',plan:currentPlan,affected:[task],counts:{affected:1,retained:2},previewToken:'preview-pause'}
 if(u.endsWith('resume-preview'))return {yardId:'y1',plan:currentPlan,affected:[task],counts:{affected:1,retained:2},previewToken:'preview-resume'}
 if(u==='/api/plans')return {yardId:'y1',plans:[currentPlan],occurrences:[task,oldOcc,busyOcc]}
 if(u.endsWith('/pause')&&o.method==='POST'){currentPlan={...currentPlan,state:'paused'};task={...task,state:'paused',version:2};return {yardId:'y1',plan:currentPlan,occurrences:[task,oldOcc,busyOcc],counts:{affected:1,retained:2}}}
 if(u.endsWith('/resume')&&o.method==='POST'){currentPlan={...currentPlan,state:'published'};task={...task,state:'scheduled',version:3};return {yardId:'y1',plan:currentPlan,occurrences:[task,oldOcc,busyOcc],counts:{affected:1,retained:2}}}
 return f(u,o)
 })
 await p.changePlan(evt({action:'pause',id:'pl1'}));assert.deepEqual(p.data.editing.affected.map(x=>x.id),['t1']);assert.equal(p.data.editing.retained,2);await p.submitChange();assert.equal(x.posts().length,0)
 p.edit(evt({field:'reason'},'业主暂时到访'));p.confirmChange(evt({},['yes']));await p.submitChange();assert.equal(x.posts()[0].data.previewToken,'preview-pause');assert.equal(p.data.occurrences.find(x=>x.id==='old').state,'scheduled');assert.equal(p.data.occurrences.find(x=>x.id==='old').overdue,true);assert.match(p.data.occurrences.find(x=>x.id==='old').statusText,/已逾期/)
 await p.changePlan(evt({action:'resume',id:'pl1'}));p.edit(evt({field:'reason'},'按约恢复'));p.confirmChange(evt({},['yes']));await p.submitChange();assert.equal(x.posts()[1].data.previewToken,'preview-resume');assert.equal(p.data.occurrences.find(x=>x.id==='busy').state,'in-progress')
 }finally{x.done()}
})
test('单次改期携带对象版本，过期及进行中不可改期；仅对应安排变化',async()=>{
 const x=h()
 try{
 const p=x.page('plans');await p.onShow();p.changeTask(evt({id:'old'}));assert.equal(p.data.editing,null);p.changeTask(evt({id:'busy'}));assert.equal(p.data.editing,null)
 p.changeTask(evt({id:'t1'}));p.changeDate(evt({},day2));p.changeTime(evt({},'11:00'));p.edit(evt({field:'reason'},'单次改期'));p.confirmChange(evt({},['yes']))
 x.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',occurrence:{...occ,date:day2,time:'11:00',version:2}}:f(u,o))
 await p.submitChange();assert.equal(x.posts()[0].url,'/api/tasks/t1/reschedule');assert.equal(x.posts()[0].data.expectedVersion,1);assert.equal(x.posts()[0].data.date,day2)
 }finally{x.done()}
})
test('院落变化后清除显示，不提交旧配置；全程无扫码签到/巡查完成动作',async()=>{
 const x=h()
 try{
 const p=x.page('plans');await p.onShow();chooseDates(p,[day]);x.state.select('y2','manager');await p.previewPlan();await p.onShow();assert.equal(p.data.blocked,true);assert.equal(p.data.occurrences.length,0);assert.equal(x.posts().length,0)
 }finally{x.done()}
})
