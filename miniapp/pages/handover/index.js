const api=require('../../utils/api')
const {pageBase,viewRows,txt,presentVersion,validId,requireYard,sameItems}=require('../../utils/v02-page')
const custody=require('../../utils/v052-custody')
const evidence=require('../../utils/handover-evidence')
const choices=[{id:'normal',label:'现状正常'},{id:'existing-damage',label:'已有损坏 / 异常'},{id:'not-inspected',label:'尚未检查'}]
const initial={photoReady:false,original:null,versions:[],items:[],canEdit:false,canConfirm:false,returnReasons:{},choices,custodyReady:false,custodyDeclaration:'',custodyReason:'',custodyRows:[],kinds:custody.kinds,statuses:custody.statuses,managers:[],points:[]}
const base=pageBase({key:'handover',initial,async load(s){
    const [a,h,p]=await Promise.all(['/api/onboarding','/api/handover','/api/zones'].map(path=>api.request(path,{snapshot:s})))
    requireYard(s,a);requireYard(s,h,['versions']);requireYard(s,p,['zones','points'])
    if(!a.onboarding||a.onboarding.yardId!==s.context.yardId)throw Error('无法核对当前院落')
    const points=viewRows(p.points),label=id=>(points.find(x=>x.id===id)||{}).name||'历史点位'
    const custodyReady=h.capabilities?.custodyVersion===1&&[0,1].includes(h.capabilities.evidenceVersion)&&Array.isArray(h.allowedActions)&&Array.isArray(h.managers)&&h.managers.every(m=>m.yardId===s.context.yardId&&custody.safeId(m.id))
    const photoReady=custodyReady&&h.capabilities.evidenceVersion===1
    const canEdit=custodyReady&&h.allowedActions?.includes('create')&&s.context.role==='manager'&&a.onboarding.managerId===s.identity.id&&!a.onboarding.activatedAt
    const canConfirm=custodyReady&&s.context.role==='owner'&&a.onboarding.ownerId===s.identity.id
    const versions=viewRows(h.versions).map(v=>{
      const items=viewRows(v.items).map(x=>({...x,pointName:label(x.pointId),kindLabel:choices.find(y=>y.id===x.kind)?.label||'待核对'}))
      const rows=custody.rows(v.custody)
      if(custodyReady){
        if(!Array.isArray(v.custody)||!Array.isArray(v.evidence)||(v.evidence.length&&(!photoReady||!evidence.validEvidence(v,h.yardId)))||!Array.isArray(v.allowedActions)||
           rows.some(x=>!x||!custody.safeId(x.custodianId)||!txt(x.custodianName)||(x.yardId!==undefined&&x.yardId!==h.yardId)))
          throw Error('交接清单不完整，请重新核对。')
        if(v.custodyDeclaration===null){
          if(v.contentRevision!==0||rows.length)throw Error('旧版交接内容异常。')
        }else{
          const scope=custody.normalizeAll({...v,custodyRows:rows},items.map(i=>i.pointId),rows.map(x=>x.custodianId))
          if(v.contentRevision!==1||!custody.equalCustody(v,scope))throw Error('交接内容与版本不符。')
        }
      }
      const actions=custodyReady?v.allowedActions:[]
      const owner=canConfirm&&v.authorId!==s.identity.id&&v.state==='submitted'
      const canApprove=owner&&actions.includes('confirm'),canReturn=owner&&actions.includes('return')
      return {...presentVersion(v),evidence:custodyReady?v.evidence.map(a=>({...a,pointName:label(a.pointId)})):[],items,custodyKnown:custodyReady&&v.custodyDeclaration!==null,
        custodyDeclarationText:({listed:'已登记清单',none:'明确核对无对象',unverified:'整体未核清'})[v.custodyDeclaration],
        custody:custodyReady?rows.map(x=>({...x,rowKey:[x.pointId,x.kind,x.reference].join('|'),pointName:label(x.pointId),kindName:custody.kinds.find(k=>k.id===x.kind).label})):[],
        canSubmit:canEdit&&actions.includes('submit')&&v.authorId===s.identity.id&&v.state==='draft'&&points.length>0&&points.every(p=>items.some(i=>i.pointId===p.id)),
        canApprove,canReturn,canDecide:canApprove||canReturn}
    })
    return {photoReady,custodyReady,managers:custodyReady?h.managers:[],points,canEdit,canConfirm,versions,items:points.map(x=>({pointId:x.id,pointName:x.name,kind:'',note:''}))}
  }})
Page({
  ...base,
  takePhoto(e){return evidence.methods.takePhoto.call(this,e)},
  removePhoto(e){return evidence.methods.removePhoto.call(this,e)},
  openPhoto(e){return evidence.methods.openPhoto.call(this,e)},
  closePhoto(){return evidence.methods.closePhoto.call(this)},
  onHide(){this.photos=[];if(this.originalFile)evidence.clear(this);base.onHide.call(this)},
  refresh(options){this.photos=[];if(this.originalFile)evidence.clear(this);return base.refresh.call(this,options)},
  declaration(e){if(!this.editable()||!this.data.canEdit)return;const value=e.currentTarget.dataset.value;if(!['listed','none','unverified'].includes(value))return;if(this.data.custodyRows.length&&value!=='listed'){this.fail('请先逐项删除已有列表，避免无意丢失。');return}this.setData({custodyDeclaration:value,custodyReason:value==='unverified'?this.data.custodyReason:''})},
  custodyReasonInput(e){if(this.editable()&&this.data.canEdit)this.setData({custodyReason:e.detail.value})},
  addCustody(){if(!this.editable()||!this.data.canEdit||this.data.custodyDeclaration!=='listed'||this.data.custodyRows.length>=100)return;this.setData({custodyRows:[...this.data.custodyRows,{pointId:'',kind:'',reference:'',unit:'',status:'',amount:'',reason:'',custodianId:''}]})},
  removeCustody(e){if(this.editable()&&this.data.canEdit)this.setData({custodyRows:this.data.custodyRows.filter((_,i)=>i!==Number(e.currentTarget.dataset.index))})},
  custodyEdit(e){
    if(!this.editable()||!this.data.canEdit)return
    const {index,field}=e.currentTarget.dataset;let value=e.detail.value
    if(field==='pointId'||field==='custodianId'||field==='kind'){const options=field==='pointId'?this.data.points:field==='custodianId'?this.data.managers:custody.kinds;value=options[Number(value)]?.id||''}
    if(field==='status')value=e.currentTarget.dataset.value
    if(!['pointId','custodianId','kind','status','reference','amount','reason'].includes(field))return
    this.setData({custodyRows:this.data.custodyRows.map((r,i)=>i===Number(index)?{...r,[field]:value,...(field==='pointId'?{pointName:this.data.points.find(p=>p.id===value)?.name||''}:{}),...(field==='custodianId'?{custodianName:this.data.managers.find(p=>p.id===value)?.name||''}:{}),...(field==='kind'?{kindName:custody.kinds.find(p=>p.id===value)?.label||''}:{}),...(field==='kind'?{amount:'',unit:custody.kinds.find(k=>k.id===value)?.unit||''}:{}),...(field==='status'?(value==='unverified'?{amount:''}:{reason:''}):{})}:r)})
  },
  mark(e){
    if(!this.editable()||!this.data.canEdit)return
    const id=e.currentTarget.dataset.id,kind=e.currentTarget.dataset.kind
    if(!choices.some(x=>x.id===kind))return
    this.setData({items:this.data.items.map(x=>x.pointId===id?{...x,kind}:x)})
  },
  note(e){
    if(!this.editable()||!this.data.canEdit)return
    const id=e.currentTarget.dataset.id
    this.setData({items:this.data.items.map(x=>x.pointId===id?{...x,note:e.detail.value}:x)})
  },
  reason(e){
    if(!this.editable()||!this.data.canConfirm)return
    const id=e.currentTarget.dataset.id
    if(!this.data.versions.some(x=>x.id===id&&x.canDecide))return
    this.setData({returnReasons:{...this.data.returnReasons,[id]:e.detail.value}})
  },
  create(){
    if(!this.editable()||!this.data.canEdit)return
    const items=this.data.items.map(x=>({pointId:x.pointId,kind:x.kind,note:txt(x.note)}))
    if(!items.length||items.some(x=>!choices.some(y=>y.id===x.kind)||(x.kind!=='normal'&&!x.note))){
      this.fail('请逐点明确现状。已有损坏或无法检查须说明事实和原因。');return
    }
    let scope;try{scope=custody.normalizeAll(this.data,this.data.points.map(p=>p.id),this.data.managers.map(m=>m.id))}catch(e){this.fail(e.message);return}
    const selected=this.photos||[],photos=selected.map(({bytes,...photo})=>photo)
    if(photos.length&&!this.data.photoReady){this.fail('请先刷新交接照片权限。');return}
    const yard=this.s?.context.yardId,author=this.s?.identity.id
    const matches=o=>photos.length?o.authorId===author&&evidence.validEvidence(o,yard)&&sameItems(o.evidence,selected,['pointId','sha256','mimeType','bytes']):!o.evidence?.length
    return this.mutate('/api/handover',{items,...scope,...(photos.length?{photos}:{})},'version',o=>matches(o)&&validId(o.id)&&o.contentRevision===1&&o.state==='draft'&&sameItems(o.items,items,['pointId','kind','note'])&&custody.equalCustody(o,scope))
  },
  transition(e){
    if(!this.editable())return
    const id=e.currentTarget.dataset.id,action=e.currentTarget.dataset.action
    const v=this.data.versions.find(x=>x.id===id)
    if(!v||!Number.isSafeInteger(v.contentRevision)||!v.allowedActions?.includes(action)||!(action==='submit'&&v.canSubmit||['confirm','return'].includes(action)&&v.canDecide))return
    const reason=txt(this.data.returnReasons[id])
    if(action==='return'&&!reason){this.fail('请写明要求修正的具体事实。');return}
    const expected={submit:'submitted',confirm:'confirmed',return:'returned'}[action]
    const expectedEvidence=v.evidence.length?{expectedEvidenceIds:v.evidence.map(a=>a.id)}:{}
    const matches=o=>v.evidence.length?evidence.validEvidence(o,v.yardId)&&sameItems(o.evidence,v.evidence,['id','pointId','sha256','bytes','uploadedBy']):!o.evidence?.length
    if(this.originalFile)evidence.clear(this)
    return this.mutate('/api/handover/'+encodeURIComponent(id)+'/'+action,{...(action==='return'?{reason}:{}),expectedContentRevision:v.contentRevision,...expectedEvidence},'version',o=>matches(o)&&o.id===id&&o.state===expected&&o.contentRevision===v.contentRevision&&custody.equalCustody(o,v)&&sameItems(o.items,v.items,['pointId','kind','note']))
  }
})
