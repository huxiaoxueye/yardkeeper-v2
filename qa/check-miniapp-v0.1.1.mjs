import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { createApp } from '../backend/server.mjs'

// Mini-program page JS handlers exercised through a deliberately small wx shim
// which forwards wx.request to the actual isolated local HTTP server.
// NOT WeChat DevTools, native rendering, QR camera, login, notification, or real-device evidence.
const require=createRequire(import.meta.url)
const root=fileURLToPath(new URL('../miniapp/',import.meta.url))
const routes=[],posts=[],modals=[],pending=new Set()
let app,pageDef,dropPath=null,failBefore=null,holdPath=null,releaseHold=null
let passed=0,failed=0,rows=[]
const srv=createApp({demo:true,dbPath:':memory:'})
const state=await new Promise((resolve,reject)=>{srv.server.once('error',reject);srv.server.listen(0,'127.0.0.1',()=>resolve(srv.server.address()))})
const origin='http://127.0.0.1:'+state.port
globalThis.App=d=>{app=d}
globalThis.Page=d=>{pageDef=d}
globalThis.getApp=()=>app
globalThis.wx={
  getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),
  hideShareMenu(){},stopPullDownRefresh(){},showModal(x){modals.push(x);x.complete?.()},
  navigateTo(x){routes.push(x.url)},reLaunch(x){routes.push(x.url)},navigateBack(){routes.push('back')},
  request(x){
    const path=new URL(x.url).pathname
    const p=(async()=>{
      try{
        const method=x.method||'GET'
        if(method==='POST')posts.push({path,body:x.data})
        if(failBefore===path){failBefore=null;x.fail({errMsg:'synthetic offline before send'});return}
        const res=await fetch(origin+path,{method,headers:x.header,body:x.data===undefined?undefined:JSON.stringify(x.data),signal:AbortSignal.timeout(5000)})
        const data=await res.json()
        if(holdPath===path){holdPath=null;await new Promise(r=>{releaseHold=r})}
        if(dropPath===path&&method==='POST'&&res.ok){dropPath=null;x.fail({errMsg:'synthetic lost receipt'})}
        else x.success({statusCode:res.status,data})
      }catch(e){x.fail({errMsg:String(e.message)})}
    })()
    pending.add(p);p.finally(()=>pending.delete(p))
  },
  scanCode(){throw Error('This shim cannot scan a real camera')}
}
function newPage(route){
  const p=join(root,route+'.js')
  delete require.cache[require.resolve(p)]
  pageDef=null;require(p)
  assert.ok(pageDef,route+' did not register a Page')
  return {...pageDef,data:structuredClone(pageDef.data),setData(value){Object.assign(this.data,value)}}
}
async function idle(){
  for(let k=0;k<30;k++){
    if(pending.size)await Promise.all([...pending])
    await new Promise(r=>setImmediate(r))
    if(!pending.size)return
  }
  throw Error('wx.request shim did not drain')
}
async function call(p,event,...args){assert.equal(typeof p[event],'function',event);await p[event](...args);await idle()}
const data=(d,v)=>({currentTarget:{dataset:d},detail:{value:v}})
async function run(id,detail,fn){try{await fn();passed++;rows.push({id,detail,state:'PASS'})}catch(e){failed++;rows.push({id,detail,state:'FAIL',error:e.message})}}
async function signIn(id){
  app.session.reset();const p=newPage('pages/entry/index');await call(p,'onLoad',{})
  assert.equal(p.data.demo,true);assert.ok(p.data.identities.some(x=>x.id===id));await call(p,'signIn',data({id}));assert.equal(app.session.snapshot().identity.id,id);return p
}
async function scan(code){const p=newPage('pages/scan/index');await call(p,'onLoad',{code});await call(p,'onShow');return p}
async function loadHome(){const p=newPage('pages/home/index');await call(p,'onLoad');await call(p,'onShow');return p}
let ra,rb,oa,ob,manager,firstDate='2030-01-11',secondDate='2030-01-20',thirdDate='2030-01-25'
const db=srv.db
async function currentContext(id,yard,role){
  await signIn(id)
  if(app.session.snapshot().context?.yardId!==yard||app.session.snapshot().context?.role!==role){
    const h=await loadHome();await call(h,'select',data({yard,role}))
  }
}
async function createRequest(title,pointId,date){
  const c=app.session.snapshot().context
  const p=newPage('pages/request-edit/index');await call(p,'onLoad',{yardId:c.yardId,pointId})
  await call(p,'edit',data({field:'title'},title))
  if(date)await call(p,'date',data({},date))
  await call(p,'submit');assert.ok(p.data.receipt,p.data.error);return p.data.receipt
}
async function detail(r,yard){
  const p=newPage('pages/request-detail/index');await call(p,'onLoad',{yardId:yard,id:r.id});await call(p,'onShow');return p
}
const group=(p,k)=>p.data.groups.find(x=>x.key===k)?.items||[]
async function openDetailFromList(r){
  const p=newPage('pages/requests/index');await call(p,'onLoad');await call(p,'onShow')
  assert.ok(p.data.requests.some(x=>x.id===r.id))
  await call(p,'detail',data({id:r.id}))
  const url=new URL(routes.at(-1),'https://local.invalid');assert.equal(url.pathname,'/pages/request-detail/index');assert.equal(url.searchParams.get('id'),r.id)
  const d=newPage('pages/request-detail/index');await call(d,'onLoad',Object.fromEntries(url.searchParams));await call(d,'onShow');return d
}
async function command(p,action,{date,reason,managerId}={}){
  assert.ok(p.data.actions.some(x=>x.id===action),'missing '+action+'; '+JSON.stringify(p.data.actions))
  await call(p,'choose',data({id:action}))
  if(date)await call(p,'date',data({},date))
  if(reason)await call(p,'reason',data({},reason))
  if(managerId){const i=p.data.managers.findIndex(x=>x.id===managerId);assert.ok(i>=0);await call(p,'selectManager',data({},String(i)))}
  await call(p,'submit')
}
function scheduleCount(id){return db.prepare('SELECT count(*) AS n FROM request_schedules WHERE request_id=?').get(id).n}
function assertNoAuthorization(p){assert.equal(p.data.request.authorization,false)}
try{
  await run('L-UI-01','新增今日和详情页面原生注册、文件及 WXML 事件绑定全部有效',async()=>{
    const manifest=JSON.parse(readFileSync(join(root,'app.json'),'utf8'))
    for(const path of ['pages/today/index','pages/request-detail/index'])assert.ok(manifest.pages.includes(path))
    for(const route of manifest.pages){
      for(const ext of ['js','json','wxml'])assert.ok(existsSync(join(root,route+'.'+ext)))
      const p=newPage(route)
      const wxml=readFileSync(join(root,route+'.wxml'),'utf8')
      for(const m of wxml.matchAll(/\b(?:bind|catch)\w+\s*=\s*["']([^"'{}]+)["']/g))assert.equal(typeof p[m[1]],'function',route+' missing '+m[1])
    }
  })
  require(join(root,'app.js'));await call(app,'onLaunch',{})
  await run('L-UI-02','业主甲从合成点位请求，直接回查版本、预计回复及负责人',async()=>{
    await currentContext('demo-owner','yard-a','owner');ra=await createRequest('QA 甲院安排','point-a1',firstDate)
    oa=app.session.snapshot()
    const d=await openDetailFromList(ra)
    assert.equal(d.data.yardName,'示范院甲');assert.equal(d.data.request.status,'awaiting-reply');assert.equal(d.data.request.scheduledDate,null)
    assert.ok(d.data.request.deadlineText);assert.ok(d.data.request.assignedText)
    assert.ok(d.data.actions.some(x=>x.id==='withdraw'));assert.ok(!d.data.actions.some(x=>x.id==='accept'))
    assertNoAuthorization(d)
  })
  await run('L-UI-03','业主乙请求，管家首页今日聚合同列各院但点击仅明确确认后切换',async()=>{
    await currentContext('demo-owner-other','yard-b','owner');rb=await createRequest('QA 乙院安排','point-b1',firstDate);ob=app.session.snapshot()
    await signIn('demo-manager')
    const h=await loadHome();assert.equal(h.data.hasManager,true);await call(h,'today')
    assert.equal(routes.at(-1),'/pages/today/index')
    const today=newPage('pages/today/index');await call(today,'onLoad');await call(today,'onShow')
    const list=group(today,'needs-reply')
    assert.equal(list.length,2);assert.ok(list.some(x=>x.id===ra.id&&x.yardId==='yard-a'));assert.ok(list.some(x=>x.id===rb.id&&x.yardId==='yard-b'))
    await call(today,'choose',data({id:ra.id,yard:'yard-a'}));assert.equal(today.data.confirm.yardId,'yard-a');assert.equal(app.session.snapshot().context,null)
    await call(today,'cancel');assert.equal(today.data.confirm,null);assert.equal(app.session.snapshot().context,null)
    await call(today,'choose',data({id:rb.id,yard:'yard-b'}));await call(today,'open')
    assert.equal(app.session.snapshot().context.yardId,'yard-b');assert.equal(app.session.snapshot().context.role,'manager')
    const u=new URL(routes.at(-1),'https://local.invalid');assert.equal(u.searchParams.get('yardId'),'yard-b');assert.equal(u.searchParams.get('id'),rb.id)
  })
  await run('L-UI-04','管家甲按原日期接单，回执丢失按同号重试；日程仅一条',async()=>{
    await currentContext('demo-manager','yard-a','manager')
    const d=await detail(ra,'yard-a')
    assert.ok(d.data.actions.some(x=>x.id==='accept'));assert.equal(d.data.request.desiredDate,firstDate)
    await call(d,'choose',data({id:'accept'}));await call(d,'reason',data({},'QA 按期接单'))
    dropPath='/api/requests/'+ra.id+'/reply';await call(d,'submit')
    assert.equal(d.data.receipt,'');assert.equal(d.data.pending,true);assert.equal(scheduleCount(ra.id),1)
    const first=posts.at(-1).body.clientRequestId
    await call(d,'submit')
    assert.equal(posts.at(-1).body.clientRequestId,first);assert.match(d.data.receipt,/服务器回执/)
    assert.equal(d.data.request.status,'accepted');assert.equal(d.data.request.scheduledDate,firstDate);assert.equal(scheduleCount(ra.id),1)
    assertNoAuthorization(d)
  })
  await run('L-UI-05','管家提议改期，显示原日程，业主拒绝后原日期仍在',async()=>{
    let d=await detail(ra,'yard-a');await command(d,'propose',{date:secondDate,reason:'QA 建议改期'})
    assert.equal(d.data.request.status,'reschedule-proposed');assert.equal(d.data.request.proposalDate,secondDate);assert.equal(d.data.request.scheduledDate,firstDate)
    await currentContext('demo-owner','yard-a','owner')
    d=await detail(ra,'yard-a')
    assert.ok(d.data.actions.some(x=>x.id==='confirm'));assert.ok(d.data.actions.some(x=>x.id==='reject'))
    await command(d,'reject',{reason:'QA 不同意'})
    assert.equal(d.data.request.status,'accepted');assert.equal(d.data.request.scheduledDate,firstDate);assert.equal(scheduleCount(ra.id),1)
    assertNoAuthorization(d)
  })
  await run('L-UI-06','另一版改期经业主明确同意后才替换日程',async()=>{
    await currentContext('demo-manager','yard-a','manager');let d=await detail(ra,'yard-a')
    await command(d,'propose',{date:thirdDate})
    assert.equal(d.data.request.scheduledDate,firstDate)
    await currentContext('demo-owner','yard-a','owner');d=await detail(ra,'yard-a')
    await command(d,'confirm')
    assert.equal(d.data.request.scheduledDate,thirdDate);assert.equal(d.data.request.status,'accepted');assert.equal(scheduleCount(ra.id),1)
    assertNoAuthorization(d)
  })
  await run('L-UI-07','业主乙未处理请求撤回，管家今日不再显示；原列表留痕',async()=>{
    await currentContext('demo-owner-other','yard-b','owner')
    const d=await detail(rb,'yard-b');await command(d,'withdraw',{reason:'QA 无需处理'})
    assert.equal(d.data.request.status,'withdrawn');assert.equal(scheduleCount(rb.id),0)
    await currentContext('demo-manager','yard-b','manager')
    const t=newPage('pages/today/index');await call(t,'onLoad');await call(t,'onShow')
    assert.ok(!t.data.groups.flatMap(g=>g.items).some(x=>x.id===rb.id))
    const list=newPage('pages/requests/index');await call(list,'onLoad');await call(list,'onShow')
    assert.ok(list.data.requests.some(x=>x.id===rb.id&&x.statusText==='已撤回'))
  })
  await run('L-UI-08','转交尚未接收仍原负责人，接收后新负责人可操作；同院双角色显式权限',async()=>{
    await currentContext('demo-manager','yard-a','manager')
    let d=await detail(ra,'yard-a')
    await command(d,'handoff',{managerId:'demo-dual',reason:'QA 同院转交'})
    assert.equal(d.data.request.assignedManagerId,'demo-manager');assert.equal(d.data.request.pendingHandoff.toManagerId,'demo-dual')
    await currentContext('demo-dual','yard-a','manager')
    const t=newPage('pages/today/index');await call(t,'onLoad');await call(t,'onShow')
    assert.ok(group(t,'accept-handoff').some(x=>x.id===ra.id))
    d=await detail(ra,'yard-a');await command(d,'acceptHandoff')
    assert.equal(d.data.request.assignedManagerId,'demo-dual');assert.equal(d.data.request.pendingHandoff,null);assert.equal(scheduleCount(ra.id),1)
    assertNoAuthorization(d)
  })
  await run('L-UI-09','跨院访问细节入口不请求错误对象，且切为业主后无管家操作',async()=>{
    await currentContext('demo-owner-other','yard-b','owner')
    const p=await detail(ra,'yard-a');assert.equal(p.data.request,null);assert.ok(p.data.error)
    await currentContext('demo-dual','yard-a','owner')
    const d=await detail(ra,'yard-a')
    assert.ok(!d.data.actions.some(x=>['accept','propose','handoff','decline'].includes(x.id)))
  })
  await run('L-UI-10','不同会话版本冲突保留原意见，核对新版不自动重发',async()=>{
    await currentContext('demo-owner','yard-a','owner')
    const r=await createRequest('QA 旧版冲突','point-a2',firstDate)
    const d=await detail(r,'yard-a')
    await call(d,'choose',data({id:'withdraw'}));await call(d,'reason',data({},'QA 保留原撤回意见'))
    // Second actual HTTP session accepts this request; this page retains its old version.
    const login=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})})
    const m=await login.json()
    const response=await fetch(origin+'/api/requests/'+r.id+'/reply',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+m.token,'X-Yard-Id':'yard-a','X-Role':'manager'},body:JSON.stringify({clientRequestId:'qa-ui-other-session-'+r.id,expectedVersion:d.data.request.version,action:'accept',date:firstDate})})
    assert.ok(response.ok);await call(d,'submit');assert.equal(d.data.conflict,true);assert.match(d.data.pendingSummary,/QA 保留原撤回意见/)
    const n=posts.length
    await call(d,'reviewConflict')
    assert.equal(posts.length,n);assert.equal(d.data.request.status,'accepted');assert.equal(d.data.conflict,false);assert.equal(d.data.choice,null);assert.match(d.data.error,/不允许原动作/)
    assert.equal(scheduleCount(r.id),1)
  })
  await run('L-UI-11','跨院切换后迟到旧详情响应不显示错误院',async()=>{
    await currentContext('demo-manager','yard-b','manager')
    const d=newPage('pages/request-detail/index')
    await call(d,'onLoad',{yardId:'yard-b',id:rb.id})
    holdPath='/api/requests/'+rb.id;d.onShow()
    for(let i=0;i<60&&!releaseHold;i++)await new Promise(r=>setTimeout(r,5))
    assert.ok(releaseHold,'response was not held')
    app.session.select('yard-a','manager');d.onHide()
    releaseHold();releaseHold=null;await idle()
    assert.equal(d.data.request,null)
    assert.notEqual(app.session.snapshot().context.yardId,'yard-b')
  })
  await run('L-UI-12','责任失效的合法本院今日待核对项，显式接手后才变更负责人',async()=>{
    await currentContext('demo-owner','yard-a','owner')
    const r=await createRequest('QA 待负责人核对','point-a2',firstDate)
    db.prepare('UPDATE memberships SET active=0 WHERE identity_id=? AND yard_id=? AND role=?').run('demo-manager','yard-a','manager')
    try{
      await currentContext('demo-dual','yard-a','manager')
      const today=newPage('pages/today/index');await call(today,'onLoad');await call(today,'onShow')
      const entry=group(today,'needs-assignment').find(x=>x.id===r.id)
      assert.ok(entry);assert.match(entry.nextText,/责任|核对/)
      const d=await detail(r,'yard-a')
      assert.equal(d.data.request.assignedManagerId,'demo-manager');assert.equal(d.data.request.needsAssignment,true)
      assert.ok(d.data.actions.some(x=>x.id==='claim'));assert.ok(!d.data.actions.some(x=>x.id==='accept'))
      await command(d,'claim')
      assert.equal(d.data.request.assignedManagerId,'demo-dual');assert.equal(d.data.request.needsAssignment,false);assert.equal(d.data.request.status,'awaiting-reply')
      assert.equal(scheduleCount(r.id),0);assertNoAuthorization(d)
    }finally{db.prepare('UPDATE memberships SET active=1 WHERE identity_id=? AND yard_id=? AND role=?').run('demo-manager','yard-a','manager')}
  })
  await run('L-UI-13','历史回执重放刷新现版本并明确历史提示，不恢复过时动作',async()=>{
    await currentContext('demo-owner','yard-a','owner');const r=await createRequest('QA 历史回执','point-a1',firstDate)
    await currentContext('demo-manager','yard-a','manager');const d=await detail(r,'yard-a')
    await call(d,'choose',data({id:'accept'}))
    dropPath='/api/requests/'+r.id+'/reply';await call(d,'submit')
    assert.equal(d.data.pending,true);assert.equal(scheduleCount(r.id),1)
    const id=posts.at(-1).body.clientRequestId
    // A separate device of the same authorized manager proposes a new date after the first command succeeded.
    const login=await fetch(origin+'/api/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'demo-manager'})})
    const m=await login.json()
    const current=await fetch(origin+'/api/requests/'+r.id,{headers:{Authorization:'Bearer '+m.token,'X-Yard-Id':'yard-a','X-Role':'manager'}}).then(x=>x.json())
    const response=await fetch(origin+'/api/requests/'+r.id+'/reply',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+m.token,'X-Yard-Id':'yard-a','X-Role':'manager'},body:JSON.stringify({clientRequestId:'qa-ui-historical-'+r.id,expectedVersion:current.request.version,action:'propose',date:secondDate})})
    assert.ok(response.ok)
    await call(d,'submit')
    assert.equal(posts.at(-1).body.clientRequestId,id)
    assert.match(d.data.receipt,/历史提交回执/)
    assert.equal(d.data.request.status,'reschedule-proposed');assert.equal(d.data.request.proposalDate,secondDate);assert.equal(d.data.request.scheduledDate,firstDate)
    assert.ok(!d.data.actions.some(x=>x.id==='accept'));assert.equal(scheduleCount(r.id),1)
  })
}catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{if(releaseHold)releaseHold();await idle();await srv.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'Node wx shim → actual isolated HTTP backend',nativeWeChatVerified:false}}))
if(failed)process.exitCode=1
