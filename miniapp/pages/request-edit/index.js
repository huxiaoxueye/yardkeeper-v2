const api=require('../../utils/api')
const {prepare,receiptOk}=require('../../utils/submission')
const {cleanCode}=require('../../utils/scan')
Page({
  data:{yardName:'',pointName:'',sourceText:'',scanInvalid:false,title:'',description:'',desiredDate:'',checking:true,blocked:false,pending:false,busy:false,error:'',receipt:null},
  async onLoad(query){
    if(wx.hideShareMenu)wx.hideShareMenu()
    this.session=getApp().session; this.s=this.session.snapshot()
    const c=this.s.context,q=query||{}
    this.pointId=typeof q.pointId==='string'?q.pointId:''
    const hasCode=Object.prototype.hasOwnProperty.call(q,'scanCode'),hasSource=Object.prototype.hasOwnProperty.call(q,'source')
    this.scanCode=hasCode?cleanCode(q.scanCode):''
    this.source=hasCode||q.source==='scan'?'scan':this.pointId||q.source==='manual'?'manual':'yard'
    if(!c||c.role!=='owner'||(q.yardId&&q.yardId!==c.yardId)||(this.pointId&&!q.yardId)||(this.source==='scan'&&(!this.scanCode||!q.yardId||q.source==='manual'))||(hasSource&&!['scan','manual'].includes(q.source))){
      this.setData({blocked:true,checking:false,error:'当前院落、身份或标签来源不正确，请返回重新扫码或明确手工选择。'});return
    }
    this.draftKey='__request-edit:'+JSON.stringify([this.source,this.pointId,this.scanCode])
    this.draft=this.session.getDraft(this.draftKey)
    this.setData({yardName:c.yardName,sourceText:this.source==='scan'?'扫码入口已绑定 · 提交时再次核验标签':this.source==='manual'?'明确手工选择点位 · 非扫码':'院落服务请求'})
    if(this.draft){
      const data=this.draft.payload||this.draft
      this.setData({title:data.title||'',description:data.description||'',desiredDate:data.desiredDate||'',pending:!!this.draft.pending})
    }
    try{
      if(this.source==='scan'){
        const r=await api.request('/api/scan/'+encodeURIComponent(this.scanCode),{snapshot:this.s})
        if(!r||r.visibility!=='private'||!r.yard||r.yard.id!==c.yardId||((r.point&&r.point.id)||'')!==this.pointId)throw Error('当前标签位置或权限不符，请返回重新扫码。')
        if(r.point)this.setData({pointName:r.point.name})
      }else if(this.pointId){
        const result=await api.request('/api/points',{snapshot:this.s})
        const point=result.yardId===c.yardId&&Array.isArray(result.points)&&result.points.find(x=>x.id===this.pointId&&x.yardId===c.yardId)
        if(!point)throw Error('无法核对该点位，请返回本院手工选择。')
        this.setData({pointName:point.name})
      }
    }catch(e){
      if(e.stale)return
      if(this.source==='scan'&&this.draft&&this.draft.pending&&this.draft.payload.scanCode===this.scanCode){this.setData({scanInvalid:true,checking:false,error:'标签当前无法核对，仅可按原编号查询此前可能已经提交的回执，不能新建请求。'});return}
      this.setData({blocked:true,checking:false,error:api.issueText(e)});return
    }
    if(!this.session.isCurrent(this.s))return
    this.setData({checking:false})
  },
  save(){if(this.session&&this.s&&this.session.isCurrent(this.s)&&!this.data.blocked&&!this.data.receipt&&!this.data.pending)
    this.session.saveDraft(this.draftKey,{title:this.data.title,description:this.data.description,desiredDate:this.data.desiredDate,pending:false})},
  edit(e){if(this.data.pending||this.data.busy)return;this.setData({[e.currentTarget.dataset.field]:e.detail.value});this.save()},
  date(e){if(this.data.pending||this.data.busy)return;this.setData({desiredDate:e.detail.value});this.save()},
  clearDate(){if(!this.data.pending&&!this.data.busy){this.setData({desiredDate:''});this.save()}},
  async submit(){
    if(this.data.busy||this.data.checking||this.data.blocked||this.data.receipt||!this.session.isCurrent(this.s))return
    const payload={title:this.data.title.trim(),description:this.data.description.trim()}
    if(this.pointId)payload.pointId=this.pointId
    if(this.source==='scan')payload.scanCode=this.scanCode
    if(this.data.desiredDate)payload.desiredDate=this.data.desiredDate
    if(!payload.title){this.setData({error:'请填写希望管家处理的事项'});return}
    this.draft=prepare(this.draft,api.requestId,payload)
    this.session.saveDraft(this.draftKey,this.draft)
    this.setData({pending:true,busy:true,error:''})
    try {
      const result=await api.request('/api/requests',{method:'POST',snapshot:this.s,data:{...this.draft.payload,clientRequestId:this.draft.clientRequestId}})
      if(!receiptOk(result,'request',this.pointId,this.s.context.yardId))throw Error('回执校验未完成，请从服务请求核对后重试。')
      this.session.clearDraft(this.draftKey)
      this.setData({receipt:result.request,pending:false,busy:false})
    }catch(e){
      if(e.stale)return
      // Server rejected validation before accepting this specific payload. Do not
      // rotate an ID on timeout/409: retrying the same payload is safe.
      if(e.status===409&&e.code==='SCAN_CONTEXT_INVALID'){
        this.setData({blocked:true,scanInvalid:true,busy:false,error:'标签已停用、错贴或位置不符，服务器拒绝新写入。原编号保留，请重新核对标签；不会静默改为手工登记。'})
      }else if(e.status===400||e.status===422){
        this.draft=null
        this.setData({pending:false,busy:false,error:api.issueText(e)})
        this.save()
      }else this.setData({busy:false,error:api.issueText(e)+' 原提交编号已保留，可按原内容重试；不要另建相同请求。'})
    }
  },
  mismatch(){if(!this.data.busy&&!this.data.receipt&&!this.data.pending){this.save();this.setData({blocked:true,error:'当前选择位置不符，已停止本页登记。请返回重新扫码或重新明确选择点位。'})}},
  onUnload(){this.save()},
  history(){api.relaunch('/pages/requests/index')},
  detail(){const r=this.data.receipt;if(r&&this.session.isCurrent(this.s))api.navigate('/pages/request-detail/index?yardId='+encodeURIComponent(this.s.context.yardId)+'&id='+encodeURIComponent(r.id))}
})
