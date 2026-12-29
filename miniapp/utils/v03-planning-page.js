const api=require('./api')
const rows=v=>Array.isArray(v)?v:[]
const text=v=>typeof v==='string'?v.trim():''
const id=v=>typeof v==='string'&&v.length>0
function dateVal(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v}
const timeVal=v=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)
function chinaMinute(now=Date.now()){return new Date(now+8*3600000).toISOString().slice(0,16)}
function todayChina(now=Date.now()){
 const d=new Date(now+8*3600000)
 return d.toISOString().slice(0,10)
}
function sameContext(s,e){return !!(s&&s.token&&s.identity&&s.context&&e&&s.identity.id===e.identity&&s.context.role==='manager'&&s.context.yardId===e.yard)}
function mapFor(session,s){
 const key=k=>'__v03a:'+k
 return {has:k=>session.isCurrent(s)&&!!session.getDraft(key(k)),get:k=>session.isCurrent(s)?session.getDraft(key(k)):null,
 set(k,v){if(session.isCurrent(s))session.saveDraft(key(k),v)},delete(k){if(session.isCurrent(s))session.clearDraft(key(k))}}
}
function samePending(map,key,r){const current=map.get(key);return current&&current.clientRequestId===r.clientRequestId}
function requireYard(s,r,lists=[]){
 const yard=s.context&&s.context.yardId
 if(!yard||!r||r.yardId!==yard||lists.some(k=>!Array.isArray(r[k])||r[k].some(x=>!x||x.yardId!==yard)))throw Error('规划返回的院落或对象不匹配，已停止展示。')
 return r
}
function receiptYard(r,s){
 if(!r||r.yardId!==s.context.yardId)return false
 const yard=s.context.yardId
 for(const k of ['config','label','previousLabel','plan','occurrence','task','preview'])if(r[k]&&r[k].yardId!==yard)return false
 for(const k of ['occurrences','affected'])if(r[k]&&(!Array.isArray(r[k])||r[k].some(x=>!x||x.yardId!==yard)))return false
 return true
}
function pageBase({key,initial,load}){
 const clean=()=>({...initial,yardName:'',loading:false,error:'',receipt:'',blocked:false,busy:false,pending:false})
 return {
  data:clean(),
  onLoad(q){
   if(wx.hideShareMenu)wx.hideShareMenu()
   this.session=getApp().session
   const s=this.session.snapshot()
   this.expected={identity:s.identity&&s.identity.id,yard:s.context&&s.context.yardId}
   if(q&&q.yardId&&q.yardId!==this.expected.yard)this.expected=null
  },
  onShow(){return this.refresh()},
  onHide(){this._seq=(this._seq||0)+1;this.setData(clean())},
  onUnload(){this.onHide()},
  async refresh(options={}){
   if(!this.session)return
   const seq=(this._seq||0)+1;this._seq=seq
   const s=this.session.snapshot()
   if(!sameContext(s,this.expected)){
    this.setData({...clean(),blocked:true,error:'仅当前院落管家可操作。账号、院落或身份已改变，请重新进入。'});return
   }
   this.s=s
   this.pendingKey=JSON.stringify([key,s.identity.id,s.context.yardId])
   this.setData({...clean(),loading:true,yardName:s.context.yardName,pending:mapFor(this.session,s).has(this.pendingKey),receipt:options.receipt||''})
   try{
    const data=await load.call(this,s)
    if(this._seq!==seq||!this.session.isCurrent(s))return
    this.setData({...data,loading:false})
   }catch(e){if(this._seq!==seq||e.stale)return;if(e.status===401){this.session.reset();api.entry();return}this.setData({loading:false,blocked:true,error:api.issueText(e)})}
  },
  current(){return this.s&&sameContext(this.s,this.expected)&&this.session.isCurrent(this.s)&&!this.data.loading&&!this.data.blocked},
  editable(){return this.current()&&!this.data.busy&&!this.data.pending},
  edit(e){const f=e.currentTarget.dataset.field;if(this.editable()&&Object.prototype.hasOwnProperty.call(initial,f))this.setData({[f]:e.detail.value})},
  fail(x){this.setData({error:x})},
  async mutate(path,payload,expect,success){
   if(!this.editable())return
   const record={path,payload:JSON.parse(JSON.stringify(payload)),clientRequestId:api.requestId(),expect,success}
   mapFor(this.session,this.s).set(this.pendingKey,record)
   return this.retry()
  },
  async retry(){
   if(!this.current()||this.data.busy)return
   const s=this.s,seq=this._seq,map=mapFor(this.session,s),key=this.pendingKey,record=map.get(key)
   if(!record)return
   this.setData({busy:true,pending:true,error:'',receipt:''})
   try{
    const res=await api.request(record.path,{method:'POST',snapshot:s,data:{...record.payload,clientRequestId:record.clientRequestId}})
    if(!receiptYard(res,s)||!record.expect(res))throw Error('未收到与当前对象相符的服务端回执，暂不能确认成功。')
    if(samePending(map,key,record))map.delete(key)
    if(this._seq!==seq||!this.session.isCurrent(s))return
    if(record.success){await record.success.call(this,res);return}
    await this.refresh({receipt:'已收到服务端回执。当前状态以重新读取为准。'})
   }catch(e){
    if(this._seq!==seq||e.stale||!this.session.isCurrent(s))return
    if(e.status===401){this.session.reset();api.entry();return}
    if([400,403,404,422].includes(e.status)||(e.status===409&&['STATE_CONFLICT','VERSION_CONFLICT'].includes(e.code))){
     if(samePending(map,key,record))map.delete(key)
     this.setData({pending:false,busy:false,error:api.issueText(e)})
     if(e.status===403||e.status===404)this.setData({blocked:true})
    }else this.setData({busy:false,pending:true,error:api.issueText(e)+' 原编号和提交内容已保留，请核对现有状态后按原编号重试。'})
   }
  },
  home(){api.home()}
 }
}
const taskStatus=state=>({'published':'已发布','scheduled':'已安排','pending':'待执行','planned':'待执行','paused':'已暂停','in-progress':'进行中','review-pending':'待复核','reviewed':'已复核','not-inspected':'未检查','cancelled':'已取消','superseded':'已替代','completed':'已完成（须有执行依据）','active':'已启用'})[state]||'状态待核对'
module.exports={rows,text,id,dateVal,timeVal,todayChina,chinaMinute,pageBase,taskStatus,requireYard,receiptYard}
