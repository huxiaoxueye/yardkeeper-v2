const api=require('../../utils/api')
const {rows,validOrder,actionList,showOrder,pageBase}=require('../../utils/v04-workorder')
const initial={orders:[],allowedActions:[],canCreate:false}
Page({
 ...pageBase({key:'workorders',initial,async read(s){
  const r=await api.request('/api/work-orders',{snapshot:s})
  if(r.yardId!==s.context.yardId||!Array.isArray(r.orders)||r.orders.some(x=>!validOrder(x,'',s.context.yardId)))throw Error('服务端返回了无法核对的工单或院落，已停止展示。')
  const allowedActions=actionList(r)
  return {allowedActions,canCreate:s.context.role==='manager'&&allowedActions.includes('create'),orders:r.orders.map(showOrder)}
 }}),
 open(e){if(!this.ready())return;const o=this.data.orders.find(x=>x.id===e.currentTarget.dataset.id);if(o)api.navigate('/pages/workorder-detail/index?yardId='+encodeURIComponent(this.s.context.yardId)+'&id='+encodeURIComponent(o.id))},
 create(){if(this.can('create')&&this.data.canCreate)api.navigate('/pages/workorder-create/index?yardId='+encodeURIComponent(this.s.context.yardId))}
})
