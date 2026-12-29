const test=require('node:test'),assert=require('node:assert/strict')
const {createState}=require('../utils/state')
const fixture={token:'t',identity:{id:'o1',name:'合成业主'},yards:[{id:'y1',name:'甲院',roles:['owner']}]}
const code='ABCDEFGHIJKLMNOPQRST',otherCode='ZYXWVUTSRQPONMLKJIHG'
const p1={id:'p1',yardId:'y1',name:'花架',type:'植物',status:'not-recorded',code}
const yard={id:'y1',name:'甲院'}
const payload={visibility:'private',yard,point:{id:'p1',name:'花架',type:'植物',status:'not-recorded'}}
const evt=(dataset,value)=>({currentTarget:{dataset},detail:{value}})
function session(){const s=createState();s.acceptSession(fixture);return s}
function mount(route,s,handler){
 let def;global.Page=p=>{def=p};global.getApp=()=>({session:s});global.wx={
  hideShareMenu(){},getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),request(o){handler(o)},
  navigateTo({url}){this.route=url},reLaunch({url}){this.route=url},stopPullDownRefresh(){}
 }
 const p='../pages/'+route+'/index';delete require.cache[require.resolve(p)];require(p)
 return {...def,data:JSON.parse(JSON.stringify(def.data)),setData(v){Object.assign(this.data,v)}}
}
const good=(o,data)=>o.success({statusCode:200,data})
const bad=(o,statusCode,code,message)=>o.success({statusCode,data:{error:{code,message}}})
test('同一扫码入口从实际 scan 页将原码、院和点传到请求，手工入口明确不带码',async()=>{
 const s=session();let calls=[]
 const serve=o=>{calls.push({url:o.url,data:o.data});if(o.url.includes('/api/scan/'))return good(o,payload);if(o.url.endsWith('/api/points'))return good(o,{yardId:'y1',points:[p1]});if(o.method==='POST')return good(o,{request:{id:'r1',yardId:'y1',pointId:'p1',authorization:false}})}
 const scan=mount('scan',s,serve);scan.onLoad({code});await scan.load();scan.request()
 const url=new URL(wx.route,'https://local.invalid');assert.equal(url.searchParams.get('scanCode'),code);assert.equal(url.searchParams.get('source'),'scan');assert.equal(url.searchParams.get('pointId'),'p1')
 const edit=mount('request-edit',s,serve);await edit.onLoad(Object.fromEntries(url.searchParams));edit.edit(evt({field:'title'},'扫码处理'));await edit.submit()
 assert.equal(calls.find(x=>x.data&&x.data.clientRequestId).data.scanCode,code);assert.ok(edit.data.receipt)
 const points=mount('points',s,serve);await points.load();points.manualRequest(evt({id:'p1'}))
 const manual=new URL(wx.route,'https://local.invalid');assert.equal(manual.searchParams.get('source'),'manual');assert.equal(manual.searchParams.has('scanCode'),false)
})
test('停码新写拒绝且不静默转手工；同点位手工与其它码的草稿隔离',async()=>{
 const s=session();const posts=[]
 const serve=o=>{if(o.url.includes('/api/scan/'))return good(o,payload);if(o.url.endsWith('/api/points'))return good(o,{yardId:'y1',points:[p1]});if(o.method==='POST'){posts.push(o.data);return bad(o,409,'SCAN_CONTEXT_INVALID','入口失效')}}
 let edit=mount('request-edit',s,serve);await edit.onLoad({source:'scan',scanCode:code,yardId:'y1',pointId:'p1'});edit.edit(evt({field:'title'},'原扫码请求'));await edit.submit()
 assert.equal(edit.data.blocked,true);assert.equal(edit.data.receipt,null);assert.equal(edit.data.pending,true);assert.equal(posts.length,1)
 await edit.submit();assert.equal(posts.length,1)
 edit=mount('request-edit',s,serve);await edit.onLoad({source:'manual',yardId:'y1',pointId:'p1'});assert.equal(edit.data.title,'');assert.equal(edit.data.pending,false)
 edit=mount('request-edit',s,serve);await edit.onLoad({source:'scan',scanCode:otherCode,yardId:'y1',pointId:'p1'});assert.equal(edit.data.title,'');assert.equal(edit.data.pending,false)
})
test('原扫码回执丢失且随后停码，仅原编号原内容查询历史结果',async()=>{
 const s=session(),posts=[];let stopped=false
 const serve=o=>{if(o.url.includes('/api/scan/'))return stopped?bad(o,404,'NOT_FOUND','标签无效'):good(o,payload);if(o.method==='POST'){posts.push({...o.data});if(posts.length===1){stopped=true;return o.fail()}return good(o,{request:{id:'r1',yardId:'y1',pointId:'p1',authorization:false},replayed:true,historicalReceipt:true})}}
 let edit=mount('request-edit',s,serve);await edit.onLoad({source:'scan',scanCode:code,yardId:'y1',pointId:'p1'});edit.edit(evt({field:'title'},'已发待回执'));await edit.submit()
 assert.equal(edit.data.pending,true);assert.equal(edit.data.receipt,null)
 edit=mount('request-edit',s,serve);await edit.onLoad({source:'scan',scanCode:code,yardId:'y1',pointId:'p1'})
 assert.equal(edit.data.scanInvalid,true);assert.equal(edit.data.pending,true);assert.equal(edit.data.blocked,false);edit.edit(evt({field:'title'},'不能改原件'))
 await edit.submit();assert.deepEqual(posts[0],posts[1]);assert.ok(edit.data.receipt)
})
test('缺失扫码参数或扫码结果与点位不符均禁止新写，不切为手工',async()=>{
 const s=session();let posts=0
 const serve=o=>{if(o.method==='POST'){posts++;return}good(o,payload)}
 for(const q of [{source:'scan',yardId:'y1',pointId:'p1'},{source:'manual',scanCode:code,yardId:'y1',pointId:'p1'},{source:'scan',scanCode:code,yardId:'y1',pointId:'p2'}]){
   const e=mount('request-edit',s,serve);await e.onLoad(q);assert.equal(e.data.blocked,true);await e.submit()
 }
 assert.equal(posts,0)
})
test('总码发请求亦传原码，无点位；位置不符本页停止登记',async()=>{
 const s=session(),posts=[]
 const serve=o=>{if(o.url.includes('/api/scan/'))return good(o,{visibility:'private',yard,point:null});if(o.method==='POST'){posts.push(o.data);good(o,{request:{id:'r2',yardId:'y1',pointId:null,authorization:false}})}}
 const e=mount('request-edit',s,serve);await e.onLoad({source:'scan',scanCode:code,yardId:'y1'});e.edit(evt({field:'title'},'整院事项'));await e.submit();assert.equal(posts[0].scanCode,code);assert.equal(posts[0].pointId,undefined);assert.ok(e.data.receipt)
 const wrong=mount('request-edit',s,serve);await wrong.onLoad({source:'scan',scanCode:code,yardId:'y1'});wrong.mismatch();await wrong.submit();assert.equal(posts.length,1);assert.equal(wrong.data.blocked,true)
})
test('业主首页只读本院未来计划安排，与沟通请求日程分开；错误院号独立提示',async()=>{
 const s=session();let wrong=false
 const serve=o=>{
  if(o.url.endsWith('/api/me'))return good(o,{yards:fixture.yards})
  if(o.url.endsWith('/api/home'))return good(o,{yard,role:'owner',risks:[],pending:[],recentResults:[],nextArrangements:[{id:'r1',title:'沟通安排',scheduledDate:'2099-01-02',status:'accepted',authorization:false}],requestCount:1})
  if(o.url.endsWith('/api/points'))return good(o,{yardId:'y1',points:[p1]})
  if(o.url.endsWith('/api/tasks'))return good(o,{yardId:'y1',occurrences:[{id:'p-future',yardId:wrong?'y2':'y1',pointId:'p1',serviceCode:'花架检查',slot:'2099-01-01T08:00',state:'scheduled'},{id:'p-past',yardId:'y1',pointId:'p1',serviceCode:'过去',slot:'2000-01-01T09:00',state:'scheduled'},{id:'p-paused',yardId:'y1',pointId:'p1',serviceCode:'暂停服务',slot:'2099-01-03T08:00',state:'paused'},{id:'p-done',yardId:'y1',pointId:'p1',serviceCode:'不冒充完成',slot:'2099-01-04T08:00',state:'reviewed'}]})
 }
 const home=mount('home',s,serve);await home.refresh();assert.deepEqual(home.data.planItems.map(x=>x.id),['p-future']);assert.equal(home.data.planPausedCount,1);assert.equal(home.data.sections.find(x=>x.key==='next').items[0].title,'沟通安排')
 wrong=true;await home.refresh();assert.equal(home.data.planItems.length,0);assert.ok(home.data.planError);assert.equal(home.data.error,'');assert.equal(home.data.sections.find(x=>x.key==='next').items.length,1)
})
