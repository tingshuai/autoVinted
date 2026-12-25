import test from 'node:test';
import assert from 'node:assert/strict';
import {runAccountTask,closeAccountWindow} from '../dist-electron/window-cleanup.js';
import {launchAccount} from '../dist-electron/account-launch.js';

test('automatic launch closes only after its final reached stage, including early stops',async()=>{
 for(const [prepared,result,expected] of [[false,undefined,['prepare','close']],[true,'正常',['prepare','register','close']],[true,'已封禁',['prepare','register','appeal','close']],[true,'未知',['prepare','register','unknown','close']],[true,'待验证邮箱',['prepare','register','close']]]) {
  const seen=[];
  await runAccountTask(()=>launchAccount({prepare:async()=>{seen.push('prepare');return prepared;},register:async()=>{seen.push('register');return result;},appeal:async()=>{seen.push('appeal');},registrationFailed:()=>seen.push('unknown')}),async()=>{seen.push('close');});
  assert.deepEqual(seen,expected);
 }
});
test('automatic failure closes while preserving the operation error; manual row start stays open',async()=>{
 for(const keepOpen of [false,true]){
  let closed=0;
  await assert.rejects(runAccountTask(async()=>{throw new Error('registration uncertain');},async()=>{closed++;},keepOpen),/registration uncertain/);
  assert.equal(closed,keepOpen?0:1);
  assert.equal(await runAccountTask(async()=>'complete',async()=>{closed++;},keepOpen),'complete');
  assert.equal(closed,keepOpen?0:2);
 }
});
test('a cleanup failure cannot erase the original task failure',async()=>{
 await assert.rejects(runAccountTask(async()=>{throw new Error('original failure');},async()=>{throw new Error('close failure');}),error=>error instanceof AggregateError&&error.errors.length===2&&/original failure/.test(error.message)&&/close failure/.test(error.message));
});
test('close verifies only the exact bound profile and is idempotent when already closed',async()=>{
 let pid=12,closed=[];
 const api={pids:async id=>{assert.equal(id,'bound-profile');return pid;},close:async id=>{closed.push(id);pid=null;}};
 await closeAccountWindow(api,'bound-profile',async()=>{});
 await closeAccountWindow(api,'bound-profile',async()=>{});
 assert.deepEqual(closed,['bound-profile']);
});
test('close retries a failed API operation and rejects acknowledgements with a live process',async()=>{
 let attempts=0,pid=12;
 await closeAccountWindow({pids:async()=>pid,close:async()=>{if(++attempts===1)throw new Error('temporary API failure');pid=null;}},'bound-profile',async()=>{});
 assert.equal(attempts,2);
 attempts=0;
 await assert.rejects(closeAccountWindow({pids:async()=>12,close:async()=>{attempts++;}},'bound-profile',async()=>{}),/进程仍存在/);
 assert.equal(attempts,2);
});

test('rate limited PID read waits before retry and cannot claim an unobserved close',async()=>{
 const waits=[];let reads=0,closes=0,pid=12;
 await closeAccountWindow({pids:async()=>{if(++reads===1)throw new Error('HTTP 429');return pid;},close:async()=>{closes++;pid=null;}},'bound-profile',async ms=>{waits.push(ms);});
 assert.equal(closes,1);assert.equal(reads,3);assert.equal(waits[0],1000);
 assert.ok(waits.slice(1).every(ms=>ms>=300));
});
