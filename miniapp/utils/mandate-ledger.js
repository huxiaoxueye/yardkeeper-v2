const {chinaText,qualityState,financeState,quoteState,orderState}=require('./v04-workorder')
const amount=n=>Number.isSafeInteger(n)?(n/100).toFixed(2)+' 元':'未记录'
const stamp=v=>v?chinaText(v):'未记录'
const names={
 missing:'尚无委托记录',unknown:'期限待核',unconfirmed:'本版未确认',future:'尚未到起始日',expired:'已届满，待核对',
 inactive:'尚未启用',check:'资格待核',effective:'有效期内','last-day':'今天是最后有效日',
 draft:'草稿',submitted:'待确认',returned:'已退回',confirmed:'已确认',superseded:'已被替代',
 included:'套餐内',quoted:'另行报价',excluded:'不委托',owner:'业主',manager:'管家',
 history:'保留历史',ongoing:'进行中',paused:'已暂停',review:'待处置',linked:'有关联记录',due:'已到时间，待核',
 'before-cutoff':'早于核对日',scheduled:'已安排','in-progress':'进行中','review-pending':'待复核',reviewed:'已复核',
 'not-inspected':'未检查',cancelled:'已取消','awaiting-reply':'待回复','reschedule-proposed':'待确认改期',accepted:'已接受',
 open:'未结',monitoring:'跟进中',triage:'待分派','waiting-authorization':'待授权',ready:'待开工','progress-paused':'进度暂停',
 rework:'返工','completion-pending':'待验收','quality-confirmed':'质量已确认',closed:'已关闭',pending:'待处理',
 'not-required':'无需核账',settled:'已结清',disputed:'有争议',reconciled:'待确认核账',approved:'已批准',rejected:'已拒绝',
 withdrawn:'已撤回',contract:'合同次数',quote:'单独报价',reserve:'预留',consume:'消耗',release:'释放',replace:'变更',
 listed:'已登记',none:'原版明确无对象',unverified:'未核',key:'钥匙','access-card':'门禁卡',remote:'遥控器',
 'water-meter':'水表','electric-meter':'电表','pending-check':'待核验','demo-verified':'演示已核',mismatch:'不匹配',
 disabled:'已停用',reissued:'已补发',labor:'人工',material:'材料',travel:'交通',outsourcing:'外包'
}
const label=x=>Object.prototype.hasOwnProperty.call(names,x)?names[x]:x||'未记录'
function version(v){
 return {id:v.id,title:'第 '+v.revision+' 版 · '+label(v.state),period:v.effectiveFrom+' 至 '+v.effectiveTo+'（含末日）',
  signature:'确认人 '+(v.confirmedBy||'未记录')+' · '+stamp(v.confirmedAt),
  items:v.items.map(i=>i.pointId+' / '+i.serviceCode+' · '+i.scopeDescription+' · '+label(i.pricingKind)+' · '+(i.frequency||'未填频次')+' · 上限 '+amount(i.feeLimitMinor)+' · '+label(i.acceptanceMode)+'验收')}
}
function summary(s){
 const v=s.version?version(s.version):{period:'期限待核',signature:'尚无确认记录',items:[]}
 const days=s.daysToEnd
 const suffix=days===null?'':days<0?' · 已过 '+(-days)+' 天':days===0?' · 今日到期':' · 距到期 '+days+' 天'
 return {...v,yardId:s.yardId,title:(s.version?'第 '+s.version.revision+' 版 · ':'')+label(s.status)+suffix}
}
function money(a){
 return '上限 '+amount(a.limitMinor)+' · 预留 '+amount(a.reservedMinor)+' · 消耗 '+amount(a.consumedMinor)+' · 释放 '+amount(a.releasedMinor)
}
function work(o){
 const a=o.authorization
 const lines=['责任人 '+o.responsibleId+' · 质量 '+qualityState(o.quality)+' · 账务 '+financeState(o.finance),
  a?label(a.sourceType)+' 第 '+a.sourceVersion+' 版 · '+money(a):'暂无原授权记录',
  '实支 '+amount(o.actualMinor)+' · 其中未核准 '+amount(o.unapprovedMinor)]
 for(const x of o.scope)lines.push('工单范围 '+x.code+' · '+x.description)
 for(const u of o.usage)lines.push('合同第 '+u.grantVersion+' 版使用 '+u.usedCount+' 次')
 for(const q of o.quotes)lines.push('报价第 '+q.revision+' 版 · '+amount(q.totalMinor)+' · '+quoteState(q.state)+' · 截止 '+stamp(q.expiresAt)+(q.decidedAt?' · 决定 '+stamp(q.decidedAt):''))
 for(const e of o.expenses)lines.push('实支 '+label(e.category)+' '+amount(e.amountMinor)+(e.authorized?' · 已核准':' · 未核准')+' · 发生 '+stamp(e.incurredAt)+' · 登记 '+stamp(e.recordedAt))
 for(const d of o.disputes)lines.push('争议记录 '+stamp(d.raisedAt))
 for(const r of o.accounts)lines.push('核账 '+amount(r.totalMinor)+' · 提出 '+stamp(r.at)+' · '+(r.confirmedAt?'结清 '+stamp(r.confirmedAt):'本记录无确认时间'))
 for(const e of o.history)lines.push(label(e.kind)+' · '+label(e.sourceType)+' 第 '+e.sourceVersion+' 版 · '+stamp(e.at)+' · '+money(e))
 return {id:o.id,title:label(o.group)+' · '+orderState(o.state)+' · 工单 '+o.id+' / v'+o.version,lines}
}
function view(r){
 const i=r.impact
 const plans=i.occurrences.map(t=>({id:t.id,title:(t.group==='future'?'可评估的未来安排':label(t.group))+' · '+t.slot.replace('T',' '),
  lines:[t.pointId+' · '+t.serviceCode+' · '+label(t.state)+' · v'+t.version+(t.linked?' · 有观察关联':'')+(t.overdue?' · 逾期':''),
   '责任人 '+t.assigneeId+(t.assigneeActive?'':'（资格待核）')+' · 替补 '+(t.backupId?t.backupId+(t.backupActive?'':'（资格待核）'):'待核')]}))
 const open=i.requests.map(x=>x.title+' · '+label(x.status)+' · '+(x.needsAssignment?'责任待核':x.assignedManagerId||'负责人待核')+(x.pendingHandoff?' · 待接收 '+x.pendingHandoff.toManagerName:'')+(x.overdue?' · 已逾期':''))
 for(const x of i.issues)open.push('问题 '+x.id+' · '+label(x.status)+' · '+(x.assignedId||'责任待核'))
 const custody=i.handovers.map(h=>({id:h.id,title:'交接第 '+h.revision+' 版 · '+label(h.state)+' · '+(h.custodyDeclaration?label(h.custodyDeclaration):'旧版未登记')+' · 本版照片 '+h.photos+' 张',
  lines:[...(h.custodyReason?[h.custodyReason]:[]),...h.custody.map(x=>label(x.kind)+' '+x.reference+' · '+x.pointId+' · '+(x.status==='verified'?x.amount+' '+x.unit:'未核 '+x.reason)+' · 原责任人 '+x.custodianName)]}))
 const access=i.members.map(m=>label(m.role)+' '+m.id+' · '+(m.valid?'成员有效':'成员失效')+' · '+(m.expiresAt?'到期 '+stamp(m.expiresAt):'未记录截止时间'))
 if(i.labels)for(const l of i.labels)access.push((l.pointId||'院落总码')+' · '+(l.active?'启用':'停用')+' · '+label(l.state))
 else access.push('标签状态仅指定管家可查')
 return {summary:summary(r),asOf:stamp(r.asOf),cutoff:i.cutoff,versions:r.versions.map(version),plans,open,custody,access,orders:i.orders.map(work),reports:i.reports,
  current:r.authorizationEffective?'当前系统授权有效':'当前系统授权未生效或资格待核，旧单按原权限处理。'}
}
module.exports={summary,view}
