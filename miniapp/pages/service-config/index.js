const api=require('../../utils/api')
const {rows,text,id,pageBase,requireYard}=require('../../utils/v03-planning-page')
const photoRules=[{id:'none',name:'无固定留图要求'},{id:'required-on-abnormal',name:'异常必须拍照'},{id:'always',name:'每次必须拍照'}]
const initial={eligible:[],configs:[],managers:[],selection:'',selectedService:null,photoRule:'',problemText:'',readLabel:'',readUnit:'',assigneeId:'',assigneeName:'',backupId:'',backupName:'',confirmed:false,photoRules,templates:[],templateId:'',templateName:'',existingConfig:null,disableConfirmed:false}
Page({
 ...pageBase({key:'service-config',initial,async load(s){
  const [c,z,m,t]=await Promise.all(['/api/configs','/api/zones','/api/managers','/api/config-templates'].map(p=>api.request(p,{snapshot:s})))
  requireYard(s,c,['configs','eligibleServices']);requireYard(s,z,['zones','points']);requireYard(s,t)
  if(!Array.isArray(c.configs)||!Array.isArray(c.eligibleServices))throw Error('未能核对当前院落服务范围')
  const pointName=p=>(rows(z.points).find(x=>x.id===p)||{}).name||'点位待核对'
  const managerName=p=>(rows(m.managers).find(x=>x.id===p)||{}).name||'未配置'
  const eligible=c.eligibleServices.map(x=>({...x,key:JSON.stringify([x.pointId,x.serviceCode]),title:pointName(x.pointId)+' · '+x.serviceCode,pointName:pointName(x.pointId)}))
  const configs=c.configs.map(x=>({...x,pointName:pointName(x.pointId),assigneeName:managerName(x.assigneeId),backupName:managerName(x.backupId),photoText:(photoRules.find(r=>r.id===x.photoRule)||{}).name||'规则待核对'}))
  return {eligible,configs,managers:rows(m.managers),templates:rows(t.templates)}
 }}),
 chooseService(e){
  if(!this.editable())return
  const v=this.data.eligible[Number(e.detail.value)]
  if(!v)return
  const existing=this.data.configs.find(c=>c.pointId===v.pointId&&c.serviceCode===v.serviceCode)
  this.setData({selection:v.title,selectedService:v,photoRule:existing?.photoRule||'',problemText:rows(existing?.problemOptions).join('\n'),readLabel:existing?.readingRule?.label||'',readUnit:existing?.readingRule?.unit||'',assigneeId:existing?.assigneeId||'',assigneeName:existing?.assigneeName||'',backupId:existing?.backupId||'',backupName:existing?.backupId?existing.backupName:'',confirmed:false,templateId:'',templateName:'',existingConfig:existing||null,disableConfirmed:false})
 },
 chooseTemplate(e){
  if(!this.editable()||!this.data.selectedService)return
  const t=this.data.templates[Number(e.detail.value)]
  if(!t)return
  this.setData({templateId:t.id,templateName:t.label,photoRule:t.photoRule||'',problemText:rows(t.problemOptions).join('\n'),readLabel:t.readingRule?.label||'',readUnit:t.readingRule?.unit||'',confirmed:false})
 },
 choosePhoto(e){if(!this.editable())return;const x=photoRules.find(v=>v.id===e.currentTarget.dataset.id);if(x)this.setData({photoRule:x.id,confirmed:false})},
 chooseManager(e){if(!this.editable())return;const x=this.data.managers[Number(e.detail.value)];if(x)this.setData({assigneeId:x.id,assigneeName:x.name,confirmed:false})},
 chooseBackup(e){if(!this.editable())return;const x=this.data.managers[Number(e.detail.value)];if(x)this.setData({backupId:x.id,backupName:x.name,confirmed:false})},
 clearBackup(){if(this.editable())this.setData({backupId:'',backupName:'',confirmed:false})},
 confirm(e){if(this.editable())this.setData({confirmed:rows(e.detail.value).includes('yes')})},
 edit(e){
  if(!this.editable())return
  const f=e.currentTarget.dataset.field
  if(['problemText','readLabel','readUnit'].includes(f))this.setData({[f]:e.detail.value,confirmed:false})
 },
 save(){
  if(!this.editable()||!this.data.confirmed)return
  const d=this.data,v=d.selectedService
  if(!v||v.pricingKind!=='included'||v.planningEligible!==true){this.fail('只能为有效委托内的套餐包含项配置执行计划，另报价和不管理项不能自行安排。');return}
  const problemOptions=text(d.problemText).split(/\n+/).map(text).filter(Boolean)
  const readLabel=text(d.readLabel),readUnit=text(d.readUnit)
  if(!photoRules.some(x=>x.id===d.photoRule)||!d.managers.some(x=>x.id===d.assigneeId)||d.backupId===d.assigneeId||d.backupId&&!d.managers.some(x=>x.id===d.backupId)||!!readLabel!==!!readUnit||problemOptions.length>20||problemOptions.some(x=>x.length>80)||new Set(problemOptions).size!==problemOptions.length){this.fail('请选择照片规则、有效负责人和不同替补；读数名称与单位同时填写，问题选项不得重复。');return}
  const payload={pointId:v.pointId,serviceCode:v.serviceCode,frequency:v.frequency,photoRule:d.photoRule,problemOptions,assigneeId:d.assigneeId,enabled:true}
  if(d.templateId)payload.templateId=d.templateId
  if(d.backupId)payload.backupId=d.backupId
  if(readLabel)payload.readingRule={label:readLabel,unit:readUnit}
  return this.mutate('/api/configs',payload,r=>r.config&&id(r.config.id)&&r.config.pointId===v.pointId&&r.config.serviceCode===v.serviceCode&&r.config.enabled===true&&r.config.assigneeId===payload.assigneeId&&r.config.photoRule===payload.photoRule&&r.config.frequency===v.cadence)
 },
 disableConfirm(e){if(this.editable())this.setData({disableConfirmed:rows(e.detail.value).includes('disable')})},
 disable(){
  if(!this.editable()||!this.data.disableConfirmed)return
  const old=this.data.existingConfig;if(!old||old.enabled!==true)return
  const payload={pointId:old.pointId,serviceCode:old.serviceCode,frequency:old.frequency,photoRule:old.photoRule,problemOptions:rows(old.problemOptions),assigneeId:old.assigneeId,enabled:false}
  if(old.backupId)payload.backupId=old.backupId;if(old.readingRule)payload.readingRule=old.readingRule
  return this.mutate('/api/configs',payload,r=>r.config&&id(r.config.id)&&r.config.pointId===old.pointId&&r.config.serviceCode===old.serviceCode&&r.config.enabled===false)
 },
 toPlans(){if(this.current())api.navigate('/pages/plans/index?yardId='+encodeURIComponent(this.s.context.yardId))}
})
