const kinds=[
 {id:'key',label:'钥匙',unit:'把',mode:'count'},
 {id:'access-card',label:'门禁卡',unit:'张',mode:'count'},
 {id:'remote',label:'遥控器',unit:'个',mode:'count'},
 {id:'water-meter',label:'水表读数',unit:'m³',mode:'reading'},
 {id:'electric-meter',label:'电表读数',unit:'kWh',mode:'reading'}
]
const statuses=[{id:'verified',label:'现场已核对'},{id:'unverified',label:'尚未核对'}]
const safeId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x)
const neutral=x=>typeof x==='string'&&/^[A-Z][A-Z-]{0,7}-[0-9]{1,4}$/.test(x)
const safeNote=x=>typeof x==='string'&&x.trim()===x&&x.length<=200&&!/(密码|口令|验证码|身份证|护照|门牌|详细地址|password|passcode|pin\b|\d{6,})/i.test(x)&&!/[\x00-\x1f\x7f]/.test(x)
const rows=x=>Array.isArray(x)?x:[]
function normalize(row,points,managers){
 const k=kinds.find(k=>k.id===row.kind)
 if(!k||!points.includes(row.pointId)||!neutral(row.reference)||!managers.includes(row.custodianId)||!statuses.some(x=>x.id===row.status)||!safeNote(row.reason||''))throw Error('保管物须使用中性编号（如 KEY-1）、有效本院点位与接手责任人，不得填密码、证件或详细地址。')
 let amount=null
 if(row.status==='verified'){
  const input=String(row.amount===null?'':row.amount)
  if(!(k.mode==='count'?/^(0|[1-9]\d{0,5})$/:/^(0|[1-9]\d{0,8})(\.\d{1,3})?$/).test(input))throw Error('请填写实际数量或读数，不默认零。读数最多三位小数。')
  amount=input
 }else if(!row.reason||String(row.amount??'').trim()!=='')throw Error('未核对必须说明原因，不能填写已核数量或读数。')
 return {pointId:row.pointId,kind:k.id,reference:row.reference,unit:k.unit,status:row.status,amount,reason:row.reason||'',custodianId:row.custodianId}
}
function normalizeAll(d,points,managers){
 if(!['listed','none','unverified'].includes(d.custodyDeclaration))throw Error('请选择保管物核对结果，不默认无保管物。')
 if(!safeNote(d.custodyReason||''))throw Error('说明不得含密码、证件或敏感地址。')
 if(d.custodyDeclaration==='listed'&&!d.custodyRows.length)throw Error('有保管物时至少填写一项。')
 if(d.custodyDeclaration!=='listed'&&d.custodyRows.length)throw Error('列表与整体选择冲突。')
 if(d.custodyDeclaration==='unverified'&&!d.custodyReason)throw Error('未核清须说明原因。')
 const list=d.custodyRows.map(x=>normalize(x,points,managers));const keys=list.map(x=>x.pointId+'|'+x.kind+'|'+x.reference)
 if(new Set(keys).size!==list.length)throw Error('同一点位、类型、编号不可重复。')
 return {custodyDeclaration:d.custodyDeclaration,custodyReason:d.custodyReason||'',custody:list}
}
function validEvidence(a,yard,version,points){
 return !!(a&&safeId(a.id)&&a.yardId===yard&&a.handoverId===version&&points.includes(a.pointId)&&a.state==='associated'&&a.previewStatus==='not-generated'&&/^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=8*1024*1024&&['image/png','image/jpeg'].includes(a.mimeType))
}
function equalCustody(a,b){return a.custodyDeclaration===b.custodyDeclaration&&a.custodyReason===b.custodyReason&&Array.isArray(a.custody)&&a.custody.length===b.custody.length&&JSON.stringify(a.custody.map(x=>JSON.stringify([x.pointId,x.kind,x.reference,x.unit,x.status,x.amount,x.reason,x.custodianId])).sort())===JSON.stringify(b.custody.map(x=>JSON.stringify([x.pointId,x.kind,x.reference,x.unit,x.status,x.amount,x.reason,x.custodianId])).sort())}
module.exports={kinds,statuses,neutral,safeNote,safeId,rows,normalize,normalizeAll,validEvidence,equalCustody}
