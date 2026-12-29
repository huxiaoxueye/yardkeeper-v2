const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const root=path.resolve(__dirname,'..')
const api=require('../utils/api')
const {createState}=require('../utils/state')
const {receiptObject}=require('../utils/v02-page')
const pages=['onboarding-create','onboarding','handover','mandates','public-intros']
const ids={manager:'m1',owner:'o1'}
const onb={yardId:'y1',managerId:'m1',ownerId:'o1',status:'draft',authorizationEffective:false,pending:['确认交接现状'],canActivate:false,activatedAt:null}
const points=[{id:'p1',yardId:'y1',name:'排水口',zoneId:'z1',shortNo:'P01'},{id:'p2',yardId:'y1',name:'花架',zoneId:'z1',shortNo:'P02'}],zones=[{id:'z1',yardId:'y1',name:'后院'}]
const version=(id,state,items=[],authorId='m1')=>({id,yardId:'y1',state,items,authorId,revision:1,contentRevision:1,allowedActions:['confirm','return'],custodyDeclaration:'none',custodyReason:'',custody:[],evidence:[]})
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
function err(status,code=''){const e=Error('test error');e.status=status;e.code=code;return e}
let nextId=0
function harness(role,extra={}){
 const calls=[],nav=[],orig={request:api.request,requestId:api.requestId,entry:api.entry,home:api.home,relaunch:api.relaunch,navigate:api.navigate}
 const state=createState()
 const sIdentity=role==='owner'?'o1':'m1'
 state.acceptSession({token:'s-'+(++nextId),identity:{id:sIdentity,name:'合成身份'},yards:[{id:'y1',name:'合成一院',roles:extra.roles||[role]},{id:'y2',name:'合成二院',roles:[role]}]})
 state.select('y1',role)
 let app={session:state}
 global.getApp=()=>app
 global.wx={hideShareMenu(){}}
 api.requestId=()=> 'r'+(++nextId)
 api.entry=()=>nav.push('entry')
 api.home=()=>nav.push('home')
 api.relaunch=url=>nav.push(url)
 api.navigate=url=>nav.push(url)
 let handler=async(url,opts)=>{
  if(opts.method==='POST')throw Error('unexpected post '+url)
  return {'/api/onboarding':{yardId:'y1',onboarding:{...onb,...extra.onb}},'/api/zones':{yardId:'y1',zones,points},
   '/api/handover':{yardId:'y1',capabilities:{custodyVersion:1,evidenceVersion:0},allowedActions:['create'],managers:[],versions:extra.handover||[]},'/api/mandates':{yardId:'y1',versions:extra.mandates||[]},
   '/api/public-intros':{yardId:'y1',versions:extra.intros||[],publicEnabled:!!extra.publicEnabled},
   '/api/onboarding/eligible-owners':{yardId:'y1',owners:[{id:'o1',name:'业主'}]},'/api/health':{demo:true},'/api/me':{yards:state.snapshot().yards},
   '/api/onboarding/demo-owners':{owners:[{id:'m1',name:'管家'},{id:'o1',name:'业主'}]}}[url]
 }
 api.request=async (url,opts={})=>{calls.push({url,method:opts.method||'GET',scope:opts.scope,data:opts.data,context:opts.snapshot&&opts.snapshot.context});return handler(url,opts)}
 const defaultHandler=handler
 function page(name,query={}){
  let def
  global.Page=v=>def=v
  const file=path.resolve(root,'pages',name,'index.js');delete require.cache[file];require(file)
  const p={...def,data:JSON.parse(JSON.stringify(def.data)),setData(v){Object.assign(this.data,v)}}
  p.onLoad(query);return p
 }
 return {calls,nav,state,page,handle(fn){handler=(u,o)=>fn(u,o,defaultHandler)},done(){Object.assign(api,orig);delete global.getApp;delete global.wx;delete global.Page}}
}
test('5个新增原生页面已正式登记，JS/JSON 可解析，WXML 事件可定位',()=>{
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json')))
 assert.equal(app.pages.length,23)
 for(const n of pages){
  const folder=path.join(root,'pages',n)
  const js=fs.readFileSync(path.join(folder,'index.js'),'utf8'),common=fs.readFileSync(path.join(root,'utils/v02-page.js'),'utf8'),xml=fs.readFileSync(path.join(folder,'index.wxml'),'utf8')
  new vm.Script(js);JSON.parse(fs.readFileSync(path.join(folder,'index.json')))
  for(const m of xml.matchAll(/bind(?:tap|input|change)="([\w]+)"/g))assert.match(js+'\n'+common,new RegExp('\\b'+m[1]+'\\s*\\('),n+': '+m[1])
  assert.equal(app.pages.includes('pages/'+n+'/index'),true)
 }
})
test('建院请求明确 manager，不带当前院号；普通 identity 仍无 role',()=>{
 const s={token:'t',context:{yardId:'old',role:'owner'},yards:[{id:'old',roles:['owner','manager']}]}
 assert.deepEqual(api.buildHeaders(s,'create-yard'),{'content-type':'application/json','cache-control':'no-cache',Authorization:'Bearer t','X-Role':'manager'})
 assert.equal(api.buildHeaders(s,'identity')['X-Role'],undefined)
})
test('建院排除本人，错误网络回执未确认且重新进入仍用原编号与原请求；刷新成员后才进入新院',async()=>{
 const h=harness('manager')
 try{
  const p=h.page('onboarding-create');await p.onShow()
  assert.deepEqual(p.data.owners.map(x=>x.id),['o1'])
  p.edit(evt({field:'name'},'新的合成院'));p.selectOwner(evt({},'0'))
  let attempts=0
  h.handle(async(u,o,f)=>{
   if(u==='/api/onboarding'&&o.method==='POST'){
    if(++attempts===1)throw Object.assign(Error('网络中断'),{network:true})
    return {yardId:'new1',yard:{id:'new1',name:'新的合成院'},onboarding:{yardId:'new1',ownerId:'o1',managerId:'m1',status:'draft'},replayed:true}
   }
   if(u==='/api/me'&&attempts===2)return {yards:[...h.state.snapshot().yards,{id:'new1',name:'新的合成院',roles:['manager']}]}
   return f(u,o)
  })
  await p.submit()
  assert.equal(p.data.pending,true);assert.equal(p.data.created,null)
  p.edit(evt({field:'name'},'错误的新内容'));p.onHide()
  const again=h.page('onboarding-create');await again.onShow()
  assert.equal(again.data.pending,true);await again.retry()
  const posts=h.calls.filter(x=>x.method==='POST')
  assert.equal(posts.length,2);assert.deepEqual(posts[0].data,posts[1].data);assert.equal(posts[1].scope,'create-yard')
  assert.equal(again.data.created.id,'new1');assert.equal(h.state.snapshot().context.yardId,'y1')
  await again.openYard();assert.equal(h.state.snapshot().context.yardId,'new1');assert.match(h.nav.at(-1),/onboarding\/index\?yardId=new1/)
 }finally{h.done()}
})
test('当前账号只有业主权限时不允许演示建院',async()=>{
 const h=harness('owner')
 try{const p=h.page('onboarding-create');await p.onShow();assert.equal(p.data.demo,false);await p.submit();assert.equal(h.calls.some(x=>x.method==='POST'),false)}
 finally{h.done()}
})
test('勘察不自动启用，短号必须中性且点位回执须与区域、短号相符',async()=>{
 const h=harness('manager')
 try{
 const p=h.page('onboarding');await p.onShow()
 assert.equal(p.data.canActivate,false);assert.equal(p.data.onboarding.authorizationEffective,false);await p.activate()
 p.chooseZone(evt({},0));p.edit(evt({field:'pointName'},'新点'));p.edit(evt({field:'pointType'},'设施'))
 p.edit(evt({field:'pointShortNo'},'个人姓名'));await p.addPoint();assert.equal(h.calls.filter(x=>x.method==='POST').length,0)
 p.edit(evt({field:'pointShortNo'},'Z-3'))
 h.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',point:{id:'p3',yardId:'y1',name:'新点',zoneId:'other',shortNo:'Z-3',status:'not-recorded'}}:f(u,o))
 await p.addPoint();assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'')
 }finally{h.done()}
})
test('业主只能查看勘察、不能建分区或启用；已启用的历史点位只读',async()=>{
 for(const role of ['owner','manager']){
 const h=harness(role,{onb:{status:'active',activatedAt:'date',canActivate:false,authorizationEffective:true}})
 try{const p=h.page('onboarding');await p.onShow();assert.equal(p.data.canEdit,false);await p.addZone();await p.activate();assert.equal(h.calls.filter(x=>x.method==='POST').length,0)}
 finally{h.done()}
 }
})
test('交接全部未选择不提交；既有损坏必须写事实；保存草稿不产生启用/派工',async()=>{
 const h=harness('manager')
 try{
 const p=h.page('handover');await p.onShow()
 assert.deepEqual(p.data.items.map(x=>x.kind),['',''])
 await p.create();p.mark(evt({id:'p1',kind:'existing-damage'}));p.mark(evt({id:'p2',kind:'normal'}));await p.create()
 assert.equal(h.calls.filter(x=>x.method==='POST').length,0)
 p.note(evt({id:'p1'},'已有裂纹'))
 p.declaration(evt({value:'none'}))
 h.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',version:version('h1','draft',o.data.items)}:f(u,o))
 await p.create();const post=h.calls.filter(x=>x.method==='POST')
 assert.equal(post.length,1);assert.equal(post[0].url,'/api/handover');assert.equal(post[0].data.items[0].kind,'existing-damage')
 assert.equal(p.data.receipt.includes('服务端回执'),true)
 }finally{h.done()}
})
test('业主只能决定他人提交版本，退回原因必填，不把现状确认当委托',async()=>{
 const h=harness('owner',{handover:[version('h1','submitted'),version('h2','submitted',[],'o1')]})
 try{
 const p=h.page('handover');await p.onShow()
 assert.equal(p.data.canEdit,false);assert.equal(p.data.versions[0].canDecide,true);assert.equal(p.data.versions[1].canDecide,false)
 await p.transition(evt({id:'h2',action:'confirm'}));await p.transition(evt({id:'h1',action:'return'}))
 assert.equal(h.calls.filter(x=>x.method==='POST').length,0)
 p.reason(evt({id:'h1'},'补充现场照片'))
 h.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',version:version('h1','returned')}:f(u,o))
 await p.transition(evt({id:'h1',action:'return'}))
 assert.equal(h.calls.filter(x=>x.method==='POST')[0].url,'/api/handover/h1/return')
 assert.equal(h.calls.some(x=>x.url.includes('activate')),false)
 }finally{h.done()}
})
test('委托费用上限按整数分，不重复同服务；不委托显式为零，频次可空',async()=>{
 const h=harness('manager')
 try{
 const p=h.page('mandates');await p.onShow()
 p.choosePoint(evt({},0));p.edit(evt({field:'serviceCode'},'清沟'));p.edit(evt({field:'scopeDescription'},'仅检查'));p.edit(evt({field:'frequency'},'每周'))
 p.choosePrice(evt({id:'quoted'}));p.chooseAccept(evt({id:'owner'}));p.edit(evt({field:'feeYuan'},'180.50'));p.add()
 assert.equal(p.data.rows[0].feeLimitMinor,18050)
 p.edit(evt({field:'serviceCode'},'清沟'));p.edit(evt({field:'scopeDescription'},'同上'));p.edit(evt({field:'frequency'},'每周'))
 p.choosePrice(evt({id:'quoted'}));p.chooseAccept(evt({id:'owner'}));p.edit(evt({field:'feeYuan'},'0'));p.add();assert.equal(p.data.rows.length,1)
 p.choosePoint(evt({},1));p.edit(evt({field:'serviceCode'},'花架'));p.edit(evt({field:'scopeDescription'},'不在委托中'));p.edit(evt({field:'frequency'},''));p.choosePrice(evt({id:'excluded'}));p.chooseAccept(evt({id:'manager'}));p.add()
 assert.equal(p.data.rows[1].feeLimitMinor,0);assert.equal(p.data.rows[1].pricingKind,'excluded')
 p.chooseDate(evt({field:'effectiveFrom'},'2026-12-29'));p.chooseDate(evt({field:'effectiveTo'},'2027-12-28'))
 h.handle((u,o,f)=>o.method==='POST'?{yardId:'y1',version:{...version('m10','draft',o.data.items),effectiveFrom:o.data.effectiveFrom,effectiveTo:o.data.effectiveTo}}:f(u,o))
 await p.create();const post=h.calls.find(x=>x.method==='POST');assert.equal(post.url,'/api/mandates');assert.equal(post.data.items.length,2)
 assert.equal(post.data.items[0].feeLimitMinor,18050)
 }finally{h.done()}
})
test('不完整委托草稿不展示提交，已启用院落不允许再改合同',async()=>{
 for(const active of [false,true]){
 const h=harness('manager',{onb:active?{status:'active',activatedAt:'date'}:{},mandates:[version('m1','draft',[{pointId:'p1'}])]})
 try{const p=h.page('mandates');await p.onShow();assert.equal(p.data.canEdit,!active);assert.equal(p.data.versions[0].canSubmit,false);await p.transition(evt({id:'m1',action:'submit'}));assert.equal(h.calls.some(x=>x.method==='POST'),false)}
 finally{h.done()}
 }
})
test('管家预览仅呈现公开标题和简介，不允许发布或改变公开总开关',async()=>{
 const intro={...version('i1','draft'),pointId:'p2',title:'景物',summary:'请沿步道参观'}
 const h=harness('manager',{intros:[intro],publicEnabled:true})
 try{
 const p=h.page('public-intros');await p.onShow();assert.equal(p.data.canPublish,false)
 let previewed=false
 h.handle((u,o,f)=>{if(o.method==='POST'){previewed=true;return {yardId:'y1',version:{...intro,state:'previewed',previewedBy:'m1',privateField:'不得呈现'}}}if(u==='/api/public-intros'&&previewed)return {yardId:'y1',versions:[{...intro,state:'previewed',previewedBy:'m1'}],publicEnabled:true};return f(u,o)})
 await p.preview(evt({id:'i1'}));assert.deepEqual(p.data.preview,{id:'i1',title:'景物',summary:'请沿步道参观'})
 p.privacy(evt({},['privacy']));p.settings(evt({},['setting']));await p.publish();await p.settingsToggle()
 assert.deepEqual(h.calls.filter(x=>x.method==='POST').map(x=>x.url),['/api/public-intros/i1/preview'])
 }finally{h.done()}
})
test('业主明确预览和勾选后才能发布；全院关闭时即使预览也禁止，布尔 false 回执有效',async()=>{
 const intro={...version('i1','draft'),pointId:'p2',title:'景物',summary:'公开文字'}
 const h=harness('owner',{intros:[intro],publicEnabled:false})
 try{
 let state='draft',publicEnabled=false
 h.handle((u,o,f)=>{
 if(o.method==='POST'){
 if(u==='/api/public-settings'){publicEnabled=o.data.enabled;return {yardId:'y1',publicEnabled}}
 if(u.endsWith('/preview')){state='previewed';return {yardId:'y1',version:{...intro,state,previewedBy:'o1'}}}
 if(u.endsWith('/publish')){state='published';return {yardId:'y1',version:{...intro,state,previewedBy:'o1'}}}
 if(u.endsWith('/withdraw')){state='withdrawn';return {yardId:'y1',version:{...intro,state}}}
 }
 if(u==='/api/public-intros')return {yardId:'y1',versions:[{...intro,state,previewedBy:'o1'}],publicEnabled}
 return f(u,o)
 })
 const p=h.page('public-intros');await p.onShow();await p.preview(evt({id:'i1'}));p.privacy(evt({},['privacy']));await p.publish();assert.equal(state,'previewed')
 p.settings(evt({},['setting']));await p.settingsToggle();assert.equal(publicEnabled,true);assert.equal(p.data.preview,null)
 await p.publish();assert.equal(state,'previewed')
 await p.preview(evt({id:'i1'}));await p.publish();assert.equal(state,'previewed')
 p.privacy(evt({},['privacy']));await p.publish();assert.equal(state,'published')
 const post=h.calls.filter(x=>x.url.endsWith('/publish'))[0];assert.equal(post.data.privacyConfirmed,true)
 await p.withdraw(evt({id:'i1'}));assert.equal(state,'withdrawn')
 p.settings(evt({},['setting']));await p.settingsToggle();assert.equal(publicEnabled,false);assert.equal(p.data.receipt.includes('服务端回执'),true)
 assert.equal(receiptObject({publicEnabled:false},'publicEnabled',x=>x===false),true)
 }finally{h.done()}
})
test('身份或院落改变后，旧页面不允许提交，重新显示清空私有列表',async()=>{
 const h=harness('manager')
 try{const p=h.page('onboarding');await p.onShow();h.state.select('y2','manager');p.edit(evt({field:'zoneName'},'错误写入'));await p.addZone();await p.onShow();assert.equal(p.data.blocked,true);assert.deepEqual(p.data.points,[]);assert.equal(h.calls.some(x=>x.method==='POST'),false)}
 finally{h.done()}
})
test('明确拒绝的状态冲突不锁死表单；未知回执或编号冲突则保存同编号',async()=>{
 const h=harness('manager')
 try{
 const p=h.page('onboarding');await p.onShow();p.edit(evt({field:'zoneName'},'分区'))
 h.handle((u,o,f)=>o.method==='POST'?Promise.reject(err(409,'STATE_CONFLICT')):f(u,o))
 await p.addZone();assert.equal(p.data.pending,false);assert.equal(p.data.zoneName,'分区')
 h.handle((u,o,f)=>o.method==='POST'?Promise.reject(err(409,'IDEMPOTENCY_CONFLICT')):f(u,o))
 await p.addZone();assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'')
 }finally{h.done()}
})
test('已有演示院仅明确选择本院有效业主并提交才开始接手',async()=>{
 const h=harness('manager',{onb:{managerId:null,ownerId:null}})
 try{
  const p=h.page('onboarding');await p.onShow()
  assert.equal(p.data.canStart,true);assert.equal(p.data.canEdit,false)
  await p.start();assert.equal(h.calls.filter(x=>x.method==='POST').length,0)
  p.chooseOwner(evt({},0))
  let started=false
  h.handle((u,o,f)=>{
   if(o.method==='POST'){started=true;return {yardId:'y1',onboarding:{...onb}}}
   if(u==='/api/onboarding'&&started)return {yardId:'y1',onboarding:{...onb}}
   return f(u,o)
  })
  await p.start()
  const posts=h.calls.filter(x=>x.method==='POST');assert.equal(posts.length,1);assert.equal(posts[0].url,'/api/onboarding/start');assert.equal(posts[0].data.ownerId,'o1')
  assert.equal(p.data.canEdit,true);assert.equal(p.data.onboarding.authorizationEffective,false)
 }finally{h.done()}
})
test('当前有效业主即使尚未开始接手，仍可关闭本院旧公开内容',async()=>{
 const h=harness('owner',{onb:{managerId:null,ownerId:null},publicEnabled:true})
 try{
  const p=h.page('public-intros');await p.onShow();assert.equal(p.data.canPublish,true)
  let enabled=true
  h.handle((u,o,f)=>{
   if(o.method==='POST'){enabled=o.data.enabled;return {yardId:'y1',publicEnabled:enabled}}
   if(u==='/api/public-intros')return {yardId:'y1',versions:[],publicEnabled:enabled}
   return f(u,o)
  })
  p.settings(evt({},['setting']));await p.settingsToggle()
  assert.equal(p.data.publicEnabled,false)
 }finally{h.done()}
})
test('已启用但授权当前无效不误显示可重新接手、可修改或可收费',async()=>{
 const h=harness('manager',{onb:{status:'inactive',activatedAt:'已启用时刻',authorizationEffective:false,canActivate:false}})
 try{const p=h.page('onboarding');await p.onShow();assert.equal(p.data.canEdit,false);assert.equal(p.data.canStart,false);assert.equal(p.data.canActivate,false);assert.match(p.data.onboarding.statusText,/授权当前无效/)}
 finally{h.done()}
})
test('撤权其它院后原 V0.2 待确认提交不得因重新授权复活',async()=>{
 const h=harness('manager')
 try{
  let p=h.page('onboarding');await p.onShow();p.edit(evt({field:'zoneName'},'未确认分区'))
  h.handle((u,o,f)=>o.method==='POST'?Promise.reject(err(503)):f(u,o))
  await p.addZone();assert.equal(p.data.pending,true);p.onHide()
  h.state.select('y2','manager');h.state.refreshYards([{id:'y2',name:'乙院',roles:['manager']}])
  h.state.refreshYards([{id:'y1',name:'甲院',roles:['manager']},{id:'y2',name:'乙院',roles:['manager']}])
  h.state.select('y1','manager')
  p=h.page('onboarding');await p.onShow();assert.equal(p.data.pending,false)
 }finally{h.done()}
})
test('回执错误院号和内部读取错院 均阻断，保留原提交待核实',async()=>{
 const h=harness('manager')
 try{
  let p=h.page('onboarding');await p.onShow();p.edit(evt({field:'zoneName'},'新分区'))
  h.handle((u,o,f)=>o.method==='POST'?{yardId:'y2',zone:{id:'z3',yardId:'y1',name:'新分区'}}:f(u,o))
  await p.addZone();assert.equal(p.data.pending,true);assert.equal(p.data.receipt,'')
  h.handle((u,o,f)=>u==='/api/zones'?{yardId:'y1',zones:[{id:'z9',yardId:'y2'}],points:[]}:f(u,o))
  await p.onShow();assert.equal(p.data.blocked,true);assert.deepEqual(p.data.zones,[])
 }finally{h.done()}
})
test('历史预览回执不让已更新更高版本重新发布',async()=>{
 const intro={...version('i1','draft'),pointId:'p2',title:'景物',summary:'公开文字'}
 const h=harness('owner',{intros:[intro],publicEnabled:true})
 try{
  const p=h.page('public-intros');await p.onShow()
  let changed=false
  h.handle((u,o,f)=>{
   if(o.method==='POST'&&u.endsWith('/preview')){changed=true;return {yardId:'y1',version:{...intro,state:'previewed',previewedBy:'o1'},replayed:true}}
   if(u==='/api/public-intros'&&changed)return {yardId:'y1',versions:[{...intro,state:'previewed',previewedBy:'o1'},{...intro,id:'i2',revision:2}],publicEnabled:true}
   return f(u,o)
  })
  await p.preview(evt({id:'i1'}));assert.equal(p.data.preview,null);assert.match(p.data.error,/已变化/)
  p.privacy(evt({},['privacy']));await p.publish();assert.equal(h.calls.filter(x=>x.url.endsWith('/publish')).length,0)
 }finally{h.done()}
})
