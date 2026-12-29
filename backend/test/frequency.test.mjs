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

import {matchesDay,review as qualified,weekdayDigest} from '../weekday.mjs'
test('weekday policy is independent, exact and Shanghai calendar based',()=>{
 for(const frequency of ['每周三上午','每周一、三','每周天','按需','每周三','每周一次','共3次']){
  const item={frequency,pricingKind:'included',scopeDescription:'清洁',serviceCode:'clean'}
  assert.deepEqual(qualified(item,false),review(frequency))
  if(frequency!=='每周三')assert.deepEqual(qualified(item,true),review(frequency))
  for(const pricingKind of ['excluded','quoted'])assert.equal(qualified({...item,pricingKind},true).planningEligible,false)
 }
 assert.ok(matchesDay('2024-02-29',4)&&matchesDay('2024-03-01',5)&&matchesDay('2024-03-03',7))
})
test('weekday digest binds parties, yard, version, term and items',()=>{
 const v={yardId:'a',authorId:'m',id:'v',revision:1,effectiveFrom:'2024-02-01',effectiveTo:'2024-03-31',items:[{frequency:'每周日'}]}
 const key=weekdayDigest(v,'o')
 for(const field of Object.keys(v))assert.notEqual(weekdayDigest({...v,[field]:null},'o'),key)
 assert.notEqual(weekdayDigest(v,'other'),key)
})
