const api=require('../../utils/api')
const E=require('../../utils/v04-workorder-evidence')
const {purge}=require('../../utils/private-original')
const {rows,id,txt,money,yuanToMinor,chinaISO,chinaText,categories,categoryText,validOrder,validExpenseRows,actionList,showOrder,pageBase}=require('../../utils/v04-workorder')
const commandLabels={'dispatch-contract':'核对合同内授权并派工','start':'按已批准范围开始处理','record-expense':'登记实际费用','complete':'提交完工证据','review-quality':'质量验收 / 要求复查','dispute-fee':'对费用提出异议','reconcile':'发起独立费用核账','confirm-settlement':'确认结清记录','close':'核对后关闭工单','cancel':'取消工单'}
const initial={...E.initialEvidence,order:null,issue:null,allowedActions:[],actionItems:[],canQuotes:false,evidenceOptions:[],evidenceList:[],grants:[],expenses:[],completions:[],reconciliations:[],disputes:[],selected:null,scopeOptions:[],categories,scopeCode:'',scopeName:'',outsideCode:'',expenseCategory:'',expenseYuan:'',expenseDate:'',expenseTime:'',expenseTimeMode:'',expenseExactAt:'',expenseExactText:'',expenseKey:'',grantId:'',grantName:'',limitYuan:'',evidenceKind:'',evidenceId:'',evidenceName:'',resolutionId:'',resolutionName:'',completionRefs:[],summary:'',noFeeChoice:'',qualityDecision:'',reason:'',finalConfirmed:false}
function rightEvidence(v,o){return !!(v&&id(v.id)&&['expense','completion','reconciliation','dispute-resolution','source','before','after','progress'].includes(v.kind)&&v.yardId===o.yardId&&v.orderId===o.id&&v.pointId===o.pointId)}
const latest=(items,n='revision')=>rows(items).reduce((a,b)=>!a||Number(b[n])>Number(a[n])?b:a,null)
function availableAction(a,o,d){
 if(a==='dispatch-contract')return d.grants.length>0&&!o.authorization
 if(a==='start')return !!o.authorization
 if(a==='record-expense')return d.evidenceOptions.some(e=>e.kind==='expense')
 if(a==='complete')return d.evidenceOptions.some(e=>e.kind==='completion')&&!!o.authorization
 if(a==='review-quality')return o.state==='completion-pending'&&latest(d.completions)!==null
 if(a==='reconcile')return d.evidenceOptions.some(e=>e.kind==='reconciliation')&&o.unapprovedMinor===0&&!!o.authorization&&o.actualMinor===o.authorization.consumedMinor
 if(a==='confirm-settlement')return o.finance==='reconciled'&&d.reconciliations.some(r=>id(r.id)&&!r.confirmedBy)&&o.unapprovedMinor===0
 if(a==='close')return o.state==='quality-confirmed'&&o.quality==='accepted'&&['not-required','settled'].includes(o.finance)&&o.authorization?.reservedMinor===0
 return true
}
Page({
 ...pageBase({key:'workorder-detail',initial,detail:true,async read(s){
  await purge(wx)
  const r=await api.request('/api/work-orders/'+encodeURIComponent(this.orderId),{snapshot:s}),o=r.order||r
  if(r.yardId!==s.context.yardId||!r.order||!validOrder(o,this.orderId,s.context.yardId))throw Error('工单或当前院落无法核对。')
  const allowedActions=actionList(r),grants=rows(r.grants).filter(g=>id(g.id)&&g.yardId===o.yardId&&g.pointId===o.pointId&&g.pricingKind==='included'&&Array.isArray(g.scope)&&o.scope.every(x=>g.scope.some(y=>x.code===y.code&&x.description===y.description))).map(g=>({...g,label:g.label||g.id,limitText:money(g.feeLimitMinor)}))
  const evidenceOptions=rows(r.evidenceOptions).filter(v=>rightEvidence(v,o)).map(v=>({...v,kindText:E.labels[v.kind]||'证据',label:v.title||v.label||v.id}))
  const issue=r.issue&&r.issue.id===o.issueId&&r.issue.yardId===o.yardId&&r.issue.pointId===o.pointId&&r.issue.originNumber===o.originNumber?{...r.issue,evidenceRefs:rows(r.issue.evidenceRefs).filter(id)}:null
  const completions=rows(r.completions).filter(x=>Number.isSafeInteger(x.revision)).map(x=>({...x,evidenceRefs:rows(x.evidenceRefs).filter(id),reviewLabel:x.review?(x.review.kind==='owner'?'业主验收':x.review.kind==='manager'?'管家复核':'复核身份待核对')+' · '+(x.review.decision==='accepted'?'认可':x.review.decision==='rework'?'要求复查':'结果待核对'):'',reviewAt:x.review?chinaText(x.review.at):''}))
  if(!validExpenseRows(r.expenses,o))throw Error('实际费用清单、授权金额或数量不一致，已停止展示与核账。')
  const expenses=rows(r.expenses).map(x=>({...x,categoryText:categoryText(x.category),amountText:money(x.amountMinor),timeText:chinaText(x.incurredAt)}))
  const reconciliations=rows(r.reconciliations).filter(x=>id(x.id)).map(x=>({...x,amountText:money(x.totalMinor??x.actualTotalMinor)}))
  const disputes=rows(r.disputes)
  const data={hasBefore:evidenceOptions.some(x=>x.kind==='before'),hasAfter:evidenceOptions.some(x=>x.kind==='after'),historicalEvidenceIds:issue?rows(issue.historicalEvidenceRefs).filter(id):[],order:showOrder(o),issue,allowedActions,evidenceOptions,grants,expenses,completions,reconciliations,disputes,
    scopeOptions:rows(o.scope),canQuotes:rows(r.quotes).length>0||allowedActions.some(a=>['create-quote','submit-quote','decide-quote','ask-quote','reply-quote','withdraw-quote'].includes(a))}
  return {...data,...E.evidenceData(this,o,s,r),actionItems:allowedActions.filter(x=>Object.prototype.hasOwnProperty.call(commandLabels,x)&&availableAction(x,o,data)).map(x=>({id:x,label:commandLabels[x]}))}
 }}),
 ...E.methods(),
 quotes(){if(this.editReady()&&this.data.canQuotes)api.navigate('/pages/workorder-quote/index?yardId='+encodeURIComponent(this.s.context.yardId)+'&id='+encodeURIComponent(this.orderId))},
 choose(e){
  if(!this.editReady())return
  const a=this.data.actionItems.find(x=>x.id===e.currentTarget.dataset.id)
  if(!a)return
  const kind={'record-expense':'expense',reconcile:'reconciliation',complete:'completion'}[a.id]||''
  this.setData({selected:a,evidenceKind:kind,evidenceList:this.data.evidenceOptions.filter(x=>x.kind===kind),scopeCode:'',scopeName:'',outsideCode:'',expenseCategory:'',expenseYuan:'',expenseDate:'',expenseTime:'',expenseTimeMode:'',expenseExactAt:'',expenseExactText:'',expenseKey:a.id==='record-expense'?api.requestId():'',grantId:'',grantName:'',limitYuan:'',evidenceId:'',evidenceName:'',resolutionId:'',resolutionName:'',completionRefs:[],summary:'',noFeeChoice:'',qualityDecision:'',reason:'',finalConfirmed:false,error:''})
 },
 edit(e){if(this.editReady()&&['expenseYuan','limitYuan','summary','reason'].includes(e.currentTarget.dataset.field))this.setData({[e.currentTarget.dataset.field]:e.detail.value,finalConfirmed:false})},
 chooseScope(e){if(this.editReady()){const x=this.data.scopeOptions[Number(e.detail.value)];if(x)this.setData({scopeCode:x.code,scopeName:x.description,finalConfirmed:false})}},
 outsideScope(){if(this.editReady()&&this.data.selected?.id==='record-expense'){const code='unclassified-'+api.requestId();if(id(code)&&!rows(this.data.order.authorization?.scope).some(x=>x.code===code)&&!this.data.scopeOptions.some(x=>x.code===code))this.setData({scopeCode:code,outsideCode:code,scopeName:'范围之外或尚待核对（不自动批准）',finalConfirmed:false})}},
 chooseCategory(e){if(this.editReady()){const x=categories.find(x=>x.id===e.currentTarget.dataset.id);if(x)this.setData({expenseCategory:x.id,finalConfirmed:false})}},
 expenseDate(e){if(this.editReady())this.setData({expenseDate:e.detail.value,expenseTimeMode:'history',expenseExactAt:'',expenseExactText:'',finalConfirmed:false})},
 expenseTime(e){if(this.editReady())this.setData({expenseTime:e.detail.value,expenseTimeMode:'history',expenseExactAt:'',expenseExactText:'',finalConfirmed:false})},
 expenseNow(){
  if(!this.editReady()||this.data.selected?.id!=='record-expense')return
  // The user explicitly affirms the expense is occurring now. Preserve this exact
  // chosen timestamp (seconds/milliseconds) instead of rounding it back to the
  // beginning of the minute or advancing a historical expense.
  const t=Date.now(),expenseExactAt=new Date(t).toISOString(),expenseExactText=new Date(t+8*3600000).toISOString().slice(0,23).replace('T',' ')+' 北京时间'
  this.setData({expenseTimeMode:'now',expenseExactAt,expenseExactText,expenseDate:'',expenseTime:'',finalConfirmed:false})
 },
 chooseGrant(e){if(this.editReady()){const x=this.data.grants[Number(e.detail.value)];if(x)this.setData({grantId:x.id,grantName:x.label,limitYuan:'',finalConfirmed:false})}},
 chooseEvidence(e){if(this.editReady()){const x=this.data.evidenceList.find(x=>x.id===e.currentTarget.dataset.id);if(x)this.setData({evidenceId:x.id,evidenceName:x.label,finalConfirmed:false})}},
 chooseResolution(e){if(this.editReady()){const x=this.data.evidenceOptions.find(x=>x.id===e.currentTarget.dataset.id&&x.kind==='dispute-resolution');if(x)this.setData({resolutionId:x.id,resolutionName:x.label,finalConfirmed:false})}},
 completionRefs(e){if(this.editReady()){const refs=rows(e.detail.value).filter(x=>this.data.evidenceList.some(y=>y.id===x&&y.kind==='completion'));this.setData({completionRefs:[...new Set(refs)],finalConfirmed:false})}},
 noFee(e){if(this.editReady()){const v=e.currentTarget.dataset.id;if(v==='yes'||v==='no')this.setData({noFeeChoice:v,finalConfirmed:false})}},
 quality(e){if(this.editReady()){const v=e.currentTarget.dataset.id;if(['accepted','rework'].includes(v))this.setData({qualityDecision:v,finalConfirmed:false})}},
 confirm(e){if(this.editReady()&&this.data.selected)this.setData({finalConfirmed:rows(e.detail.value).includes('yes')})},
 cancelAction(){if(this.editReady())this.setData({selected:null,finalConfirmed:false})},
 submit(){
  const d=this.data,o=d.order,a=d.selected?.id
  if(!a||!this.can(a)||!d.finalConfirmed||!availableAction(a,o,d))return
  const base='/api/work-orders/'+encodeURIComponent(this.orderId)+'/'
  let payload,path
  if(a==='dispatch-contract'){
   const grant=d.grants.find(g=>g.id===d.grantId),limitMinor=yuanToMinor(d.limitYuan)
   if(!grant||limitMinor===null||limitMinor>grant.feeLimitMinor){this.fail('请选择有效合同并核对本次占用额度，不得超过合同上限。');return}
   payload={grantId:grant.id,limitMinor,scope:o.scope};path='dispatch-contract'
  }else if(a==='start'){
   payload={scope:o.scope};path='start'
  }else if(a==='record-expense'){
   const amountMinor=yuanToMinor(d.expenseYuan),incurredAt=d.expenseTimeMode==='now'?d.expenseExactAt:d.expenseTimeMode==='history'?chinaISO(d.expenseDate,d.expenseTime):null
   if(amountMinor===null||amountMinor<=0||!incurredAt||Date.parse(incurredAt)>Date.now()||!id(d.expenseKey)||!categories.some(x=>x.id===d.expenseCategory)||!(d.outsideCode&&d.scopeCode===d.outsideCode||d.scopeOptions.some(x=>x.code===d.scopeCode))||!d.evidenceList.some(x=>x.id===d.evidenceId&&x.kind==='expense')){this.fail('须明确实际费用发生时间（现在或手工历史时间）、归属范围、费用类别并选择真实凭据。');return}
   payload={expenseKey:d.expenseKey,category:d.expenseCategory,scopeCode:d.scopeCode,amountMinor,evidenceRef:d.evidenceId,incurredAt};path='expenses'
  }else if(a==='complete'){
   if(!txt(d.summary)||!d.completionRefs.length||!['yes','no'].includes(d.noFeeChoice)||(d.noFeeChoice==='yes'&&(o.authorization?.limitMinor!==0||o.actualMinor!==0||o.finance==='disputed'))){this.fail('请填写真实完工结果、选择已登记完工证据，并准确声明是否有费用。');return}
   payload={scope:o.scope,summary:txt(d.summary),evidenceRefs:d.completionRefs,noFee:d.noFeeChoice==='yes'};path='complete'
  }else if(a==='review-quality'){
   const last=latest(d.completions)
   if(!last||!['accepted','rework'].includes(d.qualityDecision)||(d.qualityDecision==='rework'&&!txt(d.reason))){this.fail('请选择质量结论；要求复查须说明原因。');return}
   payload={completionRevision:last.revision,decision:d.qualityDecision};if(txt(d.reason))payload.reason=txt(d.reason);path='review'
  }else if(a==='dispute-fee'){
   if(!txt(d.reason)){this.fail('请说明具体费用问题。');return}payload={reason:txt(d.reason)};path='dispute'
  }else if(a==='reconcile'){
   if(!d.evidenceList.some(x=>x.id===d.evidenceId&&x.kind==='reconciliation')||o.unapprovedMinor!==0||o.actualMinor!==o.authorization?.consumedMinor||(o.finance==='disputed'&&!d.evidenceOptions.some(x=>x.id===d.resolutionId&&x.kind==='dispute-resolution'))){this.fail('请核对实际已授权费用、真实核账凭证与异议解决依据；超额或未授权实支须另核对。');return}
   payload={actualTotalMinor:o.actualMinor,evidenceRef:d.evidenceId};if(d.resolutionId)payload.resolutionRef=d.resolutionId;path='reconcile'
  }else if(a==='confirm-settlement'){
   let candidates=d.reconciliations.filter(r=>!r.confirmedBy&&id(r.id)&&(r.totalMinor??r.actualTotalMinor)===o.actualMinor);if(candidates.length>1)candidates=candidates.filter(r=>r.current===true)
   if(candidates.length!==1){this.fail('没有唯一可核对的最新账务记录，请刷新后核对。');return}
   payload={reconciliationId:candidates[0].id};path='settle'
  }else if(a==='close'){payload={};path='close'}
  else if(a==='cancel'){if(!txt(d.reason)){this.fail('请说明取消原因与现有遗留事项。');return}payload={reason:txt(d.reason)};path='cancel'}
  else return
  return this.sendCommand(a,base+path,payload,a==='record-expense'?{priorActualMinor:o.actualMinor,priorUnapprovedMinor:o.unapprovedMinor,priorExpenseCount:o.expenseCount}:a==='confirm-settlement'?{actualTotalMinor:o.actualMinor}:{})
 }
})
