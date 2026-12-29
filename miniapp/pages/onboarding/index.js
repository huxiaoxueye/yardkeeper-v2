const api=require('../../utils/api')
const {pageBase,viewRows,txt,validId,statusText,requireYard}=require('../../utils/v02-page')
const initial={onboarding:null,zones:[],points:[],zoneName:'',pointName:'',pointType:'',pointShortNo:'',zoneId:'',zoneChosen:'',canEdit:false,canActivate:false,canStart:false,ownerCandidates:[],ownerId:'',ownerName:''}
Page({
  ...pageBase({key:'onboarding',initial,async load(s){
    const [a,z]=await Promise.all(['/api/onboarding','/api/zones'].map(path=>api.request(path,{snapshot:s})))
    requireYard(s,a);requireYard(s,z,['zones','points'])
    if(!a.onboarding||a.onboarding.yardId!==s.context.yardId)throw Error('接手档案与本院不符')
    const zones=viewRows(z.zones)
    let ownerCandidates=[]
    if(s.context.role==='manager'&&!a.onboarding.managerId){
      try{const list=await api.request('/api/onboarding/eligible-owners',{snapshot:s});if(list.yardId!==s.context.yardId)throw Error('可选业主与当前院不符');ownerCandidates=viewRows(list.owners).filter(o=>validId(o.id)&&o.id!==s.identity.id).map(o=>({id:o.id,name:o.name}))}
      catch(e){if(e.stale)throw e;if(e.status!==503)throw e}
    }
    return {ownerCandidates,canStart:ownerCandidates.length>0&&!a.onboarding.managerId,onboarding:{...a.onboarding,statusText:statusText(a.onboarding.status)},zones,points:viewRows(z.points).map(x=>({...x,zoneName:(zones.find(z=>z.id===x.zoneId)||{}).name||'未标明分区'})),canEdit:s.context.role==='manager'&&a.onboarding.managerId===s.identity.id&&!a.onboarding.activatedAt&&['draft','ready'].includes(a.onboarding.status),canActivate:s.context.role==='manager'&&a.onboarding.managerId===s.identity.id&&a.onboarding.canActivate===true}
  }}),
  chooseOwner(e){if(!this.editable()||!this.data.canStart)return;const owner=this.data.ownerCandidates[Number(e.detail.value)];if(owner)this.setData({ownerId:owner.id,ownerName:owner.name})},
  start(){if(!this.editable()||!this.data.canStart||!this.data.ownerCandidates.some(o=>o.id===this.data.ownerId))return;const yardId=this.s.context.yardId,ownerId=this.data.ownerId,managerId=this.s.identity.id;return this.mutate('/api/onboarding/start',{ownerId},'onboarding',o=>o.yardId===yardId&&o.ownerId===ownerId&&o.managerId===managerId&&o.status==='draft')},
  chooseZone(e){if(!this.editable()||!this.data.canEdit)return;const z=this.data.zones[Number(e.detail.value)];if(z)this.setData({zoneId:z.id,zoneChosen:z.name})},
  addZone(){
    if(!this.editable()||!this.data.canEdit)return
    const name=txt(this.data.zoneName);if(!name){this.fail('请填写分区名称。');return}
    return this.mutate('/api/zones',{name},'zone',o=>validId(o.id)&&o.name===name)
  },
  addPoint(){
    if(!this.editable()||!this.data.canEdit)return
    const zoneId=this.data.zoneId,name=txt(this.data.pointName),type=txt(this.data.pointType),shortNo=txt(this.data.pointShortNo)
    if(!zoneId||!this.data.zones.some(z=>z.id===zoneId)||!name||!type||!/^[A-Za-z0-9_-]{1,30}$/.test(shortNo)){this.fail('请选择分区、填写点位名称、类型及英数字/下划线/横线短号。');return}
    return this.mutate('/api/points',{zoneId,name,type,shortNo},'point',o=>validId(o.id)&&o.name===name&&o.zoneId===zoneId&&o.shortNo===shortNo&&o.status==='not-recorded')
  },
  activate(){
    if(!this.editable()||!this.data.canActivate)return
    const yardId=this.s.context.yardId
    return this.mutate('/api/onboarding/activate',{},'onboarding',o=>o.yardId===yardId&&o.status==='active'&&o.authorizationEffective===true)
  },
  toHandover(){if(this.current())api.navigate('/pages/handover/index?yardId='+encodeURIComponent(this.s.context.yardId))},
  toMandates(){if(this.current())api.navigate('/pages/mandates/index?yardId='+encodeURIComponent(this.s.context.yardId))},
  toPublic(){if(this.current())api.navigate('/pages/public-intros/index?yardId='+encodeURIComponent(this.s.context.yardId))}
})
