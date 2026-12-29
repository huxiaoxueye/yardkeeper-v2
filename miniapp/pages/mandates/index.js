const api=require('../../utils/api')
const {pageBase,viewRows,txt,presentVersion,validId,requireYard,sameItems}=require('../../utils/v02-page')
const pricingChoices=[{id:'included',label:'套餐包含'},{id:'quoted',label:'另行报价'},{id:'excluded',label:'不委托'}]
const acceptChoices=[{id:'owner',label:'业主验收'},{id:'manager',label:'管家复核'}]
const initial={versions:[],points:[],pointId:'',pointName:'',effectiveFrom:'',effectiveTo:'',serviceCode:'',scopeDescription:'',pricingKind:'',frequency:'',feeYuan:'',acceptanceMode:'',rows:[],canEdit:false,canConfirm:false,returnReasons:{},pricingChoices,acceptChoices}
function label(list,id){return (list.find(x=>x.id===id)||{}).label||'待核对'}
function feeMinor(value){
  const s=txt(value)
  if(!/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(s))return null
  const a=s.split('.'),n=Number(a[0])*100+Number((a[1]||'').padEnd(2,'0'))
  return Number.isSafeInteger(n)&&n<=1000000000?n:null
}
Page({
  ...pageBase({key:'mandates',initial,async load(s){
    const [a,m,p]=await Promise.all(['/api/onboarding','/api/mandates','/api/zones'].map(path=>api.request(path,{snapshot:s})))
    requireYard(s,a);requireYard(s,m,['versions']);requireYard(s,p,['zones','points'])
    if(!a.onboarding||a.onboarding.yardId!==s.context.yardId)throw Error('无法核对当前院落')
    const points=viewRows(p.points),name=id=>(points.find(x=>x.id===id)||{}).name||'历史点位'
    const canEdit=s.context.role==='manager'&&a.onboarding.managerId===s.identity.id&&!a.onboarding.activatedAt
    const canConfirm=s.context.role==='owner'&&a.onboarding.ownerId===s.identity.id
    const reviews=viewRows(m.frequencyReviews)
    const versions=viewRows(m.versions).map(v=>{
      const review=reviews.find(r=>r.yardId===m.yardId&&r.versionId===v.id)
      const items=viewRows(v.items).map((x,index)=>{
        const r=review?.items?.[index]
        const matched=r&&['pointId','serviceCode','pricingKind','frequency'].every(k=>x[k]===r[k])&&
          typeof r.archiveOnly==='boolean'&&typeof r.planningEligible==='boolean'&&txt(r.reason)&&
          (r.countLimit===null||Number.isSafeInteger(r.countLimit)&&r.countLimit>0)
        const schedule=matched&&r.planningEligible?({daily:'每日',weekly:r.weekday?x.frequency:'每周',monthly:'每月',once:'仅一次，非周期'})[r.cadence]:'不可排期'
        return {...x,key:JSON.stringify([x.pointId,x.serviceCode]),pointName:name(x.pointId),
          pricingLabel:label(pricingChoices,x.pricingKind),acceptanceLabel:label(acceptChoices,x.acceptanceMode),
          feeText:Number.isSafeInteger(x.feeLimitMinor)?(x.feeLimitMinor/100).toFixed(2):'待核对',
          reviewReady:!!(matched&&schedule),archiveOnly:!!(matched&&r.archiveOnly),
          reviewText:matched&&schedule?'排期：'+schedule+' · 合同次数：'+(r.countLimit?'共'+r.countLimit+'次':'无')+'。'+r.reason:'资格未核实，暂停提交和确认。'}
      })
      const reviewed=items.length>0&&items.every(x=>x.reviewReady)&&review.items.length===items.length
      const needsArchive=items.some(x=>x.archiveOnly)
      const legacyArchiveBlocked=needsArchive&&v.state==='submitted'&&review?.managerArchiveAcknowledged!==true
      return {...presentVersion(v),weekdayDigest:review?.weekdayDigest||null,weekdayAck:false,items,reviewed,needsArchive,legacyArchiveBlocked,acknowledged:false,
        canSubmit:reviewed&&canEdit&&v.authorId===s.identity.id&&v.state==='draft'&&points.length>0&&points.every(p=>items.some(i=>i.pointId===p.id)),
        canDecide:canConfirm&&v.authorId!==s.identity.id&&v.state==='submitted'}
    })
    return {points,canEdit,canConfirm,versions}
  }}),
  choosePoint(e){if(!this.editable()||!this.data.canEdit)return;const p=this.data.points[Number(e.detail.value)];if(p)this.setData({pointId:p.id,pointName:p.name})},
  chooseDate(e){if(!this.editable()||!this.data.canEdit)return;const field=e.currentTarget.dataset.field;if(['effectiveFrom','effectiveTo'].includes(field))this.setData({[field]:e.detail.value})},
  choosePrice(e){if(!this.editable()||!this.data.canEdit)return;const v=pricingChoices.find(x=>x.id===e.currentTarget.dataset.id);if(v)this.setData({pricingKind:v.id,feeYuan:v.id==='excluded'?'0':''})},
  chooseAccept(e){if(!this.editable()||!this.data.canEdit)return;const v=acceptChoices.find(x=>x.id===e.currentTarget.dataset.id);if(v)this.setData({acceptanceMode:v.id})},
  add(){
    if(!this.editable()||!this.data.canEdit)return
    const d=this.data,feeLimitMinor=feeMinor(d.feeYuan)
    const item={pointId:d.pointId,serviceCode:txt(d.serviceCode),scopeDescription:txt(d.scopeDescription),pricingKind:d.pricingKind,frequency:txt(d.frequency),feeLimitMinor,acceptanceMode:d.acceptanceMode}
    if(!d.points.some(x=>x.id===item.pointId)||!item.serviceCode||!item.scopeDescription||(item.pricingKind!=='excluded'&&!item.frequency)||!pricingChoices.some(x=>x.id===item.pricingKind)||!acceptChoices.some(x=>x.id===item.acceptanceMode)||feeLimitMinor===null||(item.pricingKind==='excluded'&&feeLimitMinor!==0)){
      this.fail('请逐项填写点位、服务、范围、频次、费用类型与上限、验收方式。不委托上限必须为零。');return
    }
    if(d.rows.some(x=>x.pointId===item.pointId&&x.serviceCode===item.serviceCode)){this.fail('该点位已登记相同服务，请核对清单。');return}
    this.setData({rows:[...d.rows,{...item,key:JSON.stringify([item.pointId,item.serviceCode]),pointName:d.pointName,pricingLabel:label(pricingChoices,item.pricingKind),acceptanceLabel:label(acceptChoices,item.acceptanceMode),feeText:(item.feeLimitMinor/100).toFixed(2)}],serviceCode:'',scopeDescription:'',frequency:'',pricingKind:'',feeYuan:'',acceptanceMode:'',error:''})
  },
  remove(e){if(!this.editable()||!this.data.canEdit)return;const key=e.currentTarget.dataset.key;this.setData({rows:this.data.rows.filter(x=>x.key!==key)})},
  reason(e){if(!this.editable()||!this.data.canConfirm)return;const id=e.currentTarget.dataset.id;if(this.data.versions.some(x=>x.id===id&&x.canDecide))this.setData({returnReasons:{...this.data.returnReasons,[id]:e.detail.value}})},
  createWeekday(){return this.create(true)},
  weekdayChange(e){
    if(!this.editable())return
    const id=e.currentTarget.dataset.id,weekdayAck=e.detail.value.includes('weekday')
    this.setData({versions:this.data.versions.map(v=>v.id===id&&v.weekdayDigest&&(v.canDecide||v.canSubmit)?{...v,weekdayAck}:v)})
  },
  create(optIn){
    if(!this.editable()||!this.data.canEdit)return
    const d=this.data,date=/^\d{4}-\d{2}-\d{2}$/
    if(!d.rows.length||!date.test(d.effectiveFrom)||!date.test(d.effectiveTo)||d.effectiveTo<d.effectiveFrom){this.fail('请登记至少一项服务和有效起止日期。');return}
    const items=d.rows.map(({pointId,serviceCode,scopeDescription,pricingKind,frequency,feeLimitMinor,acceptanceMode})=>({pointId,serviceCode,scopeDescription,pricingKind,frequency,feeLimitMinor,acceptanceMode}))
    const effectiveFrom=d.effectiveFrom,effectiveTo=d.effectiveTo
    return this.mutate('/api/mandates',{items,effectiveFrom,effectiveTo,...(optIn===true?{weekdayPolicy:'shanghai-weekday-v1'}:{})},'version',o=>validId(o.id)&&o.state==='draft'&&o.effectiveFrom===effectiveFrom&&o.effectiveTo===effectiveTo&&sameItems(o.items,items,['pointId','serviceCode','scopeDescription','pricingKind','frequency','feeLimitMinor','acceptanceMode']))
  },
  archive(e){
    if(!this.editable())return
    const id=e.currentTarget.dataset.id,acknowledged=e.detail.value.includes('archive')
    this.setData({versions:this.data.versions.map(v=>v.id===id&&v.needsArchive&&!v.legacyArchiveBlocked&&(v.canDecide||v.canSubmit)?{...v,acknowledged}:v)})
  },
  transition(e){
    if(!this.editable())return
    const id=e.currentTarget.dataset.id,action=e.currentTarget.dataset.action,v=this.data.versions.find(x=>x.id===id)
    if(!v||!(action==='submit'&&v.canSubmit||['confirm','return'].includes(action)&&v.canDecide))return
    const reason=txt(this.data.returnReasons[id])
    if(action==='confirm'&&v.legacyArchiveBlocked){this.fail('历史版本缺少管家明确仅存档确认，请先退回重新提交。');return}
    if(action==='return'&&!reason){this.fail('请写明要修改的服务或授权条件。');return}
    if(action!=='return'&&v.weekdayDigest&&!v.weekdayAck){this.fail('请明确核对本版指定星期约定。');return}
    if(action!=='return'&&(!v.reviewed||v.needsArchive&&!v.acknowledged)){
      this.fail('请核实频次。仅存档须明确勾选，也可退回或重新登记。');return
    }
    const expected={submit:'submitted',confirm:'confirmed',return:'returned'}[action]
    return this.mutate('/api/mandates/'+encodeURIComponent(id)+'/'+action,action==='return'?{reason}:{...(v.needsArchive?{archiveUnrecognized:true}:{}),...(v.weekdayDigest?{weekdayDigest:v.weekdayDigest}:{})},'version',o=>o.id===id&&o.state===expected)
  }
})
