// Classification only. Actual access, usage and amounts are checked at execution time.
const rules=new Map([
 ['daily',['daily','每日','每天','每天一次','每日一次']],
 ['weekly',['weekly','每周','每周一次']],
 ['monthly',['monthly','每月','每月一次']],
 ['once',['once','一次','仅一次','仅这一次']]
].flatMap(([key,words])=>words.map(word=>[word,key])))
export const cadenceOf=v=>typeof v==='string'?rules.get(v.trim())??null:null
export const validWorkCode=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(v)
export function frequencyReview({pointId,serviceCode,frequency,pricingKind,scopeDescription}){
 const base={pointId,serviceCode,frequency,pricingKind,planningEligible:false,cadence:null,countLimit:null,archiveOnly:false}
 if(pricingKind!=='included')return {...base,reason:pricingKind==='quoted'?'另行报价，须单独审批。':'明确不委托。'}
 const cadence=cadenceOf(frequency)
 if(cadence)return {...base,planningEligible:true,cadence,reason:'排期规则不推算合同总次数。'}
 const total=/^共([1-9]\d{0,4})次$/.exec(frequency)
 if(total){
  if(!validWorkCode(serviceCode))return {...base,archiveOnly:true,reason:'按次派工需有效事项编码，如 clean。请核对后重新登记。'}
  if(!scopeDescription||scopeDescription.length>250||/[\x00-\x1f\x7f]/.test(scopeDescription))
   return {...base,archiveOnly:true,reason:'派工范围须单行且不超过 250 个字符，请核对。'}
  return {...base,countLimit:Number(total[1]),reason:'合同总次数不指定周期，派工还须核对范围、余额和剩余次数。'}
 }
 return {...base,archiveOnly:true,reason:frequency==='按需'?'按需未约定排期或总次数。':'频次无法识别，请核实原约定，不能推定星期或总次数。'}
}
