// One client ID is assigned to an immutable payload until a confirmed server receipt.
function prepare(draft, createId, payload) {
  if (draft && draft.pending && draft.clientRequestId) return { ...draft, payload: {...draft.payload} }
  return {pending:true,clientRequestId:createId(),payload:{...payload}}
}
function receiptOk(result,key,clientPointId,expectedYardId) {
  const item=result && result[key]
  if(!item || typeof item.id!=='string' || !item.id) return false
  if(key==='request') return item.authorization===false && (item.pointId||'')===(clientPointId||'') && (!expectedYardId||item.yardId===expectedYardId)
  return key==='message'
}
module.exports={prepare,receiptOk}
