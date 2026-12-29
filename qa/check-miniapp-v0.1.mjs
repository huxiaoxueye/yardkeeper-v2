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
let app,pageDef,dropPath=null,failBefore=null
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
let a,b,p1,p2,pb,old,scanPage,edit,firstId
try{
  await run('UI-01','原生小程序注册页与文件完整，非 HTML 伪装',async()=>{
    const manifest=JSON.parse(readFileSync(join(root,'app.json'),'utf8'))
    assert.ok(manifest.pages.includes('pages/entry/index'));assert.ok(manifest.pages.includes('pages/scan/index'))
    for(const route of manifest.pages){
      for(const ext of ['js','json','wxml'])assert.ok(existsSync(join(root,route+'.'+ext)),route+'.'+ext+' missing')
      const p=newPage(route)
      const wxml=readFileSync(join(root,route+'.wxml'),'utf8')
      assert.ok(wxml.includes('<view')||wxml.includes('<block'),route+' lacks native WXML')
      for(const m of wxml.matchAll(/\b(?:bind|catch)\w+\s*=\s*["']([^"'{}]+)["']/g))assert.equal(typeof p[m[1]],'function',route+' missing '+m[1])
    }
  })
  require(join(root,'app.js'));assert.ok(app.session)
  await call(app,'onLaunch',{})
  const db=srv.db
  const getCode=(yard,point)=>db.prepare('SELECT code FROM scan_codes WHERE yard_id=? AND point_id IS ? AND active=1').get(yard,point).code
  a={id:'yard-a',code:getCode('yard-a',null)};b={id:'yard-b',code:getCode('yard-b',null)};p1={id:'point-a1',code:getCode('yard-a','point-a1')};p2={id:'point-a2',code:getCode('yard-a','point-a2')};pb={id:'point-b1',code:getCode('yard-b','point-b1')}
  old=db.prepare('SELECT code FROM scan_codes WHERE active=0').get().code
  await run('UI-02','公开点位匿名访问仅公开标题与摘要',async()=>{const p=await scan(p1.code);assert.equal(p.data.result.visibility,'public');assert.deepEqual(Object.keys(p.data.result).sort(),['summary','title','visibility']);assert.equal(p.data.loggedIn,false)})
  await run('UI-03','匿名未公开与停码均无私人结果',async()=>{for(const c of [p2.code,pb.code,old]){const p=await scan(c);assert.equal(p.data.result,null);assert.ok(p.data.error)}})
  await run('UI-04','业主登录演示选择后首页实际显示授权院',async()=>{await signIn('demo-owner');const p=await loadHome();assert.equal(p.data.role,'owner');assert.equal(p.data.yardName,'示范院甲');assert.ok(p.data.sections.length>=4);assert.ok(p.data.sections.some(x=>x.empty.includes('不视为正常')))})
  await run('UI-05','业主同码私有点位、后端未记录状态不冒充正常',async()=>{scanPage=await scan(p1.code);assert.equal(scanPage.data.result.visibility,'private');assert.equal(scanPage.data.result.point.id,p1.id);assert.equal(scanPage.data.role,'owner');const s=scanPage.data.result.point.status;assert.ok(s&&s.includes('未记录'),'点位状态应保留且中文说明未记录')})
  await run('UI-06','位置不符后禁止同页请求入口',async()=>{const r=routes.length;await call(scanPage,'mismatch');await call(scanPage,'request');assert.equal(routes.length,r);assert.equal(scanPage.data.result,null);assert.equal(scanPage.data.mismatch,true)})
  await run('UI-07','业主扫码请求进入明确院落和点位，空选填说明可提交',async()=>{
    scanPage=await scan(p1.code)
    await call(scanPage,'request')
    const url=new URL(routes.at(-1),'https://local.invalid')
    assert.equal(url.pathname,'/pages/request-edit/index')
    assert.equal(url.searchParams.get('yardId'),a.id);assert.equal(url.searchParams.get('pointId'),p1.id)
    edit=newPage('pages/request-edit/index')
    await call(edit,'onLoad',Object.fromEntries(url.searchParams))
    assert.equal(edit.data.yardName,'示范院甲');assert.equal(edit.data.pointName,'甲院花架');assert.equal(edit.data.blocked,false)
    await call(edit,'edit',data({field:'title'},'合成扫码养护'))
    await call(edit,'submit')
    assert.ok(edit.data.receipt,'未收到有效请求回执')
    firstId=edit.data.receipt.id
    assert.equal(edit.data.receipt.pointId,p1.id);assert.equal(edit.data.receipt.authorization,false)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,1)
  })
  await run('UI-08','一次成功回执丢失，前端重试保留编号、无重复请求',async()=>{
    const p=newPage('pages/request-edit/index');await call(p,'onLoad',{yardId:a.id,pointId:p2.id})
    await call(p,'edit',data({field:'title'},'合成门窗检查'))
    await call(p,'edit',data({field:'description'},'合成测试'))
    dropPath='/api/requests';await call(p,'submit')
    assert.equal(p.data.receipt,null);assert.equal(p.data.pending,true);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,2)
    const id=posts.filter(x=>x.path==='/api/requests').at(-1).body.clientRequestId
    await call(p,'submit')
    assert.ok(p.data.receipt);assert.equal(p.data.receipt.pointId,p2.id);assert.equal(p.data.pending,false)
    assert.equal(posts.filter(x=>x.path==='/api/requests').at(-1).body.clientRequestId,id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,2)
  })
  await run('UI-09','请求回查对应编号与中文状态',async()=>{
    const p=newPage('pages/requests/index');await call(p,'onLoad');await call(p,'onShow')
    assert.ok(p.data.requests.some(x=>x.id===firstId));assert.equal(p.data.requests.length,2)
    assert.ok(p.data.requests.every(x=>x.statusText==='待管家回复'))
  })
  await run('UI-10','业主身份切换至管家、跨院扫码需明确选择',async()=>{
    await signIn('demo-manager')
    const h=await loadHome();assert.equal(h.data.choices.length,2);assert.equal(h.data.choosing,true)
    await call(h,'select',data({yard:a.id,role:'manager'}))
    assert.equal(h.data.role,'manager');assert.equal(h.data.yardName,'示范院甲');assert.equal(h.data.requestCount,2)
    const p=await scan(pb.code);assert.equal(p.data.result.visibility,'select-context');assert.equal(p.data.result.yard.id,b.id)
    await call(p,'select',data({role:'manager'}));assert.equal(p.data.result.visibility,'private');assert.equal(p.data.result.point.id,pb.id)
    const h2=await loadHome();assert.equal(h2.data.yardName,'示范院乙');assert.equal(h2.data.requestCount,0)
  })
  await run('UI-11','前端跨院位置参数不允许进入错误表单',async()=>{await signIn('demo-owner-other');const p=newPage('pages/request-edit/index');await call(p,'onLoad',{yardId:a.id,pointId:p1.id});assert.equal(p.data.blocked,true);const n=posts.length;await call(p,'submit');assert.equal(posts.length,n)})
  await run('UI-12','同人双角色明确选择、管家不能创建业主请求',async()=>{
    await signIn('demo-dual');const p=await loadHome();assert.equal(p.data.choices.length,2)
    const s=await scan(p1.code);assert.equal(s.data.result.visibility,'select-context');await call(s,'select',data({role:'manager'}));assert.equal(s.data.result.visibility,'private')
    const r=routes.length;await call(s,'request');assert.equal(routes.length,r)
    const e=newPage('pages/request-edit/index');await call(e,'onLoad',{yardId:a.id,pointId:p1.id});assert.equal(e.data.blocked,true)
  })
  await run('UI-13','其它院业主扫码可见公开点位但无私人对象',async()=>{await signIn('demo-owner-other');const s=await scan(p1.code);assert.equal(s.data.result.visibility,'public');assert.equal(s.data.result.yard,undefined);const q=await scan(p2.code);assert.equal(q.data.result,null);assert.ok(q.data.error)})
  await run('UI-14','登录访客无授权院落、仅公开码',async()=>{await signIn('demo-visitor');const h=await loadHome();assert.equal(h.data.noYards,true);assert.equal(h.data.choices.length,0);const p=await scan(p1.code);assert.equal(p.data.result.visibility,'public')})
  await run('UI-15','扫码入口与位置核对不额外生成请求',async()=>assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,2))
  await run('UI-16','联系管家真实留言回执，丢回执原编号重试且不产生安排',async()=>{
    await signIn('demo-owner')
    const p=newPage('pages/contact/index');await call(p,'onLoad');await call(p,'onShow')
    await call(p,'edit',data({},'QA 仅留言，不是服务请求'))
    dropPath='/api/contact';await call(p,'send')
    assert.equal(p.data.receipt,'');assert.equal(p.data.pending,true)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM contact_messages').get().n,1)
    const id=posts.filter(x=>x.path==='/api/contact').at(-1).body.clientRequestId
    await call(p,'send')
    assert.ok(p.data.receipt);assert.equal(p.data.pending,false)
    assert.equal(posts.filter(x=>x.path==='/api/contact').at(-1).body.clientRequestId,id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM contact_messages').get().n,1)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,2)
  })
  await run('UI-17','联系记录跟随院落身份，管家同院可见、其它院无内容',async()=>{
    await signIn('demo-manager');const h=await loadHome()
    await call(h,'select',data({yard:a.id,role:'manager'}))
    const p=newPage('pages/contact/index');await call(p,'onLoad');await call(p,'onShow')
    assert.equal(p.data.messages.length,1);assert.equal(p.data.yardName,'示范院甲')
    await call(h,'select',data({yard:b.id,role:'manager'}));await call(p,'onShow')
    assert.equal(p.data.messages.length,0);assert.equal(p.data.yardName,'示范院乙')
  })
  await run('UI-18','匿名扫未公开点位后登录已绑定业主，必须回原码且原点位正确',async()=>{
    app.session.reset()
    const p=await scan(p2.code);assert.equal(p.data.result,null);assert.equal(p.data.canLogin,true)
    await call(p,'login');const entryURL=new URL(routes.at(-1),'https://local.invalid')
    assert.equal(entryURL.pathname,'/pages/entry/index');assert.equal(entryURL.searchParams.get('returnCode'),p2.code)
    const e=newPage('pages/entry/index');await call(e,'onLoad',Object.fromEntries(entryURL.searchParams))
    await call(e,'signIn',data({id:'demo-owner'}))
    const returned=new URL(routes.at(-1),'https://local.invalid')
    assert.equal(returned.pathname,'/pages/scan/index');assert.equal(returned.searchParams.get('code'),p2.code)
    const resumed=await scan(returned.searchParams.get('code'));assert.equal(resumed.data.result.visibility,'private');assert.equal(resumed.data.result.point.id,p2.id)
  })
  await run('UI-19','退出失败不声称服务器已撤销，仅清本机并提醒不确定',async()=>{
    const h=await loadHome()
    const prior=modals.length
    failBefore='/api/logout';await call(h,'logout')
    assert.equal(app.session.snapshot().token,'');assert.equal(app.session.snapshot().identity,null)
    assert.equal(modals.length,prior+1);assert.match(modals.at(-1).content,/未能确认服务器会话已撤销/);assert.equal(routes.at(-1),'/pages/entry/index')
  })
} catch(e){failed++;rows.push({id:'SETUP',detail:'测试前提异常',state:'FAIL',error:e.message})}
finally{await idle();await srv.close()}
for(const r of rows)console.log(JSON.stringify(r))
console.log(JSON.stringify({summary:{passed,failed,total:rows.length},environment:{node:process.version,scope:'Node wx shim → actual isolated HTTP backend',nativeWeChatVerified:false}}))
if(failed)process.exitCode=1
