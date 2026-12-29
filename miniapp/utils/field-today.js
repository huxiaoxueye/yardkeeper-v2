const {taskStatus}=require('./v03-planning-page')
const fields=[
 {key:'needs-execution',count:'needsExecution',title:'待现场执行'},
 {key:'needs-review',count:'needsReview',title:'已有记录 · 待复核'},
 {key:'not-inspected',count:'notInspected',title:'无法检查 · 待跟进'},
 {key:'paused',count:'paused',title:'已暂停 · 非完成'},
 {key:'qualification-review',count:'qualificationReview',title:'委托或负责人资格待核对'},
 {key:'backup-support',count:'backupSupport',title:'替补协助 · 不自动接管'}
]
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x)
const slot=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(x)
const states=['scheduled','in-progress','review-pending','not-inspected','paused']
function fieldGroups(payload,yards){
 const rows=payload.fieldTasks,c=payload.fieldTaskCounts
 if(!Array.isArray(rows)||!c||new Set(rows.map(v=>v?.id)).size!==rows.length)throw Error('现场任务范围或数量待核对。')
 for(const row of rows){
  const y=yards.find(x=>x.id===row?.yardId&&x.roles.includes('manager'))
  if(!y||row.yard?.id!==row.yardId||row.yard.name!==y.name||!id(row.id)||!id(row.pointId)||typeof row.pointName!=='string'||!row.pointName||typeof row.serviceCode!=='string'||!row.serviceCode||!slot(row.slot)||!slot(row.originSlot)||!states.includes(row.state)||!Number.isSafeInteger(row.version)||row.version<1||typeof row.overdue!=='boolean'||!['assignee','backup'].includes(row.assignmentRole)||!['effective','needs-review'].includes(row.qualification)||!fields.some(x=>x.key===row.category)||typeof row.nextAction!=='string'||!Array.isArray(row.allowedActions))throw Error('现场任务所属院落或实际状态无法核对。')
  const expected=row.state==='paused'?'paused':row.qualification==='needs-review'?'qualification-review':row.state==='review-pending'?'needs-review':row.state==='not-inspected'?'not-inspected':row.assignmentRole==='backup'?'backup-support':'needs-execution'
  if(row.category!==expected||(['paused','qualification-review','backup-support'].includes(row.category)&&row.allowedActions.length)||row.state==='paused'&&row.overdue)throw Error('任务资格或暂停状态无法核对。')
 }
 const groups=fields.map(f=>({...f,items:rows.filter(r=>r.category===f.key).map(r=>({id:r.id,yardId:r.yardId,yardName:r.yard.name,pointId:r.pointId,pointName:r.pointName,serviceCode:r.serviceCode,slot:r.slot.replace('T',' '),originSlot:r.originSlot.replace('T',' '),statusText:taskStatus(r.state),overdue:r.overdue,nextText:r.nextAction,qualification:r.qualification,assignmentRole:r.assignmentRole,category:r.category,readOnly:r.qualification==='needs-review'||r.assignmentRole==='backup'||r.state==='paused'}))}))
 const overdue=rows.filter(r=>r.overdue).length
 if(groups.some(g=>c[g.count]!==g.items.length)||c.overdue!==overdue)throw Error('现场任务统计与明细不符。')
 return {groups,overdue}
}
module.exports={fieldGroups}
