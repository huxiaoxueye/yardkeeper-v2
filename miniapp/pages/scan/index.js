const api=require('../../utils/api')
const {scanFromQuery}=require('../../utils/scan')
const {scanView}=require('../../utils/view')
const {roleLabel}=require('../../utils/state')
Page({
  data:{loading:true,error:'',result:null,role:'',roleText:'',choices:[],mismatch:false,loggedIn:false,canLogin:false},
  onLoad(query){this.code=scanFromQuery(query);if(wx.hideShareMenu)wx.hideShareMenu()},
  onShow(){this.load()},
  onHide(){this._seq=(this._seq||0)+1;this.setData({result:null,choices:[]})},
  onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
  async load(){
    const seq=(this._seq||0)+1;this._seq=seq
    const session=getApp().session,s=session.snapshot()
    this.setData({loading:true,error:'',result:null,choices:[],role:s.context?s.context.role:'',roleText:roleLabel(s.context&&s.context.role),loggedIn:!!s.token,canLogin:!s.token&&!!this.code})
    if(this.data.mismatch){this.setData({loading:false});return}
    if(!this.code){this.setData({loading:false,error:'无法识别标签。请重新扫码或输入标签短号。'});return}
    try {
      const raw=await api.request('/api/scan/'+encodeURIComponent(this.code),{scope:s.token?(s.context?'yard':'identity'):'anonymous',snapshot:s})
      if(this._seq!==seq||!session.isCurrent(s))return
      const result=scanView(raw)
      if(result.visibility==='private'&&(!s.context||s.context.yardId!==result.yard.id))throw Error('当前身份与返回院落不一致，请重新扫码')
      const allowed=result.visibility==='select-context'&&s.yards.find(y=>y.id===result.yard.id)
      const choices=allowed?result.roles.filter(r=>allowed.roles.includes(r)).map(r=>({role:r,title:roleLabel(r)})):[]
      if(result.visibility==='select-context'&&!choices.length)throw Error('当前没有该院落的有效身份，请刷新登录后再试')
      this.setData({result,choices,loading:false})
    }catch(e){
      if(this._seq!==seq||e.stale)return
      this.setData({loading:false,result:null,choices:[],error:e.status===404?'此处暂无可访问介绍或标签已失效。':api.issueText(e)})
    }
  },
  select(e){
    const result=this.data.result,role=e.currentTarget.dataset.role
    if(!result||result.visibility!=='select-context'||!this.data.choices.some(x=>x.role===role))return
    try {getApp().session.select(result.yard.id,role);this.load()}catch(err){this.setData({error:api.issueText(err)})}
  },
  mismatch(){this._seq=(this._seq||0)+1;this.setData({mismatch:true,result:null,choices:[],error:'',loading:false})},
  request(){
    const r=this.data.result,s=getApp().session.snapshot()
    if(this.data.mismatch||!r||r.visibility!=='private'||!s.context||s.context.role!=='owner'||s.context.yardId!==r.yard.id)return
    const base='/pages/request-edit/index?yardId='+encodeURIComponent(r.yard.id)+'&source=scan&scanCode='+encodeURIComponent(this.code)
    api.navigate(base+(r.point?'&pointId='+encodeURIComponent(r.point.id):''))
  },
  inspection(){
    const r=this.data.result,s=getApp().session.snapshot()
    if(!r||r.visibility!=='private'||!r.point||this.data.mismatch||!s.context||s.context.yardId!==r.yard.id||!['owner','manager'].includes(s.context.role))return
    api.navigate('/pages/inspection/index?yardId='+encodeURIComponent(r.yard.id)+'&pointId='+encodeURIComponent(r.point.id)+'&source=scan&scanCode='+encodeURIComponent(this.code))
  },
  viewHome(){
    const r=this.data.result,s=getApp().session.snapshot()
    if(this.data.mismatch||!r||r.visibility!=='private'||!s.context||s.context.yardId!==r.yard.id)return
    api.home()
  },
  login(){if(this.data.canLogin&&!this.data.mismatch&&this.code)api.relaunch('/pages/entry/index?returnCode='+encodeURIComponent(this.code))},
  finish(){if(getApp().session.snapshot().token)api.home();else api.entry()}
})
