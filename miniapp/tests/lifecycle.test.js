const test=require('node:test')
const assert=require('node:assert/strict')
const {actionsFor,commandFor,selectRequest,validTodayRow,validRequest}=require('../utils/lifecycle')
const {createState}=require('../utils/state')
const {buildHeaders}=require('../utils/api')
const request={id:'r1',yardId:'y1',status:'awaiting-reply',version:1,authorization:false,title:'清洁',desiredDate:'2027-01-04',assignedManagerName:'管家甲',replyDueAt:'2027-01-01T00:00:00Z',allowedActions:['reply','handoff']}
const fields={reason:'说明',date:'2027-01-05',managerId:'m2'}
function ids(r) {return actionsFor(r).map(a=>a.id)}
test('有原期望日期的管家接单/另提日期/拒绝/转交动作严格由后端授权',()=>{
 assert.deepEqual(ids(request),['accept','propose','decline','handoff'])
 assert.deepEqual(ids({...request,allowedActions:[]}),[])
 assert.deepEqual(commandFor('accept',request,fields),{action:'accept',path:'/api/requests/r1/reply',body:{expectedVersion:1,action:'accept',date:'2027-01-04',text:'说明'}})
 assert.deepEqual(commandFor('propose',request,fields).body,{expectedVersion:1,action:'propose',date:'2027-01-05',text:'说明'})
 assert.throws(()=>commandFor('decline',request,{reason:''}))
})
test('没有明确期望日期不能直接接单；已接单仅提议改期',()=>{
 assert.deepEqual(ids({...request,desiredDate:null}),['propose','decline','handoff'])
 assert.deepEqual(ids({...request,status:'accepted'}),['propose','handoff'])
 assert.throws(()=>commandFor('accept',{...request,desiredDate:null},fields))
})
test('业主明确同意/拒绝具体建议日期；撤回由服务器能力决定',()=>{
 const r={...request,status:'reschedule-proposed',allowedActions:['decide-reschedule','withdraw'],proposalDate:'2027-01-05',version:2}
 assert.deepEqual(ids(r),['withdraw','confirm','reject'])
 assert.deepEqual(commandFor('confirm',r,fields),{action:'confirm',path:'/api/requests/r1/decide-reschedule',body:{expectedVersion:2,decision:'approve',reason:'说明'}})
 assert.equal(commandFor('reject',r,fields).body.decision,'reject')
 assert.equal(commandFor('withdraw',r,fields).path,'/api/requests/r1/withdraw')
 assert.throws(()=>commandFor('accept',r,fields))
})
test('转交及接收对应真实待接收编号和版本',()=>{
 assert.deepEqual(commandFor('handoff',request,fields),{action:'handoff',path:'/api/requests/r1/handoff',body:{expectedVersion:1,toManagerId:'m2',reason:'说明'}})
 const r={...request,allowedActions:['accept-handoff'],pendingHandoff:{id:'h1',toManagerId:'m2'},version:4}
 assert.deepEqual(commandFor('acceptHandoff',r,{}),{action:'acceptHandoff',path:'/api/handoffs/h1/accept',body:{expectedVersion:4}})
 assert.deepEqual(ids({...r,pendingHandoff:null}),[])
})
test('真实状态投影，未知负责人和日期保持未知，不能冒充授权',()=>{
 assert.equal(selectRequest({...request,assignedManagerName:null,replyDueAt:null},'r1','y1').assignedText,'尚未明确负责人')
 assert.equal(selectRequest({...request,replyDueAt:null},'r1','y1').deadlineText,'尚未明确')
 assert.equal(validRequest({...request,authorization:true},'r1'),false)
 assert.throws(()=>selectRequest({...request,yardId:'y2'},'r1','y1'))
 assert.throws(()=>selectRequest({...request,version:0},'r1','y1'))
})
const fixture={token:'t',identity:{id:'m1',name:'测试管家'},yards:[{id:'y1',name:'甲院',roles:['manager']},{id:'y2',name:'乙院',roles:['manager','owner']}]}
function setupSession(){const s=createState();s.acceptSession(fixture);s.select('y1','manager');return s}
function mount(file,s,handler) {
 let options
 global.Page=p=>{options=p}
 global.getApp=()=>({session:s})
 global.wx={
  getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),hideShareMenu(){},
  navigateTo({url}){this.navigation=url},reLaunch({url}){this.navigation=url},request(o){handler(o)},
  stopPullDownRefresh(){}
 }
 delete require.cache[require.resolve(file)];require(file)
 const p={...options,data:JSON.parse(JSON.stringify(options.data)),setData(change){Object.assign(this.data,change)}}
 return p
}
const detail='../pages/request-detail/index'
const today='../pages/today/index'
const success=(o,data)=>o.success({statusCode:200,data})
test('管家今日聚合使用身份范围不继承当前院，跨成员院行拒绝展示',()=>{
 const s=setupSession()
 const h=buildHeaders(s.snapshot(),'manager-today')
 assert.equal(h['X-Role'],'manager')
 assert.equal(h['X-Yard-Id'],undefined)
 assert.equal(validTodayRow({...request,id:'r',yardId:'y2',yard:{id:'y2'}},s.snapshot().yards),true)
 assert.equal(validTodayRow({...request,id:'r',yardId:'outside',yard:{id:'outside'}},s.snapshot().yards),false)
 assert.throws(()=>buildHeaders({...s.snapshot(),yards:[{id:'y',roles:['owner']}]},'manager-today'))
})
test('真实页面 JS：今日点击后需要明确确认才切换院落',async()=>{
 const s=setupSession()
 const p=mount(today,s,o=>{
  if(o.url.endsWith('/api/me'))return success(o,{yards:fixture.yards})
  assert.ok(o.url.endsWith('/api/today'));assert.equal(o.header['X-Yard-Id'],undefined)
  return success(o,{items:[{...request,yardId:'y2',category:'needs-reply',yard:{id:'y2',name:'乙院'},overdue:true,nextAction:'回复业主请求'}],fieldTasks:[],fieldTaskCounts:{needsExecution:0,needsReview:0,notInspected:0,paused:0,qualificationReview:0,backupSupport:0,overdue:0}})
 })
 await p.load()
 assert.equal(p.data.groups.find(g=>g.key==='needs-reply').items.length,1);assert.equal(p.data.overdue,1)
 p.choose({currentTarget:{dataset:{id:'r1',yard:'y2'}}})
 assert.equal(s.snapshot().context.yardId,'y1')
 p.open()
 assert.equal(s.snapshot().context.yardId,'y2')
 assert.equal(s.snapshot().context.role,'manager')
 assert.match(wx.navigation,/yardId=y2&id=r1/)
})
test('真实页面 JS：丢失回执后重试使用相同版本、内容及编号，确认回执才成功',async()=>{
 const s=setupSession(),posts=[]
 let current=request,first=true
 const p=mount(detail,s,o=>{
  if(o.url.endsWith('/api/managers'))return success(o,{managers:[]})
  if(o.method==='GET')return success(o,{request:current,events:[]})
  posts.push({...o.data})
  current={...request,status:'accepted',scheduledDate:request.desiredDate,version:2,allowedActions:[]}
  if(first){first=false;return o.fail()}
  return success(o,{request:current,replayed:true})
 })
 p.onLoad({id:'r1',yardId:'y1'});await p.load(false)
 p.choose({currentTarget:{dataset:{id:'accept'}}});await p.submit()
 assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'')
 await p.submit()
 assert.deepEqual(posts[0],posts[1]);assert.ok(posts[0].clientRequestId)
 assert.equal(p.data.pending,false);assert.match(p.data.receipt,/版本 2/);assert.equal(p.data.request.status,'accepted')
})
test('真实页面 JS：角色/院变更时忽略延迟旧回执，再回原院恢复原提交编号',async()=>{
 const s=setupSession(),posts=[]
 let deferred
 const p=mount(detail,s,o=>{
  if(o.url.endsWith('/api/managers'))return success(o,{managers:[]})
  if(o.method==='GET')return success(o,{request,events:[]})
  posts.push({...o.data});deferred=o
 })
 p.onLoad({id:'r1',yardId:'y1'});await p.load(false)
 p.choose({currentTarget:{dataset:{id:'accept'}}})
 const pending=p.submit()
 p.onHide();s.select('y2','manager')
 success(deferred,{request:{...request,version:2,status:'accepted'}});await pending
 assert.equal(p.data.receipt,'');assert.equal(p.data.request,null)
 s.select('y1','manager');await p.load(false)
 assert.equal(p.data.busy,false);assert.equal(p.data.pending,true)
 const retry=p.submit();assert.deepEqual(posts[0],posts[1])
 success(deferred,{request:{...request,version:2,status:'accepted'},replayed:true});await retry
 assert.equal(p.data.pending,false)
})
test('真实页面 JS：版本冲突不会自动改变原提交编号或操作',async()=>{
 const s=setupSession(),posts=[]
 let current=request
 const p=mount(detail,s,o=>{
  if(o.url.endsWith('/api/managers'))return success(o,{managers:[]})
  if(o.method==='GET')return success(o,{request:current,events:[]})
  posts.push({...o.data});current={...request,version:2}
  o.success({statusCode:409,data:{error:{code:'VERSION_CONFLICT',message:'版本已变化'}}})
 })
 p.onLoad({id:'r1',yardId:'y1'});await p.load(false)
 p.choose({currentTarget:{dataset:{id:'decline'}}});p.reason({detail:{value:'暂不能到场'}});await p.submit()
 assert.equal(p.data.conflict,true);assert.equal(posts.length,1);assert.equal(p.data.receipt,'')
 await p.reviewConflict()
 assert.equal(posts.length,1);assert.equal(p.data.choice.id,'decline');assert.equal(p.data.reason,'暂不能到场');assert.equal(p.data.request.version,2)
})
test('非当前院权限撤销亦立即清除其会话草稿与旧聚合快照',()=>{
 const s=setupSession()
 s.select('y2','manager');s.saveDraft('held',{body:'second yard'})
 s.select('y1','manager');s.saveDraft('held',{body:'first yard'});const old=s.snapshot()
 s.refreshYards([{id:'y1',name:'甲院',roles:['manager']},{id:'y2',name:'乙院',roles:['owner']}])
 assert.equal(s.isCurrent(old),false);assert.equal(s.getDraft('held').body,'first yard')
 assert.throws(()=>s.select('y2','manager'))
 s.refreshYards(fixture.yards);s.select('y2','manager');assert.equal(s.getDraft('held'),null)
})
test('待负责人核对只展示服务器允许的明确接手，保持原安排、不提交费用或日期',()=>{
 const r={...request,needsAssignment:true,assignedManagerName:null,allowedActions:['claim-assignment'],scheduledDate:'2027-01-04'}
 assert.deepEqual(ids(r),['claim'])
 assert.deepEqual(commandFor('claim',r,{}),{action:'claim',path:'/api/requests/r1/claim-assignment',body:{expectedVersion:1}})
 assert.deepEqual(ids({...r,allowedActions:[]}),[])
 assert.match(selectRequest(r,'r1','y1').nextText,/责任管家未分配/)
 assert.equal(validRequest({...r,yardId:'y2'},'r1','y1'),false)
})
test('历史回执与当前状态分离：必须读现行版本，不继承旧操作权限',async()=>{
 const s=setupSession()
 let current=request, first=true
 const p=mount(detail,s,o=>{
  if(o.url.endsWith('/api/managers'))return success(o,{managers:[]})
  if(o.method==='GET')return success(o,{request:current,events:[]})
  if(first){first=false;current={...request,version:3,status:'withdrawn',allowedActions:[]};return o.fail()}
  return success(o,{request:{...request,version:2,status:'accepted',allowedActions:['reply']},replayed:true,historicalReceipt:true,currentVersion:3})
 })
 p.onLoad({id:'r1',yardId:'y1'});await p.load(false)
 p.choose({currentTarget:{dataset:{id:'accept'}}});await p.submit()
 assert.equal(p.data.receipt,'');assert.equal(p.data.pending,true)
 await p.submit()
 assert.match(p.data.receipt,/历史提交回执/)
 assert.equal(p.data.request.version,3);assert.equal(p.data.request.status,'withdrawn')
 assert.deepEqual(p.data.actions,[])
})
test('回执院号不一致即不显示成功，保留提交编号等待核对',async()=>{
 const s=setupSession(),posts=[]
 const p=mount(detail,s,o=>{
  if(o.url.endsWith('/api/managers'))return success(o,{managers:[]})
  if(o.method==='GET')return success(o,{request,events:[]})
  posts.push(o.data)
  return success(o,{request:{...request,version:2,yardId:'y2',status:'accepted'}})
 })
 p.onLoad({id:'r1',yardId:'y1'});await p.load(false)
 p.choose({currentTarget:{dataset:{id:'accept'}}});await p.submit()
 assert.equal(p.data.receipt,'');assert.equal(p.data.pending,true)
 await p.submit()
 assert.deepEqual(posts[0],posts[1]);assert.equal(p.data.receipt,'')
})

test('现场任务与请求分开，明确切换院，暂停和委托待核对为非执行入口',async()=>{
 const s=setupSession(),base={yardId:'y2',yard:{id:'y2',name:'乙院'},pointId:'p2',pointName:'点位乙',serviceCode:'inspect',originSlot:'2026-11-01T09:00',slot:'2026-11-01T09:00',state:'scheduled',version:1,overdue:true,assignmentRole:'assignee',qualification:'effective',category:'needs-execution',nextAction:'核实点位',allowedActions:[]}
 const rows=[{...base,id:'f1'},{...base,id:'f2',state:'paused',overdue:false,category:'paused',qualification:'needs-review'},{...base,id:'f3',qualification:'needs-review',category:'qualification-review'}]
 const counts={needsExecution:1,needsReview:0,notInspected:0,paused:1,qualificationReview:1,backupSupport:0,overdue:2}
 const p=mount(today,s,o=>o.url.endsWith('/api/me')?success(o,{yards:fixture.yards}):success(o,{items:[],fieldTasks:rows,fieldTaskCounts:counts}))
 await p.load();assert.equal(p.data.groups.flatMap(x=>x.items).length,0);assert.equal(p.data.fieldOverdue,2)
 p.chooseField({currentTarget:{dataset:{id:'f2',yard:'y2'}}});assert.equal(s.snapshot().context.yardId,'y1');p.open();assert.match(wx.navigation,/pages\/plans\/index\?yardId=y2/)
 await p.load();p.chooseField({currentTarget:{dataset:{id:'f1',yard:'y2'}}});p.open();assert.match(wx.navigation,/pages\/inspection\/index\?yardId=y2&pointId=p2&source=manual&taskId=f1/)
 const {fieldGroups}=require('../utils/field-today')
 assert.throws(()=>fieldGroups({fieldTasks:[{...base,id:'f1',yardId:'outside'}],fieldTaskCounts:counts},fixture.yards))
 assert.throws(()=>fieldGroups({fieldTasks:[{...base,id:'f1',qualification:'needs-review'}],fieldTaskCounts:counts},fixture.yards))
 assert.throws(()=>fieldGroups({fieldTasks:rows,fieldTaskCounts:{...counts,overdue:0}},fixture.yards))
})
