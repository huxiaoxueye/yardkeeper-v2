const api=require('../../utils/api')
const {pageBase,rows,txt,id,actionList}=require('../../utils/v04-workorder')
const initial={allowedActions:[],issues:[],managers:[],issue:null,issueName:'',contractScopes:[],canCreate:false,responsibleId:'',responsibleName:'',scopeCode:'',scopeDescription:'',scopeRows:[],confirmed:false,created:null}
Page({
 ...pageBase({key:'workorder-create',initial,managerOnly:true,async read(s){
  const r=await api.request('/api/work-orders',{snapshot:s})
  if(r.yardId!==s.context.yardId)throw Error('返回院落与当前院落不符。')
  const allowedActions=actionList(r)
  const issues=rows(r.eligibleIssues).filter(x=>x&&id(x.id)&&id(x.pointId)&&id(x.originNumber)&&x.yardId===s.context.yardId).map(x=>({...x,label:x.originNumber+' · '+(x.title||x.summary||'已登记问题')}))
  const issue=this.issueId?issues.find(x=>x.id===this.issueId):null
  const contractScopes=rows(issue?.contractScopes).filter(x=>id(x.code)&&txt(x.description)&&['included','quoted','excluded'].includes(x.pricingKind))
  if(this.issueId&&!issue)throw Error('该问题不是当前院落可建立工单的来源，请返回重新核对。')
  return {allowedActions,canCreate:allowedActions.includes('create'),issues,managers:rows(r.managers).filter(x=>id(x.id)&&typeof x.name==='string'),issue,issueName:issue?.label||'',contractScopes}
 }}),
 chooseIssue(e){if(!this.can('create'))return;const x=this.data.issues[Number(e.detail.value)];if(x)this.setData({issue:x,issueName:x.label,contractScopes:rows(x.contractScopes).filter(v=>id(v.code)&&txt(v.description)&&['included','quoted','excluded'].includes(v.pricingKind)),scopeRows:[],confirmed:false})},
 chooseContract(e){if(!this.can('create'))return;const x=this.data.contractScopes.find(v=>v.code===e.currentTarget.dataset.code&&v.pricingKind!=='excluded');if(!x||this.data.scopeRows.some(v=>v.code===x.code))return;this.setData({scopeRows:[...this.data.scopeRows,{code:x.code,description:x.description}],confirmed:false})},
 chooseManager(e){if(!this.can('create'))return;const m=this.data.managers[Number(e.detail.value)];if(m)this.setData({responsibleId:m.id,responsibleName:m.name,confirmed:false})},
 edit(e){if(this.can('create')&&['scopeCode','scopeDescription'].includes(e.currentTarget.dataset.field))this.setData({[e.currentTarget.dataset.field]:e.detail.value,confirmed:false})},
 addScope(){
  if(!this.can('create'))return
  const description=txt(this.data.scopeDescription);let code=txt(this.data.scopeCode),i=1;if(!code){while(this.data.scopeRows.some(x=>x.code==='work-'+i))i++;code='work-'+i}
  if(this.data.contractScopes.some(x=>x.code===code)){this.fail('请从上方选择实际委托范围，不手工改写相同编码。');return}
  if(!id(code)||!description||this.data.scopeRows.some(x=>x.code===code)||this.data.scopeRows.length>=50){this.fail('请填写不重复的范围编码和明确处理范围。编码使用英数字、点、横线或下划线。');return}
  this.setData({scopeRows:[...this.data.scopeRows,{code,description}],scopeCode:'',scopeDescription:'',confirmed:false})
 },
 remove(e){if(this.can('create'))this.setData({scopeRows:this.data.scopeRows.filter(x=>x.code!==e.currentTarget.dataset.code),confirmed:false})},
 confirm(e){if(this.can('create'))this.setData({confirmed:rows(e.detail.value).includes('yes')})},
 submit(){
  const d=this.data
  if(!this.can('create')||!d.confirmed||!d.issue||!d.scopeRows.length||!d.managers.some(x=>x.id===d.responsibleId)){this.fail('请明确来源、负责人及本次范围，并核对后提交。');return}
  return this.sendCommand('create','/api/issues/'+encodeURIComponent(d.issue.id)+'/to-work-order',{responsibleId:d.responsibleId,scope:d.scopeRows},{issueId:d.issue.id,pointId:d.issue.pointId})
 },
 open(){const o=this.data.created;if(this.ready()&&o)api.relaunch('/pages/workorder-detail/index?yardId='+encodeURIComponent(o.yardId)+'&id='+encodeURIComponent(o.id))}
})
