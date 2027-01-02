import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile, mkdtemp, rm, rmdir} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const source = await readFile(new URL('../src-electron/executor-client.ts',import.meta.url),'utf8');
const compiled = stripTypeScriptTypes(source,{mode:'transform'});
const {ExecutorClient} = await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const job = {requestId:'maintenance-id',udid:'00008030-1111222233334444',action:'install',cleanupTaskId:null};

test('lost receipt reply does not repeat the install or block normal dispatch',async () => {
  const directory = await mkdtemp(path.join(process.env.WDA_TEST_TEMP ?? os.tmpdir(),'wda-executor-'));
  const events = new EventTarget();
  let claims=0, finishes=0, installs=0, statusReads=0;
  let endInstall;
  const install = new Promise(resolve => { endInstall=resolve; });
  const client = new ExecutorClient({
    directory,deviceId:'test-device',name:'test',version:'0.1.21', paused:()=>false,
    snapshot:async()=>({}), prepare:async()=>true, execute:async()=>{},
    taskExists:async()=>false,
    maintainWda:async current=>{
      assert.deepEqual(current,job);
      installs++;
      events.dispatchEvent(new Event('install'));
      return install;
    },
    pool:{
      authenticated:true,
      controlRequest:async (action,body)=>{
        if (action==='register'||action==='heartbeat') return {wdaMaintenance:true};
        if (action==='wdaclaim') return {job:++claims===1?job:null};
        if (action==='status') { statusReads++; return {items:[]}; }
        if (action==='claim') return {items:[]};
        if (action==='wdafinish') {
          assert.equal(body.requestId,job.requestId);
          assert.deepEqual(body.result,{code:'package_unavailable'});
          if (++finishes===1) throw new Error('response lost');
          return {accepted:true};
        }
        throw new Error('Unexpected request '+action);
      },
    },
  });
  try {
    const installing=once(events,'install');
    await client.setEnabled(true);
    await installing;
    assert.equal(statusReads,1);
    await client.tick();
    assert.equal(statusReads,2);
    assert.equal(installs,1);
    endInstall({code:'package_unavailable'});
    await client.wdaPoll;
    await client.tick();
    await client.wdaPoll;
    assert.equal(finishes,2);
    assert.equal(installs,1);
    assert.equal(claims,1);
  } finally {
    endInstall({code:'package_unavailable'});
    await client.stop();
    await rm(path.join(directory,'remote-executor.json'),{force:true});
    await rmdir(directory);
  }
});
