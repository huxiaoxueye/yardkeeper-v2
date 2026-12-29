import {createHash} from 'node:crypto'
import {frequencyReview} from './frequency.mjs'

const days=['每周一','每周二','每周三','每周四','每周五','每周六','每周日']
export const weekday=x=>x.pricingKind==='included'?days.indexOf(x.frequency)+1:0
// Input is already a validated Shanghai civil date. Avoid host timezone conversion.
export const matchesDay=(date,n)=>(new Date(date+'T00:00:00Z').getUTCDay()||7)===n
export const operation=step=>'mandate:shanghai-weekday-v1:'+step
export function weekdayDigest(v,owner){
 return createHash('sha256').update(JSON.stringify([operation('draft'),v.yardId,v.id,v.revision,v.authorId,owner,v.effectiveFrom,v.effectiveTo,v.items])).digest('hex')
}
export function evidence(db,v){
 if(!v.items.some(weekday))return {}
 const parties=db.prepare('SELECT manager_id,owner_id FROM onboarding_yards WHERE yard_id=?').get(v.yardId)
 if(!parties||parties.manager_id!==v.authorId||parties.owner_id===v.authorId)return {}
 const key=weekdayDigest(v,parties.owner_id)
 const has=(step,actor,role)=>!!db.prepare('SELECT 1 FROM v02_events WHERE yard_id=? AND object_id=? AND actor_id=? AND role=? AND operation=? AND reason=?').get(v.yardId,v.id,actor,role,operation(step),key)
 if(!has('draft',v.authorId,'manager'))return {}
 const submitted=has('submit',v.authorId,'manager')
 const signed=submitted&&v.state==='confirmed'&&v.confirmedBy===parties.owner_id&&has('confirm',v.confirmedBy,'owner')
 return {key,submitted,signed}
}
export function review(x,opted){
 const base=frequencyReview(x),n=weekday(x)
 return opted&&n?{...base,weekday:n,planningEligible:true,archiveOnly:false,cadence:'weekly',reason:'双方明确签认并生效后仅限北京时间'+x.frequency+'，每周至多一次，不授合同总次数。'}:base
}
