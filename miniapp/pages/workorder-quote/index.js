const api=require('../../utils/api')
const E=require('../../utils/v04-workorder-evidence')
const {purge}=require('../../utils/private-original')
const {rows,txt,id,yuanToMinor,money,signed,chinaISO,categories,categoryText,validOrder,validExpenseRows,actionList,quoteCan,validQuote,showOrder,showQuote,pageBase}=require('../../utils/v04-workorder')
const initial={...E.initialEvidence,evidenceOptions:[],order:null,sourceEvidence:[],quotes:[],questions:[],allowedActions:[],canCreate:false,scopeRows:[],newScope:'',lineCategory:'',lineDescription:'',lineYuan:'',lines:[],totalMinor:0,totalText:'0.00',differenceText:'0.00',expiresDate:'',expiresTime:'',reason:'',draftConfirmed:false,categories,selectedQuote:null,decision:'',decisionReason:'',questionId:'',question:'',decisionConfirmed:false}
Page({
 ...pageBase({key:'workorder-quote',initial,detail:true,async read(s){
  await purge(wx)
  const r=await api.request('/api/work-orders/'+encodeURIComponent(this.orderId),{snapshot:s})
  const o=r.order||r
  if(r.yardId!==s.context.yardId||!r.order||!validOrder(o,this.orderId,s.context.yardId))throw Error('无法核对当前工单或院落。')
  if(!validExpenseRows(r.expenses,o))throw Error('实际费用清单与当前工单不一致，停止报价决定。')
  const allowedActions=actionList(r),actor=s.identity.id
  const questions=rows(r.questions).filter(x=>id(x.id)&&id(x.quoteId))
  const quotes=rows(r.quotes).filter(q=>validQuote(q)&&q.yardId===o.yardId&&q.orderId===o.id).map(q=>({...showQuote(q,o),
   canSubmit:quoteCan(q,o,actor,'submit-quote',allowedActions),
   canDecide:quoteCan(q,o,actor,'decide-quote',allowedActions),
   canAsk:quoteCan(q,o,actor,'ask-quote',allowedActions),
   canReply:quoteCan(q,o,actor,'reply-quote',allowedActions),
   canWithdraw:allowedActions.includes('withdraw-quote')&&q.authorId===actor&&['draft','pending'].includes(q.state),
   canExpire:allowedActions.includes('expire-quote')&&q.authorId===actor&&['draft','pending'].includes(q.state)&&Date.parse(q.expiresAt)<=Date.now(),
   questions:questions.filter(x=>x.quoteId===q.id)
  }))
  const sourceEvidence=r.issue&&r.issue.id===o.issueId&&r.issue.yardId===o.yardId&&r.issue.pointId===o.pointId&&r.issue.originNumber===o.originNumber?rows(r.issue.evidenceRefs).filter(id):[]
  const evidenceOptions=rows(r.evidenceOptions).filter(x=>x&&id(x.id)&&['source','before','progress','after','completion'].includes(x.kind)&&x.yardId===o.yardId&&x.pointId===o.pointId&&x.orderId===o.id).map(x=>({...x,kindText:E.labels[x.kind],label:x.title||x.id}))
  return {...E.evidenceData(this,o,s,r),historicalEvidenceIds:r.issue&&r.issue.id===o.issueId&&r.issue.yardId===o.yardId&&r.issue.pointId===o.pointId?rows(r.issue.historicalEvidenceRefs).filter(id):[],evidenceOptions,order:showOrder(o),sourceEvidence,allowedActions,quotes,questions,scopeRows:rows(o.scope).map(x=>({...x,required:true})),canCreate:s.context.role==='manager'&&allowedActions.includes('create-quote')}
 }}),
 ...E.methods({allowUpload:false}),
 change(e){if(!this.editReady())return;const f=e.currentTarget.dataset.field;if(['newScope','lineDescription','lineYuan','reason'].includes(f))this.setData({[f]:e.detail.value,draftConfirmed:false})},
 addScope(){
  if(!this.can('create-quote'))return
  const description=txt(this.data.newScope),arr=this.data.scopeRows
  if(!description||arr.length>=50||arr.some(x=>x.description===description)){this.fail('请填写未重复的新增具体工作范围。原范围不会删除。');return}
  let n=1;while(arr.some(x=>x.code==='extra-'+n))++n
  this.setData({scopeRows:[...arr,{code:'extra-'+n,description,required:false}],newScope:'',draftConfirmed:false})
 },
 removeScope(e){if(this.can('create-quote'))this.setData({scopeRows:this.data.scopeRows.filter(x=>x.required||x.code!==e.currentTarget.dataset.code),draftConfirmed:false})},
 chooseCategory(e){if(this.can('create-quote')){const v=categories.find(x=>x.id===e.currentTarget.dataset.id);if(v)this.setData({lineCategory:v.id,draftConfirmed:false})}},
 recalc(lines){
  const total=lines.reduce((n,x)=>n+x.amountMinor,0)
  if(!Number.isSafeInteger(total)||total>100000000000){this.fail('报价总金额超出允许范围。');return false}
  const old=this.data.order.authorization?.limitMinor||0
  this.setData({lines,totalMinor:total,totalText:money(total),differenceText:signed(total-old),draftConfirmed:false})
  return true
 },
 addLine(){
  if(!this.can('create-quote'))return
  const d=this.data,amountMinor=yuanToMinor(d.lineYuan),description=txt(d.lineDescription)
  if(!categories.some(x=>x.id===d.lineCategory)||!description||amountMinor===null||d.lines.length>=100){this.fail('请选择费用类别、写明内容并输入合法金额（元；最多两位小数）。');return}
  const lines=[...d.lines,{key:api.requestId(),category:d.lineCategory,categoryText:categoryText(d.lineCategory),description,amountMinor,amountText:money(amountMinor)}]
  if(this.recalc(lines))this.setData({lineCategory:'',lineDescription:'',lineYuan:''})
 },
 removeLine(e){if(this.can('create-quote'))this.recalc(this.data.lines.filter(x=>x.key!==e.currentTarget.dataset.key))},
 expDate(e){if(this.can('create-quote'))this.setData({expiresDate:e.detail.value,draftConfirmed:false})},
 expTime(e){if(this.can('create-quote'))this.setData({expiresTime:e.detail.value,draftConfirmed:false})},
 confirmDraft(e){if(this.can('create-quote'))this.setData({draftConfirmed:rows(e.detail.value).includes('yes')})},
 draft(){
  const d=this.data,expiresAt=chinaISO(d.expiresDate,d.expiresTime)
  if(!this.can('create-quote')||!d.draftConfirmed||!d.scopeRows.length||!d.lines.length||!txt(d.reason)||!expiresAt||Date.parse(expiresAt)<=Date.now()){this.fail('须填写完整报价范围、逐项费用、原因和未来有效期，再核对新总上限。');return}
  const scope=d.scopeRows.map(({code,description})=>({code,description})),lines=d.lines.map(({category,description,amountMinor})=>({category,description,amountMinor}))
  return this.sendCommand('create-quote','/api/work-orders/'+encodeURIComponent(this.orderId)+'/quotes',{scope,lines,expiresAt,reason:txt(d.reason)},{oldLimitMinor:d.order.authorization?.limitMinor??0})
 },
 choose(e){
  if(!this.editReady())return
  const q=this.data.quotes.find(v=>v.id===e.currentTarget.dataset.id),action=e.currentTarget.dataset.action
  if(!q)return
  const allowed=(action==='submit'&&q.canSubmit)||(['approved','rejected'].includes(action)&&q.canDecide)||(action==='ask'&&q.canAsk)||(action==='reply'&&q.canReply)||(action==='withdraw'&&q.canWithdraw)||(action==='expire'&&q.canExpire)
  if(!allowed)return
  this.setData({selectedQuote:q,decision:action,decisionReason:'',questionId:'',question:'',decisionConfirmed:false})
 },
 chooseQuestion(e){
  if(!this.editReady()||this.data.decision!=='reply')return
  const q=this.data.selectedQuote?.questions.find(x=>x.id===e.currentTarget.dataset.id&&!x.answer)
  if(q)this.setData({questionId:q.id,decisionConfirmed:false})
 },
 decisionReason(e){if(this.editReady())this.setData({decisionReason:e.detail.value,decisionConfirmed:false})},
 question(e){if(this.editReady())this.setData({question:e.detail.value,decisionConfirmed:false})},
 confirmDecision(e){if(this.editReady()&&this.data.selectedQuote)this.setData({decisionConfirmed:rows(e.detail.value).includes('yes')})},
 cancelDecision(){if(this.editReady())this.setData({selectedQuote:null,decision:'',decisionReason:'',question:'',decisionConfirmed:false})},
 submitDecision(){
  const d=this.data,q=d.selectedQuote,a=d.decision
  if(!this.editReady()||!q||!d.decisionConfirmed)return
  const base='/api/work-orders/'+encodeURIComponent(this.orderId)+'/quotes/'+encodeURIComponent(q.id)+'/',extra={quoteId:q.id,quoteTotalMinor:q.totalMinor,quoteScope:q.scope,actorId:this.s.identity.id,oldAuthorization:d.order.authorization}
  if(a==='submit'&&q.canSubmit)return this.sendCommand('submit-quote',base+'submit',{revision:q.revision},extra)
  if(['approved','rejected'].includes(a)&&q.canDecide){
   if(!quoteCan(q,d.order,this.s.identity.id,'decide-quote',d.allowedActions)){this.fail('报价可能已过期或资格变化，请刷新。');return}
   const payload={revision:q.revision,decision:a}
   if(txt(d.decisionReason))payload.reason=txt(d.decisionReason)
   return this.sendCommand('decide-quote',base+'decide',payload,extra)
  }
  if(a==='ask'&&q.canAsk&&txt(d.question)&&quoteCan(q,d.order,this.s.identity.id,'ask-quote',d.allowedActions))return this.sendCommand('ask-quote',base+'ask',{question:txt(d.question)},extra)
  if(a==='reply'&&q.canReply&&txt(d.question)&&q.questions.some(x=>x.id===d.questionId&&!x.answer))return this.sendCommand('reply-quote',base+'reply',{questionId:d.questionId,answer:txt(d.question)},extra)
  if(a==='expire'&&q.canExpire&&txt(d.decisionReason))return this.sendCommand('expire-quote',base+'expire',{reason:txt(d.decisionReason)},extra)
  if(a==='withdraw'&&q.canWithdraw&&txt(d.decisionReason))return this.sendCommand('withdraw-quote',base+'withdraw',{reason:txt(d.decisionReason)},extra)
  this.fail('请选择具体询问或写明原因，再确认操作。')
 },
 detail(){if(this.ready())api.relaunch('/pages/workorder-detail/index?yardId='+encodeURIComponent(this.s.context.yardId)+'&id='+encodeURIComponent(this.orderId))}
})
