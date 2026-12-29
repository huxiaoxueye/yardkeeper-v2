const api=require('../../utils/api')
const {prepare,receiptOk}=require('../../utils/submission')
const DRAFT_KEY='__contact_v2__'
Page({
  data:{yardName:'',role:'',messages:[],body:'',pending:false,busy:false,loading:true,error:'',receipt:''},
  onLoad(){if(wx.hideShareMenu)wx.hideShareMenu()},
  onShow(){this.load()},
  onHide(){this._seq=(this._seq||0)+1;this.setData({messages:[],body:'',receipt:''})},
  onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh())},
  async load(){
    const seq=(this._seq||0)+1;this._seq=seq
    this.session=getApp().session;this.s=this.session.snapshot()
    const c=this.s.context
    this.setData({yardName:c?c.yardName:'',role:c?c.role:'',messages:[],body:'',loading:true,error:'',receipt:''})
    if(!c){api.home();return}
    this.draft=this.session.getDraft(DRAFT_KEY)
    const d=this.draft&&(this.draft.payload||this.draft)
    this.setData({body:d?d.body:'',pending:!!(this.draft&&this.draft.pending)})
    try{
      const res=await api.request('/api/contact',{snapshot:this.s})
      if(this._seq===seq)this.setData({messages:Array.isArray(res.messages)?res.messages:[]})
    }catch(e){if(!e.stale&&this._seq===seq)this.setData({error:api.issueText(e)})}
    finally{if(this._seq===seq)this.setData({loading:false})}
  },
  edit(e){if(this.data.pending||this.data.busy)return;this.setData({body:e.detail.value});if(this.session.isCurrent(this.s))this.session.saveDraft(DRAFT_KEY,{body:this.data.body,pending:false})},
  async send(){
    if(this.data.busy||!this.session||!this.session.isCurrent(this.s))return
    const body=this.data.body.trim()
    if(!body){this.setData({error:'请输入留言内容'});return}
    this.draft=prepare(this.draft,api.requestId,{body})
    this.session.saveDraft(DRAFT_KEY,this.draft);this.setData({pending:true,busy:true,error:'',receipt:''})
    try{
      const res=await api.request('/api/contact',{method:'POST',snapshot:this.s,data:{...this.draft.payload,clientRequestId:this.draft.clientRequestId}})
      if(!receiptOk(res,'message'))throw Error('留言回执无法核实，请按原编号重试')
      this.session.clearDraft(DRAFT_KEY);this.draft=null
      await this.load()
      if(this.session.isCurrent(this.s))this.setData({receipt:'服务器已接收留言：'+res.message.id,body:'',pending:false,busy:false})
    }catch(e){
      if(e.stale)return
      if(e.status===400||e.status===422){this.draft=null;this.session.saveDraft(DRAFT_KEY,{body,pending:false});this.setData({pending:false,busy:false,error:api.issueText(e)})}
      else this.setData({busy:false,error:api.issueText(e)+' 留言编号已保留，可按原内容重试。'})
    }
  }
})
