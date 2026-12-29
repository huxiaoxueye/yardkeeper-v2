const api=require('../../utils/api')
const {pageBase,viewRows,txt,presentVersion,validId,requireYard,sameItems}=require('../../utils/v02-page')
const choices=[{id:'normal',label:'现状正常'},{id:'existing-damage',label:'已有损坏 / 异常'},{id:'not-inspected',label:'尚未检查'}]
const initial={versions:[],items:[],canEdit:false,canConfirm:false,returnReasons:{},choices}
Page({
  ...pageBase({key:'handover',initial,async load(s){
    const [a,h,p]=await Promise.all(['/api/onboarding','/api/handover','/api/zones'].map(path=>api.request(path,{snapshot:s})))
    requireYard(s,a);requireYard(s,h,['versions']);requireYard(s,p,['zones','points'])
    if(!a.onboarding||a.onboarding.yardId!==s.context.yardId)throw Error('无法核对当前院落')
    const points=viewRows(p.points),label=id=>(points.find(x=>x.id===id)||{}).name||'历史点位'
    const canEdit=s.context.role==='manager'&&a.onboarding.managerId===s.identity.id&&!a.onboarding.activatedAt
    const canConfirm=s.context.role==='owner'&&a.onboarding.ownerId===s.identity.id
    const versions=viewRows(h.versions).map(v=>({...presentVersion(v),items:viewRows(v.items).map(x=>({...x,pointName:label(x.pointId),kindLabel:(choices.find(y=>y.id===x.kind)||{}).label||'待核对'})),canSubmit:canEdit&&v.authorId===s.identity.id&&v.state==='draft'&&points.length>0&&points.every(p=>viewRows(v.items).some(i=>i.pointId===p.id)),canDecide:canConfirm&&v.authorId!==s.identity.id&&v.state==='submitted'}))
    return {canEdit,canConfirm,versions,items:points.map(x=>({pointId:x.id,pointName:x.name,kind:'',note:''}))}
  }}),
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
    return this.mutate('/api/handover',{items},'version',o=>validId(o.id)&&o.state==='draft'&&sameItems(o.items,items,['pointId','kind','note']))
  },
  transition(e){
    if(!this.editable())return
    const id=e.currentTarget.dataset.id,action=e.currentTarget.dataset.action
    const v=this.data.versions.find(x=>x.id===id)
    if(!v||!(action==='submit'&&v.canSubmit||['confirm','return'].includes(action)&&v.canDecide))return
    const reason=txt(this.data.returnReasons[id])
    if(action==='return'&&!reason){this.fail('请写明要求修正的具体事实。');return}
    const expected={submit:'submitted',confirm:'confirmed',return:'returned'}[action]
    return this.mutate('/api/handover/'+encodeURIComponent(id)+'/'+action,action==='return'?{reason}:{},'version',o=>o.id===id&&o.state===expected)
  }
})
