const api=require('../../utils/api')
const {rows,text,id,dateVal,timeVal,todayChina,chinaMinute,pageBase,taskStatus,requireYard,receiptYard}=require('../../utils/v03-planning-page')
const initial={configs:[],plans:[],occurrences:[],configId:'',configTitle:'',chosenDate:'',dates:[],time:'',preview:null,previewConfirmed:false,editing:null,reason:'',editDate:'',editTime:'',changeConfirmed:false}
const transferLabels={offer:'发起转交',accept:'接收此项',reject:'拒绝接收',cancel:'撤回转交'}
function transferView(row,name){
 const h=row.handoff
 if(!h)return {}
 const status=({none:'尚未转交',pending:'等待接收，原负责人仍负责',stale:'原申请已失效',accept:'已接收，仅此条责任变更',cancel:'已撤回',reject:'已拒绝'})[h.state]||'待核对'
 return {transferText:name(h.from)+' → '+name(h.to)+' · '+status,transferActions:rows(h.actions).map(action=>({action,label:transferLabels[action]}))}
}
function stateOf(o){return o.status||o.state}
function stateText(o){return taskStatus(stateOf(o))}
function displayDate(o){return o.date||o.businessDate||(typeof o.slot==='string'?o.slot.split('T')[0]:'')}
function displayTime(o){return o.time||o.scheduledTime||(typeof o.slot==='string'?o.slot.split('T')[1]:'')}
function showOccurrence(o){const d=displayDate(o),t=displayTime(o),valid=dateVal(d)&&timeVal(t),overdue=valid&&['scheduled','not-inspected'].includes(stateOf(o))&&d+'T'+t<chinaMinute();return {...o,dateText:d,timeText:t,statusText:stateText(o)+(overdue?' · 已逾期':''),overdue,canReschedule:stateOf(o)==='scheduled'&&Number.isSafeInteger(o.version)&&valid&&d+'T'+t>chinaMinute()}}
function previewView(v,configId,dates,time){
 if(!v||!id(v.id)||v.configId!==configId||!Array.isArray(v.occurrences)||!Array.isArray(v.conflicts))return null
 const items=rows(v.occurrences).map(showOccurrence)
 if(items.some(i=>!dateVal(i.dateText)||!timeVal(i.timeText)||!dates.includes(i.dateText)||i.timeText!==time||!['new','existing'].includes(i.status)))return null
 if(items.length+v.conflicts.length!==dates.length||!v.counts||!Number.isSafeInteger(v.counts.new)||!Number.isSafeInteger(v.counts.existing)||!Number.isSafeInteger(v.counts.conflicts)||v.counts.new!==items.filter(x=>x.status==='new').length||v.counts.existing!==items.filter(x=>x.status==='existing').length||v.counts.conflicts!==v.conflicts.length)return null
 const conflicts=v.conflicts.map(c=>typeof c==='string'?c:c&&String([c.slot,c.message||c.reason||c.date||'未明确冲突'].filter(Boolean).join(' · '))||'未明确冲突')
 const counts=v.counts&&typeof v.counts==='object'?Object.keys(v.counts).filter(k=>Number.isSafeInteger(v.counts[k])&&v.counts[k]>=0).map(k=>({key:k,value:v.counts[k]})):[]
 return {id:v.id,configId:v.configId,occurrences:items,conflicts,counts,requestedCount:dates.length,newCount:v.counts.new,existingCount:v.counts.existing}
}
function countOrLabel(k){return ({new:'新增',existing:'已有',conflicts:'冲突',scheduled:'待安排',requested:'预览请求',total:'合计',skipped:'跳过',cancelled:'取消'})[k]||k}
Page({
 ...pageBase({key:'plans',initial,async load(s){
  const [c,p,z,m]=await Promise.all(['/api/configs','/api/plans','/api/zones','/api/managers'].map(path=>api.request(path,{snapshot:s})))
  requireYard(s,c,['configs','eligibleServices']);requireYard(s,p,['plans','occurrences']);requireYard(s,z,['zones','points'])
  if(!Array.isArray(p.plans)||!Array.isArray(p.occurrences)||!Array.isArray(c.configs))throw Error('本院计划回执无法核对')
  const pointName=id=>(rows(z.points).find(x=>x.id===id)||{}).name||'点位待核对'
  const managers=rows(m.managers),managerName=id=>(managers.find(x=>x.id===id)||{}).name||'未明确负责人'
  const cs=c.configs.map(x=>({...x,title:pointName(x.pointId)+' · '+x.serviceCode+' · '+(rows(c.eligibleServices).find(i=>i.pointId===x.pointId&&i.serviceCode===x.serviceCode)?.frequency||x.frequency),assigneeName:managerName(x.assigneeId)})),findConfig=id=>cs.find(x=>x.id===id)||{}
  const plans=p.plans.map(x=>({...x,title:findConfig(x.configId).title||'历史服务配置',stateText:stateText(x)}))
  const occurrences=p.occurrences.map(x=>({...showOccurrence(x),...transferView(x,managerName),title:findConfig(x.configId||plans.find(p=>p.id===x.planId)?.configId).title||pointName(x.pointId),assigneeName:managerName(x.assigneeId)}))
  return {configs:cs.filter(x=>x.enabled===true),plans,occurrences}
 }}),
 openPoint(e){const row=this.data.occurrences.find(o=>o.id===e.currentTarget.dataset.id);if(this.current()&&row&&row.yardId===this.s.context.yardId)api.navigate('/pages/inspection/index?yardId='+encodeURIComponent(row.yardId)+'&pointId='+encodeURIComponent(row.pointId)+'&source=manual')},
 clearPreview(){this.setData({preview:null,previewConfirmed:false})},
 chooseConfig(e){
  if(!this.editable())return
  const x=this.data.configs[Number(e.detail.value)]
  if(x){this.setData({configId:x.id,configTitle:x.title,dates:[],chosenDate:'',time:'',editing:null});this.clearPreview()}
 },
 chooseDate(e){if(this.editable()){this.setData({chosenDate:e.detail.value});this.clearPreview()}},
 chooseTime(e){if(this.editable()){this.setData({time:e.detail.value});this.clearPreview()}},
 addDate(){
  if(!this.editable())return
  const d=this.data.chosenDate
  if(!dateVal(d)||d<todayChina()||this.data.dates.length>=100){this.fail('请选择今天或未来业务日。');return}
  if(this.data.dates.includes(d)){this.fail('该日期已经加入，不能重复排期。');return}
  this.setData({dates:[...this.data.dates,d].sort(),error:''});this.clearPreview()
 },
 removeDate(e){if(this.editable()){this.setData({dates:this.data.dates.filter(d=>d!==e.currentTarget.dataset.date)});this.clearPreview()}},
 previewPlan(){
  if(!this.editable())return
  const d=this.data,c=d.configs.find(x=>x.id===d.configId)
  if(!c||!d.dates.length||!timeVal(d.time)||d.dates.some(date=>date+'T'+d.time<=chinaMinute())){this.fail('请选择有效配置、至少一个业务日期和计划时间。');return}
  const configId=c.id,dates=d.dates.slice(),time=d.time
  const payload={configId,dates,time}
  return this.mutate('/api/plans/preview',payload,r=>!!previewView(r.preview,configId,dates,time)&&r.preview.assigneeId===c.assigneeId&&(r.preview.backupId||'')===(c.backupId||''),async function(r){
   const preview=previewView(r.preview,configId,dates,time)
   preview.counts=preview.counts.map(x=>({...x,label:countOrLabel(x.key)}))
   preview.pointTitle=c.title;preview.assigneeName=c.assigneeName
   // No plan creation or write-completion inference from a preview receipt.
   this.setData({preview,pending:false,busy:false,previewConfirmed:false,receipt:'已收到服务端计划预览；尚未发布。'})
  })
 },
 confirmPreview(e){if(this.editable()&&this.data.preview)this.setData({previewConfirmed:rows(e.detail.value).includes('yes')})},
 publish(){
  const d=this.data,p=d.preview
  if(!this.editable()||!d.previewConfirmed||!p||p.conflicts.length||!p.newCount)return
  return this.mutate('/api/plans/'+encodeURIComponent(p.id)+'/publish',{},r=>r.plan&&r.plan.id===p.id&&r.plan.configId===p.configId&&stateOf(r.plan)==='published'&&Array.isArray(r.occurrences)&&r.counts&&Number.isSafeInteger(r.counts.new)&&r.counts.new===r.occurrences.length&&r.occurrences.every(o=>o.planId===p.id&&o.configId===p.configId&&stateOf(o)==='scheduled'),async function(r){await this.refresh({receipt:r.counts.new?'服务端已发布，新增 '+r.counts.new+' 项未来安排。':'服务端核对无新增，已有安排仍保留。'})})
 },
 async changePlan(e){
  if(!this.editable())return
  const action=e.currentTarget.dataset.action,id=e.currentTarget.dataset.id,p=this.data.plans.find(x=>x.id===id)
  if(!p||!['pause','resume'].includes(action))return
  const s=this.s,seq=this._seq
  this.setData({busy:true,error:'',editing:null});this.clearPreview()
  try{
   const r=await api.request('/api/plans/'+encodeURIComponent(id)+'/'+action+'-preview',{snapshot:s})
   if(this._seq!==seq||!this.session.isCurrent(s))return
   if(!receiptYard(r,s)||!r.plan||r.plan.id!==id||typeof r.previewToken!=='string'||!r.previewToken||!Array.isArray(r.affected)||r.affected.some(x=>x.planId!==id||!dateVal(displayDate(x))||!timeVal(displayTime(x)))||!r.counts||r.counts.affected!==r.affected.length||!Number.isSafeInteger(r.counts.retained))throw Error('无法核对服务器返回的变更范围')
   this.setData({busy:false,editing:{action,id,title:p.title,affected:r.affected.map(showOccurrence),retained:r.counts.retained,previewToken:r.previewToken},changeConfirmed:false,reason:'',editDate:'',editTime:''})
  }catch(err){if(this._seq===seq&&!err.stale)this.setData({busy:false,error:api.issueText(err)})}
 },
 transfer(e){
  if(!this.editable())return
  const {id,action}=e.currentTarget.dataset,p=this.data.occurrences.find(x=>x.id===id)
  if(!p||!rows(p.transferActions).some(a=>a.action===action))return
  this.clearPreview()
  this.setData({editing:{action,id,transferLabel:transferLabels[action],title:p.title+' · '+p.transferText,version:p.version,affected:[p]},reason:'',changeConfirmed:false})
 },
 changeTask(e){
  if(!this.editable())return
  const p=this.data.occurrences.find(x=>x.id===e.currentTarget.dataset.id)
  if(!p||!Number.isSafeInteger(p.version)||p.dateText+'T'+p.timeText<=chinaMinute()||stateOf(p)!=='scheduled')return
  this.setData({editing:{action:'reschedule',id:p.id,title:p.title,version:p.version,affected:[p]},reason:'',editDate:p.dateText,editTime:p.timeText,changeConfirmed:false});this.clearPreview()
 },
 edit(e){if(this.editable()&&e.currentTarget.dataset.field==='reason')this.setData({reason:e.detail.value,changeConfirmed:false})},
 changeDate(e){if(this.editable())this.setData({editDate:e.detail.value,changeConfirmed:false})},
 changeTime(e){if(this.editable())this.setData({editTime:e.detail.value,changeConfirmed:false})},
 confirmChange(e){if(this.editable()&&this.data.editing)this.setData({changeConfirmed:rows(e.detail.value).includes('yes')})},
 cancelChange(){if(this.editable())this.setData({editing:null,changeConfirmed:false,reason:'',editDate:'',editTime:''})},
 submitChange(){
  const d=this.data,e=d.editing,reason=text(d.reason)
  if(!this.editable()||!e||!d.changeConfirmed||!reason)return
  if(e.transferLabel){
   const p=e.affected[0],assignee=e.action==='accept'?p.handoff.to:p.handoff.from
   return this.mutate('/api/tasks/'+encodeURIComponent(e.id)+'/handoff',{action:e.action,expectedVersion:e.version,reason},r=>r.action===e.action&&r.occurrence&&r.occurrence.id===e.id&&r.occurrence.version===e.version+1&&r.occurrence.assigneeId===assignee)
  }
  if(e.action==='reschedule'){
   if(!dateVal(d.editDate)||!timeVal(d.editTime)||d.editDate+'T'+d.editTime<=chinaMinute()){this.fail('请选择今天或未来的业务日和明确时间。');return}
   const payload={date:d.editDate,time:d.editTime,expectedVersion:e.version,reason}
   return this.mutate('/api/tasks/'+encodeURIComponent(e.id)+'/reschedule',payload,r=>{const o=r.occurrence||r.task;return o&&o.id===e.id&&displayDate(o)===payload.date&&displayTime(o)===payload.time&&o.version>e.version})
  }
  // Plan-level operation uses server transaction and audit, never local task completion.
  if(!['pause','resume'].includes(e.action)||!e.previewToken){this.fail('当前未核对到适用的未来安排，请刷新确认。');return}
  return this.mutate('/api/plans/'+encodeURIComponent(e.id)+'/'+e.action,{reason,previewToken:e.previewToken},r=>r.plan&&r.plan.id===e.id&&(e.action==='pause'?stateOf(r.plan)==='paused':stateOf(r.plan)==='published')&&Array.isArray(r.occurrences)&&r.counts&&r.counts.affected===e.affected.length&&r.counts.retained===e.retained&&r.occurrences.every(o=>o.planId===e.id)&&e.affected.every(old=>r.occurrences.some(o=>o.id===old.id&&o.version>old.version&&stateOf(o)===(e.action==='pause'?'paused':'scheduled'))))
 }
})
