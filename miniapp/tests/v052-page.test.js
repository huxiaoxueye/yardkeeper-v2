const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),c=require('../utils/v052-custody')
const mock=(role,capability)=>{let page,loader
const s={identity:{id:role==='owner'?'o1':'m1'},context:{yardId:'y1',role}}
const yardId='y1',version={id:'v1',yardId,revision:1,state:'submitted',authorId:'m1',contentRevision:1,allowedActions:['confirm','return'],items:[{pointId:'p1',kind:'normal',note:''}],custodyDeclaration:'none',custodyReason:'',custody:[],evidence:[]}
const results={'/api/onboarding':{yardId,onboarding:{yardId,managerId:'m1',ownerId:'o1'}},'/api/handover':{yardId,capabilities:capability?{custodyVersion:1,evidenceVersion:0}:{},allowedActions:['create'],managers:[{id:'m1',name:'管家1',yardId}],versions:[version]},'/api/zones':{yardId,zones:[],points:[{id:'p1',name:'门口',yardId}]}}
const base={pageBase(x){loader=x.load;return {data:structuredClone(x.initial),editable(){return true},setData(x){Object.assign(this.data,x)},fail(x){this.error=x},mutate(...x){this.command=x}}},viewRows:c.rows,txt:x=>typeof x==='string'?x.trim():'',presentVersion:x=>x,validId:c.safeId,requireYard(ss,r){if(r.yardId!==ss.context.yardId)throw Error('yard')},sameItems:()=>true}
vm.runInNewContext(fs.readFileSync(__dirname+'/../pages/handover/index.js','utf8'),{Page:x=>page=x,require:x=>x.endsWith('/api')?{request:async path=>results[path]}:x.endsWith('/v02-page')?base:c})
return {page,load:async()=>Object.assign(page.data,await loader.call(page,s)),results}}
test('no actual backend capability is read-only even for manager',async()=>{const x=mock('manager',false);await x.load();assert.equal(x.page.data.canEdit,false);x.page.create();assert.equal(x.page.command,undefined)})
test('new explicit custody required, no default normal or zero; manager valid create',async()=>{const x=mock('manager',true);await x.load();x.page.create();assert.ok(x.page.error);x.page.data.items[0].kind='normal';x.page.create();assert.ok(x.page.error.includes('请选择保管物'));x.page.data.custodyDeclaration='none';x.page.create();assert.equal(x.page.command[0],'/api/handover');assert.equal(x.page.command[1].custodyDeclaration,'none')})
test('owner can confirm exact allowed version only, cannot edit',async()=>{const x=mock('owner',true);await x.load();assert.equal(x.page.data.canEdit,false);x.page.transition({currentTarget:{dataset:{id:'v1',action:'confirm'}}});assert.equal(x.page.command[1].expectedContentRevision,1);x.page.command=undefined;x.page.data.versions[0].allowedActions=[];x.page.transition({currentTarget:{dataset:{id:'v1',action:'confirm'}}});assert.equal(x.page.command,undefined)})
test('historical snapshot survives rename, revoked custodian permits only return, inconsistent rows stop review',async()=>{
 const x=mock('owner',true),h=x.results['/api/handover'],v=h.versions[0]
 v.custodyDeclaration='listed'
 v.custody=[{pointId:'p1',kind:'key',reference:'KEY-1',status:'verified',unit:'把',amount:'0',reason:'',custodianId:'m1',custodianName:'合成旧称呼'}]
 await x.load()
 assert.equal(x.page.data.versions[0].custody[0].custodianName,'合成旧称呼')
 h.managers=[];v.allowedActions=['return'];await x.load()
 assert.equal(x.page.data.versions[0].canApprove,false)
 assert.equal(x.page.data.versions[0].canReturn,true)
 v.custody[0].yardId='y2';await assert.rejects(x.load())
 delete v.custody[0].yardId;v.custody[0].unit='张';await assert.rejects(x.load())
})
