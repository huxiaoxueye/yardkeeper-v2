const api=require('./api')
const monthNow=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,7)
const validMonth=x=>typeof x==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(x)&&x<=monthNow()
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x)
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const natural=x=>Number.isSafeInteger(x)&&x>=0
const timestamp=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))
const stateText=s=>({draft:'待发布预览',superseded:'已被新预览替代',published:'已发布',normal:'正常（本次观察）',attention:'需关注',abnormal:'异常',urgent:'紧急','site-treated':'现场处理自报（非结案）','not-inspected':'未能检查',reviewed:'已复核','review-pending':'待复核','in-progress':'进行中',scheduled:'待执行',paused:'已暂停',cancelled:'已取消',open:'未结',monitoring:'持续关注',closed:'已关闭',resolved:'已解决',corrected:'历史补正前记录',settled:'已核账结清',disputed:'费用异议',reconciled:'待确认核账',pending:'待处理','not-required':'无费用','quality-confirmed':'质量已确认',rework:'待复查','confirmed-not-online-payment':'已确认结清（非线上付款）',active:'当前有效记录'})[s]||'状态待核对'
const typeText=s=>({observation:'现场观察',task:'计划发生项',issue:'问题记录','work-order':'工单',expense:'实际支出',settlement:'确认结清（独立统计）'})[s]||'来源待核对'
function money(n){if(!natural(n))return '待核对';return (Math.trunc(n/100))+'.'+String(n%100).padStart(2,'0')+' 元'}
function displayTime(x){if(!timestamp(x))return '时间未知';return new Date(Date.parse(x)+8*3600000).toISOString().slice(0,16).replace('T',' ')+'（北京时间）'}
function currentContext(s,e){return !!(s&&s.token&&s.identity&&s.context&&e&&s.identity.id===e.identity&&s.context.yardId===e.yard&&s.context.role===e.role&&['owner','manager'].includes(e.role))}
function header(r,s){return !!(r&&r.yardId===s.context.yardId&&id(r.id)&&validMonth(r.month)&&Number.isSafeInteger(r.revision)&&r.revision>0&&['draft','superseded','published'].includes(r.state)&&digest(r.contentDigest)&&timestamp(r.asOf)&&(r.state!=='published'||timestamp(r.publishedAt))&&(s.context.role!=='owner'||r.state==='published'))}
const countKeys=['observations','actuallyInspected','normal','notInspected','otherRecorded','unknownOutcome','unknownTime','backfilled','correctedHistorical','plannedCurrentMonth','reviewedTasks','notInspectedTasks','unrecordedTasks','inconsistentTaskStates','unreviewedWithObservation','pausedTasks','cancelledTasks','overdueCarryoverTasks','newIssues','openIssuesSnapshot','openIssuesFromEarlierMonths','newIssuesResolvedBySnapshot','openWorkOrdersSnapshot']
const moneyKeys=['actualMinor','includedActualMinor','extraActualMinor','unknownScopeActualMinor','unapprovedActualMinor','authorizedActualMinor','expenseCount','settlementCount','settlementConfirmedMinor','priorMonthExpenseSettlementMinor','expenseWithPendingFinanceMinor']
const labels={observations:'登记观察',actuallyInspected:'实际已检查观察',normal:'本次正常',notInspected:'未能检查',otherRecorded:'关注／异常／现场处理自报',unknownOutcome:'结果待核对',unknownTime:'实际时间未知',backfilled:'补录记录',correctedHistorical:'历史补正前记录（不计本次）',plannedCurrentMonth:'本月已安排发生项',reviewedTasks:'有实际记录并已复核',notInspectedTasks:'标明无法检查的发生项',unrecordedTasks:'无有效观察关联',inconsistentTaskStates:'状态与实际记录待核对',unreviewedWithObservation:'有观察但尚未复核',pausedTasks:'已暂停',cancelledTasks:'已取消',overdueCarryoverTasks:'较早月份逾期未结',newIssues:'本月新登记问题',openIssuesSnapshot:'截至预览仍未结问题',openIssuesFromEarlierMonths:'其中前月未结问题',newIssuesResolvedBySnapshot:'本月登记且截至预览已解决',openWorkOrdersSnapshot:'截至预览未结工单'}
const moneyLabels={actualMinor:'本月实际支出（只计一次）',includedActualMinor:'合同内实际支出',extraActualMinor:'另报实际支出',unknownScopeActualMinor:'收费范围待核对',unapprovedActualMinor:'其中尚未获批实支',authorizedActualMinor:'其中已批实际支出',expenseCount:'实际费用笔数',settlementCount:'本月确认结清笔数',settlementConfirmedMinor:'本月确认结清金额（不叠加实支）',priorMonthExpenseSettlementMinor:'其中较早月份已发生支出',expenseWithPendingFinanceMinor:'本月实支中仍待核账金额'}
const sourceTypes=['observation','task','issue','work-order','expense','settlement']
function sourceValid(v){
 if(!v||!digest(v.ref)||!sourceTypes.includes(v.type)||!id(v.entityId)||typeof v.entryId!=='string')return false
 if(v.photos&&(!Array.isArray(v.photos.available)||v.photos.available.some(x=>!id(x))||!natural(v.photos.rejected)))return false
 if(['expense','settlement'].includes(v.type)&&!natural(v.amountMinor))return false
 return true
}
function contentValid(r,s){
 if(!header(r,s)||!r.content||r.content.month!==r.month)return false
 const c=r.content,m=c.money,n=c.counts
 if(!m||!n||!moneyKeys.every(k=>natural(m[k]))||!countKeys.every(k=>natural(n[k]))||!Array.isArray(c.sources)||!c.sources.every(sourceValid)||new Set(c.sources.map(x=>x.ref)).size!==c.sources.length||new Set(c.sources.map(x=>JSON.stringify([x.type,x.entityId,x.entryId]))).size!==c.sources.length)return false
 if(m.actualMinor!==m.includedActualMinor+m.extraActualMinor+m.unknownScopeActualMinor||m.actualMinor!==m.authorizedActualMinor+m.unapprovedActualMinor||m.actualMinor!==c.sources.filter(x=>x.type==='expense').reduce((a,b)=>a+b.amountMinor,0)||m.settlementConfirmedMinor!==c.sources.filter(x=>x.type==='settlement').reduce((a,b)=>a+b.amountMinor,0)||n.actuallyInspected>n.observations||n.normal>n.actuallyInspected)return false
 const expenses=c.sources.filter(x=>x.type==='expense'),settlements=c.sources.filter(x=>x.type==='settlement'),sum=rows=>rows.reduce((a,b)=>a+b.amountMinor,0)
 if(m.expenseCount!==expenses.length||m.settlementCount!==settlements.length||expenses.some(x=>!['included','extra','unknown'].includes(x.billingKind)||!['authorized','unapproved'].includes(x.authorization)))return false
 for(const [field,kind] of [['includedActualMinor','included'],['extraActualMinor','extra'],['unknownScopeActualMinor','unknown']])if(m[field]!==sum(expenses.filter(x=>x.billingKind===kind)))return false
 if(m.authorizedActualMinor!==sum(expenses.filter(x=>x.authorization==='authorized'))||m.unapprovedActualMinor!==sum(expenses.filter(x=>x.authorization==='unapproved'))||m.expenseWithPendingFinanceMinor!==sum(expenses.filter(x=>!['settled','not-required'].includes(x.financeState))))return false
 if(settlements.some(x=>!natural(x.priorMonthExpenseMinor)||x.priorMonthExpenseMinor>x.amountMinor)||m.priorMonthExpenseSettlementMinor!==settlements.reduce((a,x)=>a+x.priorMonthExpenseMinor,0))return false
 return true
}
function sourceView(s){return {...s,typeLabel:typeText(s.type),dateText:s.businessDate||s.createdBusinessDate||(s.currentSlot||'').replace('T',' ')||'业务时间待核对',
 statusText:stateText(s.outcome||s.state||s.financeState),amountText:natural(s.amountMinor)?money(s.amountMinor):'',photoCount:s.photos?.available?.length||0,photoIds:s.photos?.available||[],rejectedPhotoCount:s.photos?.rejected||0,
 timeUnknown:s.timeKnown===false,flags:[s.carryover?'以前月份未结／来源移入':null,s.backfilled?'补录':null,s.noObservation?'暂无有效观察关联':null,s.authorization==='unapproved'?'尚未获批的实际支出':null,s.billingKind==='unknown'?'收费范围待核对':null].filter(Boolean)}}
function reportView(r){
 const c=r.content,n=c.counts,m=c.money
 return {...r,stateText:stateText(r.state),asOfText:displayTime(r.asOf),publishedText:displayTime(r.publishedAt),notice:c.observationNotice||'暂无可证明的检查结果，不代表正常。',stateBasis:c.stateBasis||'按预览时记录快照',
 countGroups:[
  {title:'实际巡查与记录',rows:['observations','actuallyInspected','normal','notInspected','otherRecorded','unknownTime','backfilled','correctedHistorical','unknownOutcome'].map(key=>({key,label:labels[key],value:n[key]}))},
  {title:'计划与待跟进',rows:['plannedCurrentMonth','reviewedTasks','notInspectedTasks','unrecordedTasks','inconsistentTaskStates','unreviewedWithObservation','pausedTasks','cancelledTasks','overdueCarryoverTasks'].map(key=>({key,label:labels[key],value:n[key]}))},
  {title:'问题与工单（当前快照）',rows:['newIssues','openIssuesSnapshot','openIssuesFromEarlierMonths','newIssuesResolvedBySnapshot','openWorkOrdersSnapshot'].map(key=>({key,label:labels[key],value:n[key]}))}
 ],
 moneyRows:moneyKeys.map(key=>({key,label:moneyLabels[key],value:key.endsWith('Count')?String(m[key]):money(m[key])})),actualText:money(m.actualMinor),settlementText:money(m.settlementConfirmedMinor),sourceRows:c.sources.map(sourceView)}
}
function projection(r){
 const c=r.content
 return {report:{month:r.month,revision:r.revision,publishedAt:r.publishedAt,asOf:r.asOf,contentDigest:r.contentDigest},periodStart:c.periodStart,periodEndExclusive:c.periodEndExclusive,timezone:c.timezone,stateBasis:c.stateBasis,counts:c.counts,money:c.money,notice:c.observationNotice,
 sources:c.sources.map(s=>({ref:s.ref,type:s.type,businessDate:s.businessDate??s.createdBusinessDate??s.currentSlot?.slice(0,10)??null,state:s.state??s.financeState??null,amountMinor:s.amountMinor??null,billingKind:s.billingKind??null,authorization:s.authorization??null,carryover:s.carryover??false,timeKnown:s.timeKnown??null}))}
}
function equal(a,b){
 if(a===b)return true
 if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
 const keys=Object.keys(a)
 return keys.length===Object.keys(b).length&&keys.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&equal(a[k],b[k]))
}
function exportJsonValid(x,r){
 return equal(x,projection(r))
}
function exportCsv(r){
 const x=projection(r),cols=['section','metric','value','ref','type','businessDate','state','amountMinor','billingKind','authorization','carryover','timeKnown']
 const cell=v=>{let s=v==null?'':String(v);if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
 const rows=['month','revision','asOf','contentDigest'].map(metric=>({section:'report',metric,value:x.report[metric]}))
 for(const section of ['counts','money'])for(const [metric,value] of Object.entries(x[section]))rows.push({section,metric,value})
 for(const v of x.sources)rows.push({section:'source',...v})
 return [cols.map(cell).join(','),...rows.map(v=>cols.map(k=>cell(v[k])).join(','))].join('\r\n')+'\r\n'
}
function csvRead(snapshot,report,session,wxObject){
 return new Promise((resolve,reject)=>{
  const base=api.baseUrl(wxObject);if(!base){reject(Error('当前环境尚未配置后端地址。'));return}
  let header;try{header=api.buildHeaders(snapshot)}catch(e){reject(e);return}
  wxObject.request({url:base+'/api/reports/'+encodeURIComponent(report.id)+'/export?format=csv',method:'GET',header,dataType:'text',responseType:'text',timeout:15000,success(r){
   if(!session.isCurrent(snapshot)){const e=Error('院落或身份已改变。');e.stale=true;reject(e);return}
   const mime=Object.entries(r.header||{}).find(([k])=>k.toLowerCase()==='content-type')?.[1]||''
   if(r.statusCode!==200||typeof r.data!=='string'||!/^text\/csv(?:;|$)/i.test(mime)||!r.data.startsWith('"section","metric","value","ref","type","businessDate","state","amountMinor"')){const e=Error('未得到有效的脱敏 CSV 回执。');e.status=r.statusCode;reject(e);return}
   if(r.data!==exportCsv(report)){reject(Error('脱敏 CSV 与当前报告版本、统计或来源不符。'));return}
   resolve(r.data)
  },fail(){const e=Error('尚未收到导出回执，请重试。');if(!session.isCurrent(snapshot))e.stale=true;reject(e)}})
 })
}
module.exports={monthNow,validMonth,id,digest,stateText,typeText,money,displayTime,currentContext,header,contentValid,sourceValid,sourceView,reportView,exportJsonValid,projection,exportCsv,equal,csvRead}
