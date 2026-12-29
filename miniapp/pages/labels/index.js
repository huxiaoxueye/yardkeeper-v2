const {rows,text,id,pageBase,requireYard}=require('../../utils/v03-planning-page')
const initial={labels:[],selected:null,scannedCode:'',reason:'',decision:'',confirmed:false}
const sameLabel=(a,b)=>a&&a.code===b.code&&a.pointId===b.pointId&&(a.id===b.id||b.id===b.code)
const stateName=s=>({'pending-check':'待核对','demo-verified':'已核对演示入口',mismatch:'错贴待处理',disabled:'已停用',reissued:'已换发，旧入口停用'})[s]||'状态待核对'
Page({
 ...pageBase({key:'labels',initial,async load(s){
  const api=require('../../utils/api')
  const [l,z]=await Promise.all(['/api/labels','/api/zones'].map(p=>api.request(p,{snapshot:s})))
  requireYard(s,l,['labels']);requireYard(s,z,['zones','points'])
  if(!Array.isArray(l.labels)||l.wechatCodeConfigured!==false||l.physicalVerification!==false||l.printConfigured!==false)throw Error('未能确认标签系统是否处于本地开发状态')
  return {labels:l.labels.map(v=>({...v,pointName:v.pointId?(rows(z.points).find(x=>x.id===v.pointId)||{}).name||'点位待核对':'院落总码',stateText:stateName(v.state),codeText:v.active===true?v.code||'暂无入口编号':'已停用；不可继续使用'}))}
 }}),
 select(e){
  if(!this.editable())return
  const item=this.data.labels.find(x=>x.id===e.currentTarget.dataset.id)
  if(item)this.setData({selected:item,scannedCode:'',reason:'',decision:'',confirmed:false,error:''})
 },
 action(e){
  if(!this.editable()||!this.data.selected)return
  const op=e.currentTarget.dataset.action,l=this.data.selected
  if(!['verify','mismatch','disable','reissue'].includes(op)||(['verify','mismatch','disable'].includes(op)&&l.active!==true)||(op==='reissue'&&l.state==='reissued'))return
  this.setData({decision:op,confirmed:false,reason:'',scannedCode:'',error:''})
 },
 edit(e){if(this.editable()&&['reason','scannedCode'].includes(e.currentTarget.dataset.field))this.setData({[e.currentTarget.dataset.field]:e.detail.value,confirmed:false})},
 confirm(e){if(this.editable())this.setData({confirmed:rows(e.detail.value).includes('yes')})},
 submit(){
  if(!this.editable()||!this.data.confirmed)return
  const l=this.data.selected,op=this.data.decision
  if(!l||!['verify','mismatch','disable','reissue'].includes(op)||!id(l.id))return
  if(op==='verify'){
   const scannedCode=text(this.data.scannedCode)
   if(!/^[A-Za-z0-9_-]{20}$/.test(scannedCode)){this.fail('请输入待核对的完整本地开发入口编号；不能使用短号替代。');return}
   if(scannedCode!==l.code){this.fail('实际入口与预期不符，停止核对，选择“位置不符”并说明原因。');return}
   if(l.active!==true)return
   return this.mutate('/api/labels/'+encodeURIComponent(l.id)+'/verify',{scannedCode},r=>sameLabel(r.label,l)&&r.label.active===true&&r.label.state==='demo-verified')
  }
  const reason=text(this.data.reason)
  if(!reason){this.fail('请填写客观原因。不得只写“重新打印”。');return}
  if(['mismatch','disable'].includes(op)&&l.active!==true)return
  return this.mutate('/api/labels/'+encodeURIComponent(l.id)+'/'+op,{reason},r=>{
   const v=r.label
   if(!v||v.pointId!==l.pointId)return false
   if(op==='reissue')return id(v.id)&&id(v.code)&&v.code!==l.code&&v.active===true&&sameLabel(r.previousLabel,l)&&r.previousLabel.active===false&&v.previousId===r.previousLabel.id&&r.previousLabel.state==='reissued'
   return sameLabel(v,l)&&v.active===false&&v.state===(op==='disable'?'disabled':'mismatch')
  })
 }
})
