const api=require('../../utils/api')
const {pageBase,viewRows,txt,validId}=require('../../utils/v02-page')
const initial={name:'',ownerId:'',ownerName:'',owners:[],demo:false,created:null}
Page({
  ...pageBase({key:'onboarding-create',scope:'create-yard',initial,async load(s){
    const health=await api.request('/api/health',{scope:'anonymous',snapshot:s})
    const me=await api.request('/api/me',{scope:'identity',snapshot:s})
    if(health.demo!==true||!viewRows(me.yards).some(y=>viewRows(y.roles).includes('manager')))return {demo:false}
    const result=await api.request('/api/onboarding/demo-owners',{scope:'create-yard',snapshot:s})
    return {demo:true,owners:viewRows(result.owners).filter(o=>validId(o.id)&&o.id!==s.identity.id).map(o=>({id:o.id,name:String(o.name||'演示身份')}))}
  }}),
  selectOwner(e){
    if(!this.editable())return
    const owner=this.data.owners[Number(e.detail.value)]
    if(owner)this.setData({ownerId:owner.id,ownerName:owner.name})
  },
  submit(){
    if(!this.editable()||!this.data.demo)return
    const name=txt(this.data.name),ownerId=this.data.ownerId
    if(!name||!this.data.owners.some(x=>x.id===ownerId)){this.fail('请填写院落简称并选择不同的演示业主。');return}
    return this.mutate('/api/onboarding',{name,ownerId},'yard',o=>validId(o.id)&&o.name===name,async function(r){
      const created=r.yard
      this.setData({created,busy:false,pending:false,receipt:'服务端已创建独立院落草稿。尚未完成接手、委托或真实微信邀请。'})
    })
  },
  async openYard(){
    if(!this.current()||!this.data.created)return
    const s=this.s,created=this.data.created
    try{
      const me=await api.request('/api/me',{snapshot:s,scope:'identity'})
      if(!this.session.isCurrent(s))return
      this.session.refreshYards(me.yards)
      this.session.select(created.id,'manager')
      api.relaunch('/pages/onboarding/index?yardId='+encodeURIComponent(created.id))
    }catch(e){if(!e.stale)this.fail(api.issueText(e)+' 院落草稿已创建，请返回院落列表核对。')}
  }
})
