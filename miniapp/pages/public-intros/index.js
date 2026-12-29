const api=require('../../utils/api')
const {pageBase,viewRows,txt,presentVersion,validId,requireYard}=require('../../utils/v02-page')
const initial={versions:[],targets:[],pointId:null,targetName:'',title:'',summary:'',publicEnabled:false,canDraft:false,canPublish:false,preview:null,privacyConfirmed:false,settingsConfirmed:false}
Page({
  ...pageBase({key:'public-intros',initial,async load(s){
    const [a,g,z]=await Promise.all(['/api/onboarding','/api/public-intros','/api/zones'].map(path=>api.request(path,{snapshot:s})))
    requireYard(s,a);requireYard(s,g,['versions']);requireYard(s,z,['zones','points'])
    if(!a.onboarding||a.onboarding.yardId!==s.context.yardId||typeof g.publicEnabled!=='boolean')throw Error('无法核对本院发布权限与公开开关')
    const canDraft=['owner','manager'].includes(s.context.role)
    // Any currently authorized owner can immediately close or withdraw demo
    // legacy public data, without forcing a new onboarding record.
    const canPublish=s.context.role==='owner'
    const targets=[{id:null,name:'院落总码介绍'},...viewRows(z.points).map(x=>({id:x.id,name:x.name}))]
    const rawVersions=viewRows(g.versions)
    const versions=rawVersions.map(v=>({...presentVersion(v),targetName:(targets.find(x=>x.id===v.pointId)||{}).name||'历史点位',canPreview:canDraft&&['draft','previewed'].includes(v.state)&&!rawVersions.some(other=>other.pointId===v.pointId&&other.revision>v.revision),canWithdraw:canPublish&&v.state==='published'}))
    return {publicEnabled:g.publicEnabled,versions,targets,canDraft,canPublish}
  }}),
  chooseTarget(e){
    if(!this.editable()||!this.data.canDraft)return
    const target=this.data.targets[Number(e.detail.value)]
    if(target)this.setData({pointId:target.id,targetName:target.name})
  },
  save(){
    if(!this.editable()||!this.data.canDraft)return
    const d=this.data,title=txt(d.title),summary=txt(d.summary),pointId=d.pointId
    if(!d.targetName||!d.targets.some(x=>x.id===d.pointId)||!title||!summary){this.fail('请选择总码或具体点位，填写经脱敏的公开名称和介绍。');return}
    return this.mutate('/api/public-intros',{pointId,title,summary},'version',o=>validId(o.id)&&o.state==='draft'&&o.pointId===pointId&&o.title===title&&o.summary===summary)
  },
  preview(e){
    if(!this.editable()||!this.data.canDraft)return
    const id=e.currentTarget.dataset.id,v=this.data.versions.find(x=>x.id===id&&x.canPreview)
    if(!v)return
    const actor=this.s.identity.id
    return this.mutate('/api/public-intros/'+encodeURIComponent(id)+'/preview',{},'version',o=>o.id===id&&o.state==='previewed'&&o.previewedBy===actor&&typeof o.title==='string'&&typeof o.summary==='string',async function(r){
      const o=r.version
      await this.refresh({receipt:'已收到服务端预览回执。尚未公开发布。'})
      if(this.current()){const latest=this.data.versions.find(v=>v.id===o.id&&v.state==='previewed'&&v.canPreview&&v.previewedBy===actor&&v.title===o.title&&v.summary===o.summary);if(latest)this.setData({preview:{id:latest.id,title:latest.title,summary:latest.summary},privacyConfirmed:false});else this.setData({error:'原预览回执已确认，但此版已变化或不再可发布，请重新预览当前版本。'})}
    })
  },
  privacy(e){if(this.editable()&&this.data.canPublish&&this.data.preview)this.setData({privacyConfirmed:Array.isArray(e.detail.value)&&e.detail.value.includes('privacy')})},
  settings(e){if(this.editable()&&this.data.canPublish)this.setData({settingsConfirmed:Array.isArray(e.detail.value)&&e.detail.value.includes('setting')})},
  publish(){
    const d=this.data
    if(!this.editable()||!d.canPublish||!d.publicEnabled||!d.privacyConfirmed||!d.preview)return
    const id=d.preview.id
    if(!d.versions.some(x=>x.id===id&&x.state==='previewed'&&x.canPreview&&x.previewedBy===this.s.identity.id&&x.title===d.preview.title&&x.summary===d.preview.summary)){this.fail('预览版本已变化，请重新预览。');return}
    return this.mutate('/api/public-intros/'+encodeURIComponent(id)+'/publish',{privacyConfirmed:true},'version',o=>o.id===id&&o.state==='published')
  },
  withdraw(e){
    if(!this.editable()||!this.data.canPublish)return
    const id=e.currentTarget.dataset.id
    if(!this.data.versions.some(x=>x.id===id&&x.canWithdraw))return
    return this.mutate('/api/public-intros/'+encodeURIComponent(id)+'/withdraw',{},'version',o=>o.id===id&&o.state==='withdrawn')
  },
  settingsToggle(){
    if(!this.editable()||!this.data.canPublish||!this.data.settingsConfirmed)return
    // Backend returns an explicit boolean; disabling must immediately dominate all entries.
    const enabled=!this.data.publicEnabled
    return this.mutate('/api/public-settings',{enabled},'publicEnabled',o=>o===enabled)
  }
})
