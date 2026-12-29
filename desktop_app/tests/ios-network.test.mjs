import test from 'node:test';
import assert from 'node:assert/strict';
import {runIosQueue,IosResourceUnavailable,waitForIosAllocation} from '../dist-electron/ios-scheduler.js';
import {comparePhoneExits,validatePhoneExit,IosNetwork} from '../dist-electron/ios-network.js';
import {networkPairKey,networkResourceKeys} from '../dist-electron/network-config.js';

const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const exit=(ip,time)=>({ip,country:'GB',city:'Bristol',family:4,source:'phone-safari-ipinfo',observed_at:time});

test('phone exit evidence requires actual fresh phone observations, a public change and one address family',()=>{
  const before=exit('8.8.8.8','2026-12-29T01:00:00Z'),after=exit('1.1.1.1','2026-12-29T01:01:00Z');
  assert.equal(comparePhoneExits(before,after,'GB').after.ip,'1.1.1.1');
  for(const bad of [{...after,ip:before.ip},{...after,source:'desktop-curl'},
    {...after,country:'IT'},{...after,city:''},{...after,observed_at:before.observed_at},
    {...after,ip:'2001:4860:4860::8888',family:6}])assert.throws(()=>comparePhoneExits(before,bad,'GB'));
  assert.throws(()=>validatePhoneExit({...after,ip:'not-an-ip'},'GB'));
});

test('resource identity detects a shared proxy behind a different rotation URL',()=>{
  const first={refreshUrl:'https://a.invalid/r?a=1&b=2',socks5:'host.invalid:1080:user:pass',intervalMinutes:5};
  const alias={...first,refreshUrl:'https://b.invalid/other'};
  assert.notEqual(networkPairKey(first),networkPairKey(alias));
  assert.equal(networkResourceKeys(first)[1],networkResourceKeys(alias)[1]);
  assert.equal(networkPairKey(first),networkPairKey({...first,refreshUrl:'https://a.invalid/r?b=2&a=1',intervalMinutes:8}));
});

test('queue starts two phones concurrently and one failure does not stop remaining accounts',async()=>{
  let pending=['1','2','3'],active=0,maximum=0;const gates=[deferred(),deferred(),deferred()],started=[],errors=[];
  const firstTwo=deferred(),third=deferred();
  const running=runIosQueue({pending:()=>pending,capacity:()=>2,stopped:()=>false,waitForDispatch:async()=>{},
    accepted:id=>{pending=pending.filter(x=>x!==id);if(id==='2')firstTwo.resolve();if(id==='3')third.resolve();},failed:(id,error)=>errors.push(id),wait:async()=>{},
    start:async id=>{started.push(id);maximum=Math.max(maximum,++active);
      return {completion:gates[Number(id)-1].promise.then(()=>{active--;if(id==='1')throw Error('single-device failure');})};}});
  await firstTwo.promise;assert.deepEqual(started,['1','2']);assert.deepEqual(pending,['3']);
  gates[0].resolve();await third.promise;assert.deepEqual(started,['1','2','3']);
  gates[1].resolve();gates[2].resolve();await running;assert.equal(maximum,2);assert.deepEqual(errors,['1']);assert.deepEqual(pending,[]);
});

test('resource shortages retain pending accounts and stop does not dispatch another account',async()=>{
  let pending=['1','2'],stopped=false,attempts=0;
  await runIosQueue({pending:()=>pending,capacity:()=>2,stopped:()=>stopped,waitForDispatch:async()=>{},
    accepted:id=>{pending=pending.filter(x=>x!==id);},failed:()=>assert.fail('shortage is not an account failure'),
    wait:async()=>{stopped=true;},start:async()=>{attempts++;throw new IosResourceUnavailable('busy');}});
  assert.equal(attempts,2);assert.deepEqual(pending,['1','2']);
});

test('a row start waits for resources and never retries a permanent account error',async()=>{
  let attempts=0,waits=0;
  const result=await waitForIosAllocation({stopped:()=>false,wait:async()=>{waits++;},start:async()=>{
    if(++attempts<3)throw new IosResourceUnavailable('busy');return {jobId:'actual-allocated-job'};
  }});
  assert.equal(result.jobId,'actual-allocated-job');assert.equal(waits,2);
  attempts=0;
  await assert.rejects(waitForIosAllocation({stopped:()=>false,wait:async()=>assert.fail('must not retry'),
    start:async()=>{attempts++;throw Error('registered account');}}),/registered/);
  assert.equal(attempts,1);
});

test('recovery never exposes refresh or an unrelated phone, and stale cleanup cannot release a lease',async()=>{
  const job={id:'11111111-1111-4111-8111-111111111111',country:'GB',udid:'a'.repeat(40),pairKey:'b'.repeat(64),
    pair:{socks5:'localhost:1080',refreshUrl:'https://example.invalid',intervalMinutes:5},kind:'email-verification'};
  const calls=[];let status='running';
  const db={query:async(sql,values)=>{calls.push({sql,values});return {rows:[{status,network_state:'held'}]};}};
  const recorder={request:async()=>({flow_name:'iOS proxy disconnect',status:'passed',device_id:'wrong-device',labels_json:JSON.stringify(['cycle:'+job.id])})};
  const network=new IosNetwork(db,job,recorder,()=>{});
  await assert.rejects(network.request('refresh',{}),/不刷新/);
  await assert.rejects(network.request('network-disconnected',{runId:job.id}),/不匹配/);
  assert.ok(calls.every(c=>!c.sql.includes('network_cleanup')));
  status='interrupted';const wait=await network.request('network-cleanup-wait',{});assert.equal(wait.retainUntil,0);
  await assert.rejects(network.request('network-config',{}),/失效/);
});
