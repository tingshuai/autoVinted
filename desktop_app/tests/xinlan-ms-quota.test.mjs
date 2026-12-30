import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isExhaustedMsObservation,matchedMsQuotaError} from '../dist-electron/xinlan-ms-quota.js';
const observation=()=>({source:'live-ms-plugin-controls',total:30,remaining:0,enabled:true,uidHash:'a'.repeat(64),
  pid:1234,observedAtUtc:new Date().toISOString(),changedControls:0});
test('only fresh observed MS licence controls with a positive total and exactly zero remaining qualify',()=>{
  assert.equal(isExhaustedMsObservation(observation()),true);
  assert.equal(isExhaustedMsObservation({...observation(),enabled:null}),true,'unknown enable state is preserved, not invented');
  for(const change of [{source:'config-file'},{total:0},{remaining:1},{remaining:null},{enabled:false},
    {changedControls:1},{uidHash:'unverified'},{pid:0},{observedAtUtc:'invalid'},
    {observedAtUtc:new Date(Date.now()-20000).toISOString()}]){
    assert.equal(isExhaustedMsObservation({...observation(),...change}),false);
  }
});
test('only the selected enabled shared client can produce a local quota outcome; no identity is saved in its proof',async()=>{
  let requests=0;
  const service={async xinlanRequest(url,method,body){requests++;assert.equal(url,'/xinlan/profiles/profile-test/match-local-client');
    assert.equal(method,'POST');assert.equal(body.uidHash,'a'.repeat(64));return {matched:true};}};
  const result=await matchedMsQuotaError(service,'profile-test',observation());
  assert.equal(result.code,'XINLAN_QUOTA_EXHAUSTED');assert.equal(result.quotaScope,'ms_helper');
  assert.equal(result.quotaObservation.remaining,0);assert.equal(result.quotaObservation.sharedClientMatched,true);
  assert.ok(!JSON.stringify(result.quotaObservation).includes('uidHash'));assert.equal(requests,1);
  assert.equal(await matchedMsQuotaError({async xinlanRequest(){return {matched:false};}},'profile-test',observation()),null);
  assert.equal(await matchedMsQuotaError({async xinlanRequest(){throw new Error('unavailable');}},'profile-test',observation()),null);
  assert.equal(await matchedMsQuotaError(service,'profile-test',{...observation(),remaining:1}),null);
  assert.equal(requests,1);
});
