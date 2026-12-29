import test from 'node:test'
import assert from 'node:assert/strict'
import {frequencyReview,cadenceOf} from '../frequency.mjs'
const review=(frequency,fields={})=>frequencyReview({frequency,serviceCode:'clean',scopeDescription:'合成清洁',pricingKind:'included',...fields})
test('single scheduled visit, on-demand and explicit total remain distinct',()=>{
 for(const v of ['一次','仅一次','仅这一次','once']){
  assert.equal(review(v).cadence,'once');assert.equal(review(v).countLimit,null)
 }
 for(const v of ['每周三','按需','每月两三次','共0次','共01次','共100000次','每周2次','constructor','__proto__']){
  assert.equal(cadenceOf(v),null);assert.equal(review(v).archiveOnly,true)
  assert.equal(review(v).countLimit,null);assert.equal(review(v).planningEligible,false)
 }
 assert.equal(review('共1次').countLimit,1);assert.equal(review('共99999次').countLimit,99999)
})
test('excluded, separately quoted and incompatible work scopes cannot confer contract visits',()=>{
 for(const pricingKind of ['quoted','excluded'])for(const v of ['每日','共2次','按需','']){
  const r=review(v,{pricingKind})
  assert.equal(r.countLimit,null);assert.equal(r.planningEligible,false);assert.equal(r.archiveOnly,false)
 }
 for(const fields of [{serviceCode:'清洁'},{scopeDescription:'合'.repeat(251)},{scopeDescription:'清\n洁'}]){
  const r=review('共2次',fields);assert.equal(r.countLimit,null);assert.equal(r.archiveOnly,true)
 }
 assert.equal(review('每周一次',{serviceCode:'清洁'}).cadence,'weekly')
})
