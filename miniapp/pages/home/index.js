const api = require('../../utils/api')
const { contextOptions, roleLabel } = require('../../utils/state')
const { rows } = require('../../utils/view')
const { chinaMinute,taskStatus }=require('../../utils/v03-planning-page')
const { scanFromResult,scanRoute } = require('../../utils/scan')
Page({
  data:{ identityName:'', yardName:'', role:'', roleText:'', choices:[], choosing:false, noYards:false, loading:false, error:'', mandate:null,sections:[], requestCount:0, yardCount:0, signingOut:false, hasManager:false,needsAssignmentCount:0,planLoading:false,planItems:[],planCount:0,planPausedCount:0,planError:'' },
  onLoad(){ if(wx.hideShareMenu) wx.hideShareMenu() },
  onShow(){ this.refresh() },
  onHide(){ this._seq=(this._seq||0)+1;this.setData({mandate:null,sections:[],loading:false,requestCount:0,planLoading:false,planItems:[],planCount:0,planPausedCount:0,planError:''}) },
  onPullDownRefresh(){ this.refresh().finally(()=>wx.stopPullDownRefresh()) },
  async refresh() {
    const seq=(this._seq||0)+1;this._seq=seq
    const session=getApp().session
    const s=session.snapshot()
    if (!s.token) { api.entry(); return }
    this.setData({identityName:s.identity.name, yardName:s.context?s.context.yardName:'', role:s.context?s.context.role:'', roleText:roleLabel(s.context&&s.context.role), choices:contextOptions(s.yards), choosing:!s.context, noYards:s.yards.length===0, yardCount:s.yards.length,hasManager:s.yards.some(y=>y.roles.includes('manager')), mandate:null,sections:[],requestCount:0,needsAssignmentCount:0,planLoading:false,planItems:[],planCount:0,planPausedCount:0,planError:'',loading:!!s.context,error:''})
    try {
      const me=await api.request('/api/me',{scope:'identity',snapshot:s})
      if(this._seq!==seq)return
      const fresh=session.refreshYards(me.yards)
      const context=fresh.context
      this.setData({choices:contextOptions(fresh.yards),yardCount:fresh.yards.length,hasManager:fresh.yards.some(y=>y.roles.includes('manager')),noYards:fresh.yards.length===0,choosing:!context,role:context?context.role:'',roleText:roleLabel(context&&context.role),yardName:context?context.yardName:''})
      if(!context) { this.setData({loading:false}); return }
      const home=await api.request('/api/home',{snapshot:fresh})
      if(this._seq!==seq||!session.isCurrent(fresh)) return
      if(!home.yard || home.yard.id!==context.yardId || home.role!==context.role) throw Error('当前院落或身份与返回结果不符')
      const items=[
        {key:'risk',title:'紧急风险',empty:'暂无已登记的紧急风险',items:rows(home.risks)},
        {key:'pending',title:context.role==='owner'?'待您决定':'待处理 / 待回复',empty:'当前没有待决定事项，不代表院况全部正常',items:rows(home.pending,context.yardId)},
        {key:'recent',title:'最近服务结果',empty:'暂无已登记的服务结果，不视为正常',items:rows(home.recentResults)},
        {key:'next',title:'下一次安排',empty:'暂无已登记的后续安排',items:rows(context.role==='owner'&&Array.isArray(home.nextArrangements)?home.nextArrangements.filter(v=>v.kind!=='task'):home.nextArrangements)}
      ]
      if(context.role==='manager') items.splice(2,0,{key:'todo',title:'本院今日工作',empty:'暂无已登记的今日工作',items:rows(home.todos)})
      const summary=home.mandateSummary
      const mandate=summary&&summary.yardId===context.yardId&&(!summary.version||summary.version.yardId===context.yardId)?
        require('../../utils/mandate-ledger').summary(summary):null
      this.setData({mandate,sections:items,requestCount:Number(home.requestCount)||0,needsAssignmentCount:Number(home.needsAssignmentCount)||0,loading:false})
      if(context.role==='owner')await this.loadPublishedPlans(fresh,seq)
    }catch(e) {
      if(this._seq!==seq||e.stale)return
      if(e.status===401){session.reset();api.entry();return}
      this.setData({mandate:null,sections:[],requestCount:0,loading:false,error:api.issueText(e)})
    }
  },
  async loadPublishedPlans(s,seq){
    const session=getApp().session
    this.setData({planLoading:true,planItems:[],planCount:0,planPausedCount:0,planError:''})
    try{
      const [t,p]=await Promise.all(['/api/tasks','/api/points'].map(path=>api.request(path,{snapshot:s})))
      if(this._seq!==seq||!session.isCurrent(s))return
      const yard=s.context.yardId
      if(t.yardId!==yard||p.yardId!==yard||!Array.isArray(t.occurrences)||!Array.isArray(p.points)||t.occurrences.some(x=>x.yardId!==yard)||p.points.some(x=>x.yardId!==yard))throw Error('计划或点位所属院落无法核对。')
      const now=chinaMinute(), future=t.occurrences.filter(x=>typeof x.slot==='string'&&x.slot>now),paused=future.filter(x=>x.state==='paused').length, upcoming=future.filter(x=>x.state==='scheduled')
        .sort((a,b)=>a.slot.localeCompare(b.slot)).map(x=>({id:x.id,title:String(x.serviceCode||'服务事项'),pointName:(p.points.find(v=>v.id===x.pointId)||{}).name||'历史点位，编号 '+x.pointId,slot:x.slot.replace('T',' '),statusText:taskStatus(x.state)}))
      this.setData({planLoading:false,planItems:upcoming.slice(0,8),planCount:upcoming.length,planPausedCount:paused})
    }catch(e){if(this._seq===seq&&!e.stale&&session.isCurrent(s))this.setData({planLoading:false,planItems:[],planCount:0,planPausedCount:0,planError:api.issueText(e)})}
  },
  choose(){ this.setData({choosing:!this.data.choosing}) },
  select(e){
    const d=e.currentTarget.dataset, session=getApp().session
    try { session.select(d.yard,d.role); this.refresh() }
    catch(err){this.setData({error:api.issueText(err)})}
  },
  scan(){
    wx.scanCode({onlyFromCamera:true,success:res=>{
      const code=scanFromResult(res)
      if(code)api.navigate(scanRoute(code))
      else this.setData({error:'这不是本系统可识别的点位码'})
    },fail:()=>this.setData({error:'未能扫码，可从点位清单查看标签。'})})
  },
  inspectionProgress(){
    const s=getApp().session.snapshot()
    if(s.context&&s.context.role===this.data.role&&!this.data.loading&&!this.data.error)api.navigate("/pages/inspection-progress/index?yardId="+encodeURIComponent(s.context.yardId))
  },
  ledger(){
    const s=getApp().session.snapshot(),m=this.data.mandate
    if(m&&s.context&&s.context.yardId===m.yardId&&s.context.role===this.data.role)
      api.navigate('/pages/mandate-lifecycle/index?yardId='+encodeURIComponent(m.yardId))
  },
  requests(){api.navigate('/pages/requests/index')},
  reports(){const s=getApp().session.snapshot();if(s.context&&['owner','manager'].includes(s.context.role)&&!this.data.loading&&!this.data.error)api.navigate('/pages/reports/index?yardId='+encodeURIComponent(s.context.yardId))},
  workorders(){const s=getApp().session.snapshot();if(s.context&&['owner','manager'].includes(s.context.role)&&!this.data.loading&&!this.data.error)api.navigate('/pages/workorders/index?yardId='+encodeURIComponent(s.context.yardId))},
  openInspection(e){const id=e.currentTarget.dataset.point,observation=e.currentTarget.dataset.observation||'',s=getApp().session.snapshot();if(s.context&&['owner','manager'].includes(s.context.role)&&this.data.sections.some(section=>section.items.some(row=>row.inspectionPointId===id&&row.observationId===observation)))api.navigate('/pages/inspection/index?yardId='+encodeURIComponent(s.context.yardId)+'&pointId='+encodeURIComponent(id)+'&source=manual'+(observation?'&observationId='+encodeURIComponent(observation):''))},
  openWorkDecision(e){const id=e.currentTarget.dataset.id,type=e.currentTarget.dataset.type,s=getApp().session.snapshot();if(s.context&&this.data.sections.some(section=>section.key==='pending'&&section.items.some(row=>row.workOrderId===id&&row.decisionType===type)))api.navigate('/pages/workorder-detail/index?yardId='+encodeURIComponent(s.context.yardId)+'&id='+encodeURIComponent(id))},
  openRequest(e){const id=e.currentTarget.dataset.id,s=getApp().session.snapshot();if(s.context&&this.data.sections.some(section=>section.items.some(row=>row.requestId===id)))api.navigate('/pages/request-detail/index?yardId='+encodeURIComponent(s.context.yardId)+'&id='+encodeURIComponent(id))},
  today(){if(this.data.hasManager)api.navigate('/pages/today/index')},
  createYard(){const s=getApp().session.snapshot();if(s.token&&s.yards.some(y=>y.roles.includes('manager')))api.navigate('/pages/onboarding-create/index')},
  onboarding(){const s=getApp().session.snapshot();if(s.context&&['owner','manager'].includes(s.context.role))api.navigate('/pages/onboarding/index?yardId='+encodeURIComponent(s.context.yardId))},
  publicIntro(){const s=getApp().session.snapshot();if(s.context&&['owner','manager'].includes(s.context.role))api.navigate('/pages/public-intros/index?yardId='+encodeURIComponent(s.context.yardId))},
  planning(e){const page=e.currentTarget.dataset.page,s=getApp().session.snapshot();if(s.context&&s.context.role==='manager'&&['service-config','labels','plans'].includes(page))api.navigate('/pages/'+page+'/index?yardId='+encodeURIComponent(s.context.yardId))},
  points(){api.navigate('/pages/points/index')},
  arrange(){ api.navigate('/pages/request-edit/index') },
  contact(){api.navigate('/pages/contact/index')},
  async logout(){
    if(this.data.signingOut)return
    this.setData({signingOut:true})
    const session=getApp().session,s=session.snapshot()
    let revoked=false
    try {const r=await api.request('/api/logout',{scope:'identity',method:'POST',snapshot:s});revoked=r.ok===true} catch(_) {}
    if(session.isCurrent(s)){ session.reset();this.setData({mandate:null,sections:[],choices:[],identityName:'',yardName:'',role:'',requestCount:0,signingOut:false,hasManager:false,planLoading:false,planItems:[],planCount:0,planPausedCount:0,planError:''}); if(revoked)api.entry(); else wx.showModal({title:'本机已退出',content:'未能确认服务器会话已撤销。请检查网络后再次登录。',showCancel:false,complete:()=>api.entry()}) }
  }
})
