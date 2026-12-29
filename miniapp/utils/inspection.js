const RESULT_OPTIONS=[
 {id:'normal',label:'正常'},
 {id:'attention',label:'需关注'},
 {id:'abnormal',label:'需处理'},
 {id:'urgent',label:'紧急'},
 {id:'site-treated',label:'已现场处理'},
 {id:'not-inspected',label:'无法检查'}
]
const abnormal=new Set(['attention','abnormal','urgent','site-treated'])
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)
const code=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{20}$/.test(v)
const text=v=>typeof v==='string'?v.trim():''
const list=v=>Array.isArray(v)?v:[]
const resultText=value=>(RESULT_OPTIONS.find(x=>x.id===value)||{}).label||({'not-recorded':'未记录',corrected:'已补正'})[value]||'状态待核对'
const issueText=status=>({open:'已上报，待核实',reported:'已上报，待核实',triaged:'已核实',monitoring:'待跟进','linked-work':'已关联工单',resolved:'已解决'})[status]||'状态待核对'
const matchingText=status=>({'auto-linked':'根据唯一候选关联任务','needs-selection':'多个候选，待明确选择','no-match':'未匹配任务，只记录事实','manual-linked':'已明确关联所选任务','manually-linked':'已明确关联所选任务'})[status]||'不推断任务进度'
function expectedFromQuery(query,s){
 const q=query||{},c=s&&s.context
 if(!s||!s.token||!s.identity||!c||!['owner','manager'].includes(c.role)||q.yardId!==c.yardId||!opaque(q.pointId))throw Error('当前院落、点位或身份无法核对，请重新进入。')
 const source=q.source
 if(!['scan','manual'].includes(source)||(source==='scan'&&!code(q.scanCode))||(source==='manual'&&Object.prototype.hasOwnProperty.call(q,'scanCode')))throw Error('点位来源无法核对，不会将失效扫码降级为手工登记。')
 return {identityId:s.identity.id,role:c.role,yardId:c.yardId,pointId:q.pointId,source,scanCode:source==='scan'?q.scanCode:''}
}
function actualContext(s,e){return !!(s&&s.token&&s.identity&&s.context&&e&&s.identity.id===e.identityId&&s.context.yardId===e.yardId&&s.context.role===e.role)}
function objectInPoint(v,e){return !!(v&&typeof v==='object'&&v.yardId===e.yardId&&v.pointId===e.pointId)}
function pointReply(r,e){
 if(!r||r.yardId!==e.yardId||!r.point||r.point.id!==e.pointId||r.point.yardId!==e.yardId||typeof r.canObserve!=='boolean')throw Error('点位回执与当前院落不符。')
 for(const k of ['configs','candidates','issues','tasks'])if(!Array.isArray(r[k])||r[k].some(x=>!objectInPoint(x,e)))throw Error('点位业务对象归属不符，停止展示。')
 if(r.latestObservation&&!objectInPoint(r.latestObservation,e))throw Error('历史记录归属不符。')
 const configs=r.configs.filter(v=>v.enabled===true), candidates=r.candidates
 const config=candidates.length===1?configs.find(v=>v.id===candidates[0].configId&&v.serviceCode===candidates[0].serviceCode):null
 return {point:r.point,configs,candidates,latest:r.latestObservation,issues:r.issues,tasks:r.tasks,canObserve:r.canObserve,automaticService:config?config.serviceCode:''}
}
function defaultForm(serviceCode=''){
 return {result:'',serviceCode,problemOption:'',note:'',reading:'',safeReason:'',recheckDate:'',newProblemConfirmed:false,backfill:false,observedAt:'',unknownTime:false,observedDate:'',observedTime:'',backfillReason:'',progressText:''}
}
function currentConfig(configs,serviceCode){return list(configs).find(c=>c.serviceCode===serviceCode)||null}
function realDate(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v}
function backfillFields(f){
 if(!f.backfill)return f.unknownTime?{observedAt:null}:f.observedAt?{observedAt:f.observedAt}:{}
 if(!realDate(f.observedDate)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(f.observedTime)||!text(f.backfillReason))throw Error('补录须明确实际观察日期、时间和补录原因（中国业务时间）。')
 const at=new Date(f.observedDate+'T'+f.observedTime+':00+08:00')
 if(!Number.isFinite(+at)||+at>Date.now())throw Error('补录时间不能在未来。')
 return {observedAt:at.toISOString(),backfillReason:text(f.backfillReason)}
}
function photoIds(photos){
 const items=list(photos)
 if(items.some(p=>p.status!=='uploaded'||!opaque(p.attachmentId)))throw Error('存在未确认照片，请逐张重试或明确移出本次引用。')
 const ids=items.map(p=>p.attachmentId)
 if(new Set(ids).size!==ids.length)throw Error('照片编号重复，请核对。')
 return ids
}
function observationBody(form,details,photos){
 if(!RESULT_OPTIONS.some(r=>r.id===form.result))throw Error('请主动选择实际状态，不会默认正常。')
 const config=currentConfig(details.configs,form.serviceCode)
 if(form.serviceCode&&!config)throw Error('所选服务规则已变化，请重新核对。')
 const attachments=photoIds(photos),problem=text(form.problemOption),note=text(form.note),safeReason=text(form.safeReason)
 const result=form.result,recheckDate=form.recheckDate,safety=result==='urgent'&&!!safeReason
 const body={result,attachmentIds:attachments,...backfillFields(form)}
 if(config)body.serviceCode=config.serviceCode
 if(problem){
   if(!config||!list(config.problemOptions).includes(problem))throw Error('当前问题选项不属于所选点位服务。')
   body.problemOption=problem
 }
 if(note)body.note=note
 if(result==='not-inspected'){
   if(!note||!realDate(recheckDate))throw Error('无法检查须填写具体原因和复查日期。')
   body.recheckDate=recheckDate
 }else{
   if(config&&config.readingRule&&!safety){
     if(!text(form.reading)||!/^[-+]?\d+(?:\.\d+)?$/.test(text(form.reading))||!Number.isFinite(Number(form.reading)))throw Error('请填写实际读数；零是有效读数，不自动默认。')
     body.reading=Number(form.reading);body.readingUnit=config.readingRule.unit
   }
   if(abnormal.has(result)){
     if(list(details.issues).some(x=>x.status!=='resolved')&&!form.newProblemConfirmed)throw Error('本点位有未结问题。请明确选择补进展，或确认这是另一个问题。')
     if(!problem&&!note&&!safety)throw Error('请点选现场问题或简短说明实际情况。')
     if(config&&list(config.problemOptions).length&&!problem)throw Error('请明确选择当前服务的真实问题。')
     if((problem==='其他'||result==='site-treated')&&!note&&!safety)throw Error('请说明其他问题或实际现场处理措施。')
     if(safety){if(!realDate(recheckDate))throw Error('危险时先避险须安排复查日期。');body.safeReason=safeReason;body.recheckDate=recheckDate}
     else if(!attachments.length)throw Error('关注、异常、紧急或现场处理须附真实照片；仅真正紧急的先避险例外允许无图。')
   }else if(config&&config.photoRule==='always'&&!attachments.length)throw Error('本次规则要求照片；请先拍照上传确认。')
 }
 return body
}
function canOneTapNormal(form,details,photos){
 if(form.result!=='normal'||form.backfill||form.unknownTime||list(photos).some(x=>x.status!=='uploaded'))return false
 const conf=currentConfig(details.configs,form.serviceCode)
 return !((conf&&conf.readingRule)||(conf&&conf.photoRule==='always'&&!photos.length))
}
function checkAttachment(r,e,draft,photo,actor){
 const a=r&&r.receipt
 return !!(objectInPoint(a,e)&&opaque(a.id)&&a.draftId===draft.id&&a.uploadedBy===actor&&a.uploaderRole===e.role&&a.sha256===photo.sha256&&a.bytes===photo.bytes&&a.mimeType===photo.mimeType&&a.captureSource==='camera'&&a.previewStatus==='not-generated')
}
function checkDraft(r,e){
 const d=r&&r.draft
 return !!(r&&r.yardId===e.yardId&&objectInPoint(d,e)&&opaque(d.id)&&d.state==='open'&&d.source===e.source&&((d.scanCode||'')===e.scanCode))
}
function sameIds(a,b){return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&[...a].sort().join('|')===[...b].sort().join('|')}
function checkObservation(r,e,body){
 const o=r&&r.observation,issue=r&&r.issue
 if(!r||r.yardId!==e.yardId||!objectInPoint(o,e)||!opaque(o.id)||!Number.isSafeInteger(o.version)||o.version<1||o.result!==body.result||o.source!==e.source||!sameIds(o.attachmentIds,body.attachmentIds)||!Array.isArray(o.candidates)||(issue!==null&&issue!==undefined&&!objectInPoint(issue,e)))return false
 if(o.matching==='auto-linked')return o.candidates.length===1&&o.taskId===o.candidates[0]
 if(o.matching==='needs-selection')return o.candidates.length>=1&&!o.taskId
 return o.matching==='no-match'&&o.candidates.length===0&&!o.taskId
}
module.exports={RESULT_OPTIONS,abnormal,opaque,code,text,list,resultText,issueText,matchingText,expectedFromQuery,actualContext,objectInPoint,pointReply,defaultForm,currentConfig,realDate,backfillFields,photoIds,observationBody,canOneTapNormal,checkAttachment,checkDraft,sameIds,checkObservation}
