const api=require('./api')
const stores=new WeakMap()
function pendingMap(session,s,identityOnly) {
  // Existing v0.1.1 session draft storage already invalidates permissions
  // and clears withdrawn roles in every yard. Keep only the no-yard create
  // command in an account-token-scoped store.
  if(!identityOnly)return {
    get(key){return session.isCurrent(s)?session.getDraft('__v02:'+key):undefined},
    set(key,entry){if(session.isCurrent(s))session.saveDraft('__v02:'+key,entry)},
    delete(key){if(session.isCurrent(s))session.clearDraft('__v02:'+key)}
  }
  let store=stores.get(session)
  if(!store||store.token!==s.token){store={token:s.token,values:new Map()};stores.set(session,store)}
  return store.values
}
function sameEntry(map,key,entry){const found=map.get(key);return found&&found.clientRequestId===entry.clientRequestId}
function pendingSummary(command){
  if(!command)return ''
  const b=command.body||{},path=command.action||''
  const action=path.endsWith('/activate')?'启用本院':path.endsWith('/confirm')?'确认指定版本':path.endsWith('/return')?'退回修正':path.endsWith('/submit')?'提交业主核对':path.endsWith('/preview')?'预览公开文字':path.endsWith('/publish')?'发布指定公开版本':path.endsWith('/withdraw')?'撤回公开介绍':path==='/api/public-settings'?(b.enabled?'开启公开能力':'关闭全院公开'):path==='/api/onboarding/start'?'开始接手已有院':path==='/api/onboarding'?'创建演示院草稿':path==='/api/zones'?'保存分区':path==='/api/points'?'保存点位':path==='/api/handover'?'保存现状草稿':path==='/api/mandates'?'保存委托草稿':path==='/api/public-intros'?'保存公开文字草稿':'原提交'
  return [action,b.name,b.title,typeof b.ownerId==='string'?'指定业主 '+b.ownerId:'',Array.isArray(b.items)?b.items.length+' 项':''].filter(Boolean).join(' · ')
}
function pendingKey(page,s){ return JSON.stringify([page,s.identity&&s.identity.id,s.context&&s.context.yardId,s.context&&s.context.role]) }
function checkSnapshot(s,expected,identityOnly) {
  return !!(s&&s.token&&s.identity&&expected&&s.identity.id===expected.identityId&&
    (identityOnly||s.context&&s.context.yardId===expected.yardId&&s.context.role===expected.role))
}
function viewRows(value){return Array.isArray(value)?value:[]}
function statusText(state){return ({draft:'草稿',submitted:'待业主确认',confirmed:'已确认',returned:'已退回',superseded:'已被新版替代',previewed:'已预览',published:'已发布',withdrawn:'已撤回',active:'已启用',inactive:'已启用 · 授权当前无效',ready:'待启用'})[state]||'状态待核对'}
function presentVersion(v){return {...v,stateText:statusText(v.state)}}
function requireYard(s,result,fields=[]){
  const yard=s.context&&s.context.yardId
  if(!yard||!result||result.yardId!==yard||fields.some(key=>!Array.isArray(result[key])||result[key].some(v=>!v||v.yardId!==yard)))throw Error('服务器记录所属院落不符，已停止展示。')
  return result
}
function sameItems(actual,expected,fields){
  function project(list){return list.map(x=>JSON.stringify(fields.map(k=>x[k]===undefined?null:x[k]))).sort()}
  return Array.isArray(actual)&&Array.isArray(expected)&&JSON.stringify(project(actual))===JSON.stringify(project(expected))
}
function txt(v){return typeof v==='string'?v.trim():''}
function receiptObject(result,key,predicate){if(!result||!Object.prototype.hasOwnProperty.call(result,key))return false;const o=result[key];return key==='publicEnabled'?typeof o==='boolean'&&!!predicate(o):!!(o&&typeof o==='object'&&predicate(o))}
function receiptScope(r,entry,s,scope){
  if(scope==='create-yard'){const o=r&&r.onboarding;return !!(r&&r.yard&&validId(r.yard.id)&&r.yardId===r.yard.id&&o&&o.yardId===r.yardId&&o.ownerId===entry.body.ownerId&&o.managerId===s.identity.id&&o.status==='draft')}
  const yard=s.context&&s.context.yardId
  if(!yard||!r||r.yardId!==yard)return false
  return entry.receiptType==='publicEnabled'||!!(r[entry.receiptType]&&r[entry.receiptType].yardId===yard)
}
function validId(v){return typeof v==='string'&&v.length>0}
function pageBase({key,initial,scope,load}) {
  const identityOnly=scope==='identity'||scope==='create-yard'
  function reset(){return {...initial,loading:false,blocked:false,busy:false,pending:false,pendingSummary:'',error:'',receipt:'',yardName:'',role:'',identityId:''}}
  return {
    data:reset(),
    onLoad(query){
      if(wx.hideShareMenu)wx.hideShareMenu()
      this.session=getApp().session
      const s=this.session.snapshot(),c=s.context
      this.expected={identityId:s.identity&&s.identity.id,yardId:c&&c.yardId,role:c&&c.role}
      if(query&&query.yardId&&query.yardId!==this.expected.yardId)this.expected=null
    },
    onShow(){return this.refresh()},
    onHide(){ this._seq=(this._seq||0)+1;this.setData(reset()) },
    onUnload(){this.onHide()},
    async refresh(options){
      if(!this.session)return
      const seq=(this._seq||0)+1;this._seq=seq
      const s=this.session.snapshot()
      if(!checkSnapshot(s,this.expected,identityOnly)){
        this.setData({...reset(),blocked:true,error:'当前账号、院落或身份已经变化，请返回重新进入。'});return
      }
      this.s=s; this._pendingKey=pendingKey(key,identityOnly?{...s,context:null}:s)
      const found=pendingMap(this.session,s,identityOnly).get(this._pendingKey)
      const data={...reset(),loading:true,yardName:s.context?s.context.yardName:'',role:s.context?s.context.role:'',identityId:s.identity.id,pending:!!found,pendingSummary:pendingSummary(found),error:found?'有一次提交尚未核实，请按原编号重试。':''}
      if(options&&options.receipt)data.receipt=options.receipt
      this.setData(data)
      try{
        const result=await load.call(this,s)
        if(this._seq!==seq||!this.session.isCurrent(s))return
        if(identityOnly&&scope==='create-yard'&&result.demo!==true){pendingMap(this.session,s,true).delete(this._pendingKey);this.setData({...result,loading:false,pending:false,pendingSummary:'',error:''})}
        else this.setData({...result,loading:false})
      }catch(e){
        if(this._seq!==seq||e.stale)return
        if(e.status===401){this.session.reset();api.entry();return}
        this.setData({loading:false,blocked:true,error:api.issueText(e)})
      }
    },
    current(){return this.s&&checkSnapshot(this.s,this.expected,identityOnly)&&this.session.isCurrent(this.s)&&!this.data.loading&&!this.data.blocked},
    editable(){return this.current()&&!this.data.busy&&!this.data.pending},
    edit(e){if(!this.editable())return;const f=e.currentTarget.dataset.field;if(Object.prototype.hasOwnProperty.call(initial,f))this.setData({[f]:e.detail.value})},
    fail(message){this.setData({error:message})},
    async mutate(action,body,receiptType,expect,success){
      if(!this.editable())return
      const s=this.s
      const entry={action,body:{...body},clientRequestId:api.requestId(),receiptType,expect,success}
      pendingMap(this.session,s,identityOnly).set(this._pendingKey,entry)
      await this.retry()
    },
    async retry(){
      if(!this.current()||this.data.busy||(scope==='create-yard'&&this.data.demo!==true))return
      const s=this.s,seq=this._seq,key=this._pendingKey,map=pendingMap(this.session,s,identityOnly),entry=map.get(key)
      if(!entry)return
      this.setData({busy:true,pending:true,pendingSummary:pendingSummary(entry),error:'',receipt:''})
      try{
        const r=await api.request(entry.action,{snapshot:s,scope,method:'POST',data:{...entry.body,clientRequestId:entry.clientRequestId}})
        if(!receiptScope(r,entry,s,scope)||!receiptObject(r,entry.receiptType,entry.expect))throw Error('服务端回执内容与提交不符，不能确认成功。')
        // Delete only this request. Never infer completion from a local state change.
        if(sameEntry(map,key,entry))map.delete(key)
        if(this._seq!==seq||!this.session.isCurrent(s))return
        if(typeof entry.success==='function'){await entry.success.call(this,r);return}
        await this.refresh({receipt:'已收到服务端回执，请查看当前状态。'})
      }catch(e){
        if(this._seq!==seq||e.stale||!this.session.isCurrent(s))return
        if(e.status===401){this.session.reset();api.entry();return}
        if((entry.action==='/api/handover'&&[413,415].includes(e.status))||[400,403,404,422].includes(e.status)||(e.status===409&&e.code==='STATE_CONFLICT')){
          if(sameEntry(map,key,entry))map.delete(key)
          this.setData({error:api.issueText(e),busy:false,pending:false,pendingSummary:''})
          if(e.status===403||e.status===404)this.setData({blocked:true})
        }else this.setData({error:api.issueText(e)+' 原提交编号不变，请先核对当前记录后按原编号重试。',busy:false,pending:true})
      }
    },
    home(){api.home()}
  }
}
module.exports={pageBase,viewRows,txt,statusText,presentVersion,validId,receiptObject,checkSnapshot,requireYard,sameItems}
