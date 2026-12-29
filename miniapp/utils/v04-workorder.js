const api=require('./api')
const rows=v=>Array.isArray(v)?v:[]
const txt=v=>typeof v==='string'?v.trim():''
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(v)
const MAX_MINOR=100000000000
function yuanToMinor(value){
 const s=txt(value);if(!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(s))return null
 const p=s.split('.'),n=Number(p[0])*100+Number((p[1]||'').padEnd(2,'0'))
 return Number.isSafeInteger(n)&&n<=MAX_MINOR?n:null
}
function money(v){return Number.isSafeInteger(v)&&v>=0&&v<=MAX_MINOR?(v/100).toFixed(2):'未核实'}
function signed(v){return Number.isSafeInteger(v)&&Math.abs(v)<=MAX_MINOR?(v>0?'+':v<0?'−':'')+money(Math.abs(v)):'未核实'}
function chinaISO(date,time){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return null
 const t=Date.parse(date+'T'+time+':00+08:00')
 if(!Number.isFinite(t)||new Date(t+8*3600000).toISOString().slice(0,16)!==date+'T'+time)return null
 return new Date(t).toISOString()
}
function chinaText(v){const t=Date.parse(v);return Number.isFinite(t)?new Date(t+8*3600000).toISOString().slice(0,16).replace('T',' ')+' 北京时间':'未核实'}
const categories=[{id:'labor',label:'人工'},{id:'material',label:'材料'},{id:'travel',label:'交通'},{id:'outsourcing',label:'外包'}]
const categoryText=v=>(categories.find(x=>x.id===v)||{}).label||'费用类别待核对'
const orderState=v=>({'triage':'待核实','waiting-authorization':'等待授权','ready':'已授权待开始','in-progress':'处理中','progress-paused':'暂停待授权或核对','completion-pending':'完工待验收','rework':'要求复查','quality-confirmed':'质量已确认','closed':'已关闭','cancelled':'已取消'})[v]||'状态待核对'
const quoteState=v=>({draft:'报价草稿',pending:'待业主决定',approved:'已批准',rejected:'未获批准',withdrawn:'已撤回',expired:'已超期',superseded:'已由新版本替代'})[v]||'报价状态待核对'
const qualityState=v=>({unreviewed:'未验收', 'review-required':'待验收',accepted:'质量已确认',rework:'要求复查'})[v]||'质量状态待核对'
const financeState=v=>({pending:'费用待核对',disputed:'存在费用异议',reconciled:'已发起核账，待确认',settled:'已确认结清记录','not-required':'无需费用结算'})[v]||'费用状态待核对'
function scopeEqual(a,b){return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every(x=>b.some(y=>x.code===y.code&&x.description===y.description))}
function validOrder(o,expectedId,yard){
 const validMinor=v=>Number.isSafeInteger(v)&&v>=0&&v<=MAX_MINOR
 if(!(o&&id(o.id)&&(!expectedId||o.id===expectedId)&&o.yardId===yard&&Number.isSafeInteger(o.version)&&o.version>=1&&Array.isArray(o.scope)&&o.scope.length>0&&rows(o.scope).every(v=>id(v.code)&&txt(v.description))&&orderState(o.state)!=='状态待核对'&&qualityState(o.quality)!=='质量状态待核对'&&financeState(o.finance)!=='费用状态待核对'&&validMinor(o.actualMinor)&&validMinor(o.unapprovedMinor)&&o.unapprovedMinor<=o.actualMinor&&Number.isSafeInteger(o.expenseCount)&&o.expenseCount>=0))return false
 const a=o.authorization
 return a===null||!!(a&&['contract','quote'].includes(a.sourceType)&&id(a.sourceId)&&Number.isSafeInteger(a.sourceVersion)&&a.sourceVersion>=1&&Array.isArray(a.scope)&&a.scope.length>0&&a.scope.every(v=>id(v.code)&&txt(v.description))&&[a.limitMinor,a.reservedMinor,a.consumedMinor,a.releasedMinor].every(validMinor)&&a.limitMinor===a.reservedMinor+a.consumedMinor+a.releasedMinor)
}
function validExpenseRows(expenses,o){
 return Array.isArray(expenses)&&expenses.length===o.expenseCount&&!expenses.some(x=>!id(x.expenseKey)||!Number.isSafeInteger(x.amountMinor)||x.amountMinor<=0||typeof x.authorized!=='boolean')&&new Set(expenses.map(x=>x.expenseKey)).size===expenses.length&&expenses.reduce((n,x)=>n+x.amountMinor,0)===o.actualMinor&&expenses.filter(x=>!x.authorized).reduce((n,x)=>n+x.amountMinor,0)===o.unapprovedMinor
}
function actionList(result){
 const a=result&&Array.isArray(result.allowedActions)?result.allowedActions:result&&result.order&&result.order.allowedActions
 // Only explicit server-provided command identifiers are considered. Unknown types cannot grant actions.
 return [...new Set(rows(a).filter(x=>typeof x==='string'))]
}
function validQuote(q){return !!(q&&id(q.id)&&Number.isSafeInteger(q.revision)&&q.revision>=1&&Array.isArray(q.scope)&&q.scope.length&&q.scope.every(x=>id(x.code)&&txt(x.description))&&Array.isArray(q.lines)&&q.lines.length&&q.lines.every(x=>categories.some(c=>c.id===x.category)&&txt(x.description)&&Number.isSafeInteger(x.amountMinor)&&x.amountMinor>=0&&x.amountMinor<=MAX_MINOR)&&Number.isSafeInteger(q.totalMinor)&&q.totalMinor>=0&&q.totalMinor<=MAX_MINOR&&q.totalMinor===q.lines.reduce((n,x)=>n+x.amountMinor,0)&&Number.isFinite(Date.parse(q.expiresAt)))}
function quoteCan(q,o,actor,command,allowed){
 if(!validQuote(q)||!o||!allowed.includes(command)||!id(q.id)||!Number.isSafeInteger(q.revision))return false
 if(command==='decide-quote'||command==='ask-quote')return q.decidable===true&&q.state==='pending'&&q.approverId===actor&&q.authorId!==actor&&Date.parse(q.expiresAt)>Date.now()
 if(command==='submit-quote')return q.state==='draft'&&q.authorId===actor&&Date.parse(q.expiresAt)>Date.now()
 if(command==='reply-quote')return q.state==='pending'&&q.authorId===actor&&Date.parse(q.expiresAt)>Date.now()
 return true
}
function showOrder(o){return {...o,stateText:orderState(o.state),qualityText:qualityState(o.quality),financeText:financeState(o.finance),limitText:o.authorization?money(o.authorization.limitMinor):'尚无授权',actualText:money(o.actualMinor),unapprovedText:money(o.unapprovedMinor),reservedText:o.authorization?money(o.authorization.reservedMinor):'未授权',consumedText:o.authorization?money(o.authorization.consumedMinor):'未授权',releasedText:o.authorization?money(o.authorization.releasedMinor):'未授权'}}
function showQuote(q,o){
 const old=Number.isSafeInteger(q.oldLimitMinor)&&q.oldLimitMinor>=0?q.oldLimitMinor:null
 return {...q,stateText:['draft','pending'].includes(q.state)&&Date.parse(q.expiresAt)<=Date.now()?quoteState(q.state)+' · 已超时，不可批准':quoteState(q.state),moneyText:money(q.totalMinor),oldText:old===null?'查看历史授权记录':money(old),changeText:old===null?'未核实':q.totalMinor==null?'未核实':signed(q.totalMinor-old),expiresText:chinaText(q.expiresAt),lines:rows(q.lines).map((x,i)=>({...x,key:String(i),categoryText:categoryText(x.category),amountText:money(x.amountMinor)}))}
}
function validReceipt(result,{yard,orderId,version,action,body}){
 const r=result&&result.receipt,o=r&&r.order
 if(!result||result.yardId!==yard||!validOrder(o,orderId,yard))return false
 if(action==='create')return o.issueId===body.issueId&&o.pointId===body.pointId&&o.version===1
 if(!Number.isSafeInteger(version)||o.version!==version+1)return false
 if(action==='decide-quote')return r.quoteId===body.quoteId&&r.revision===body.revision&&r.authorized===(body.decision==='approved')&&(body.decision==='approved'?r.payment===false&&r.approvedBy===body.actorId&&r.limitMinor===body.quoteTotalMinor&&o.authorization&&o.authorization.sourceId===body.quoteId&&o.authorization.sourceVersion===body.revision&&o.authorization.limitMinor===body.quoteTotalMinor&&scopeEqual(o.authorization.scope,body.quoteScope)&&scopeEqual(o.scope,body.quoteScope):o.authorization?.sourceId===body.oldAuthorization?.sourceId&&o.authorization?.limitMinor===body.oldAuthorization?.limitMinor)
 if(action==='submit-quote')return r.quoteId===body.quoteId&&r.revision===body.revision&&r.state==='pending'&&r.authorization===false
 if(action==='create-quote')return id(r.quoteId)&&Number.isSafeInteger(r.revision)&&r.newTotalMinor===body.lines.reduce((n,x)=>n+x.amountMinor,0)&&r.oldLimitMinor===body.oldLimitMinor&&r.changeMinor===r.newTotalMinor-r.oldLimitMinor
 if(action==='ask-quote'||action==='reply-quote')return r.quoteId===body.quoteId&&r.authorization===false&&r.payment===false
 if(action==='record-expense')return r.expenseKey===body.expenseKey&&r.actualAmountMinor===body.amountMinor&&typeof r.authorized==='boolean'&&o.actualMinor===body.priorActualMinor+body.amountMinor&&o.unapprovedMinor===body.priorUnapprovedMinor+(r.authorized?0:body.amountMinor)&&o.expenseCount===body.priorExpenseCount+1
 if(action==='start')return o.state==='in-progress'
 if(action==='complete')return o.state==='completion-pending'&&Number.isSafeInteger(r.completionRevision)
 if(action==='review-quality')return o.quality===body.decision&&r.completionRevision===body.completionRevision
 if(action==='dispute-fee')return o.finance==='disputed'&&id(r.disputeId)
 if(action==='reconcile')return o.finance==='reconciled'&&id(r.reconciliationId)&&r.actualTotalMinor===body.actualTotalMinor
 if(action==='confirm-settlement')return o.finance==='settled'&&r.reconciliationId===body.reconciliationId&&r.payment===false&&r.actualTotalMinor===o.actualMinor&&r.actualTotalMinor===body.actualTotalMinor&&o.authorization?.reservedMinor===0
 if(action==='dispatch-contract')return o.state==='ready'&&o.authorization&&o.authorization.sourceType==='contract'&&o.authorization.sourceId===body.grantId&&o.authorization.limitMinor===body.limitMinor
 if(action==='cancel')return o.state==='cancelled'
 if(action==='close')return o.state==='closed'&&o.quality==='accepted'&&['settled','not-required'].includes(o.finance)
 return ['withdraw-quote','expire-quote'].includes(action)&&['waiting-authorization','progress-paused'].includes(o.state)
}
function pendingSummary(p){const b=p.body||{};return [p.action,p.expectedVersion?'版本 '+p.expectedVersion:'建单',b.decision?'决定 '+b.decision:'',p.extra?.quoteId?'报价 '+p.extra.quoteId:'',b.amountMinor!==undefined?'金额 '+money(b.amountMinor)+' 元':'',b.actualTotalMinor!==undefined?'实际总额 '+money(b.actualTotalMinor)+' 元':'',b.reason||b.question||b.summary||'',b.clientRequestId?'编号 '+b.clientRequestId:''].filter(Boolean).join(' · ')}
function pageBase({key,initial,read,detail=false,managerOnly=false}){
 const clean=()=>({...initial,yardName:'',role:'',loading:false,blocked:false,busy:false,pending:false,conflict:false,pendingSummary:'',receipt:'',error:''})
 return {
  data:clean(),
  onLoad(q={}){
   if(wx.hideShareMenu)wx.hideShareMenu()
   this.session=getApp().session;const s=this.session.snapshot(),c=s.context
   this.expected={identity:s.identity&&s.identity.id,yard:c&&c.yardId,role:c&&c.role}
   this.orderId=typeof q.id==='string'?q.id:''
   this.issueId=typeof q.issueId==='string'?q.issueId:''
   this.quoteId=typeof q.quoteId==='string'?q.quoteId:''
   if((q.yardId&&q.yardId!==this.expected.yard)||(detail&&!id(this.orderId)))this.expected=null
   this.draftKey='__v04:'+key+':'+(this.orderId||this.issueId||'')
  },
  onShow(){return this.refresh()},
  onHide(){if(typeof this.clearOriginal==='function')this.clearOriginal();this._seq=(this._seq||0)+1;this.setData(clean())},
  onUnload(){this.onHide()},
  same(s){const e=this.expected,c=s&&s.context;return !!(e&&s.token&&s.identity&&s.identity.id===e.identity&&c&&c.yardId===e.yard&&c.role===e.role&&(!managerOnly||c.role==='manager'))},
  async refresh(options={}){
   if(typeof this.clearOriginal==='function')this.clearOriginal()
   const seq=(this._seq||0)+1;this._seq=seq
   const s=this.session.snapshot()
   if(!this.same(s)){this.setData({...clean(),blocked:true,error:'当前账号、院落或角色变化，请从正确入口重新进入。'});return}
   this.s=s
   const p=this.session.getDraft(this.draftKey)
   this.setData({...clean(),yardName:s.context.yardName,role:s.context.role,loading:true,receipt:options.receipt||'',pending:!!p,conflict:!!p?.conflict,pendingSummary:p?pendingSummary(p):''})
   try{
    const value=await read.call(this,s)
    if(this._seq!==seq||!this.session.isCurrent(s))return
    this.setData({...value,loading:false})
   }catch(e){if(this._seq!==seq||e.stale)return;if(e.status===401){this.session.reset();api.entry();return}this.setData({loading:false,blocked:true,error:api.issueText(e)})}
  },
  ready(){return this.s&&this.same(this.s)&&this.session.isCurrent(this.s)&&!this.data.blocked&&!this.data.loading},
  editReady(){return this.ready()&&!this.data.pending&&!this.data.busy&&!this.data.conflict&&!this.data.evidencePending&&!this.data.viewBusy},
  fail(message){this.setData({error:message})},
  can(action){return this.editReady()&&rows(this.data.allowedActions).includes(action)},
  async sendCommand(action,path,payload,extra={}){
   if(!this.can(action))return
   const s=this.s,order=this.data.order
   const version=action==='create'?null:order?.version
   if(action!=='create'&&(!validOrder(order,this.orderId,s.context.yardId)||!Number.isSafeInteger(version)))return
   const body={...JSON.parse(JSON.stringify(payload)),clientRequestId:api.requestId()}
   if(version!==null)body.expectedVersion=version
   const record={action,path,body,expectedVersion:version,extra}
   this.session.saveDraft(this.draftKey,record)
   return this.retry()
  },
  async retry(){
   if(!this.ready()||this.data.busy||this.data.conflict)return
   const s=this.s,seq=this._seq,p=this.session.getDraft(this.draftKey)
   if(!p)return
   this.setData({pending:true,busy:true,error:'',receipt:'',pendingSummary:pendingSummary(p)})
   try{
    const result=await api.request(p.path,{method:'POST',snapshot:s,data:p.body})
    if(!validReceipt(result,{yard:s.context.yardId,orderId:p.action==='create'?'':this.orderId,version:p.expectedVersion,action:p.action,body:{...p.body,...p.extra}}))throw Error('回执与当前工单、版本或操作不符，请按原编号重试。')
    if(!this.session.isCurrent(s))return
    this.session.clearDraft(this.draftKey)
    if(this._seq!==seq)return
    if(p.action==='create'){this.setData({pending:false,busy:false,created:result.receipt.order,receipt:'已收到工单登记回执，不等于授权、派工或结算。'});return}
    let message='已收到服务器'+(result.replayed?'历史':'')+'回执，正在重新核对当前工单。'
    if(p.action==='record-expense')message=result.receipt.authorized?'已登记该笔实际费用。':'该笔实际费用已记录，但未获授权或超出范围/上限，仍待核对。'
    if(p.action==='decide-quote')message=p.body.decision==='approved'?'已收到报价授权回执。没有在线扣款。':'已收到拒绝回执，不代表新范围获授权。'
    if(p.action==='confirm-settlement')message='已确认凭证对应的结清记录。系统未扣款。'
    await this.refresh({receipt:message})
   }catch(e){
    if(e.stale||!this.session.isCurrent(s)||this._seq!==seq)return
    if(e.status===401){this.session.reset();api.entry();return}
    if(e.status===409&&['WORK_CONFLICT','STATE_CONFLICT','VERSION_CONFLICT'].includes(e.code)){
     this.session.saveDraft(this.draftKey,{...p,conflict:true})
     this.setData({busy:false,conflict:true,error:api.issueText(e)+' 本次被拒绝。刷新并重新核对，不能自动改版本重发。'})
    }else if([400,403,404,422].includes(e.status)){
     this.session.clearDraft(this.draftKey);this.setData({busy:false,pending:false,error:api.issueText(e)})
     if(e.status===403||e.status===404)this.setData({...clean(),blocked:true,error:api.issueText(e)})
    }else this.setData({busy:false,error:api.issueText(e)+' 原提交内容和编号已保留，请按原编号重试。'})
   }
  },
  async reviewConflict(){
   if(!this.ready()||!this.data.conflict)return
   const p=this.session.getDraft(this.draftKey)
   if(!p?.conflict)return
   await this.refresh()
   if(!this.ready()||this.data.blocked)return
   this.session.clearDraft(this.draftKey)
   this.setData({pending:false,conflict:false,busy:false,pendingSummary:'',error:'已重新读取当前记录。请根据当前版本重新选择动作；旧决定不会自动提交。'})
  },
  list(){api.relaunch('/pages/workorders/index')},
  home(){api.home()}
 }
}
module.exports={rows,txt,id,yuanToMinor,money,signed,chinaISO,chinaText,categories,categoryText,orderState,quoteState,qualityState,financeState,validOrder,actionList,quoteCan,validQuote,scopeEqual,validExpenseRows,showOrder,showQuote,pageBase,validReceipt}
