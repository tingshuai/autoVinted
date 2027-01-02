// Use a disposable PostgreSQL instance, never an application database.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createControlService} from '../src/control/service.mjs';

const databaseUrl = new URL(process.env.WDA_TEST_DATABASE_URL);
assert.equal(databaseUrl.hostname,'127.0.0.1');
assert.equal(databaseUrl.pathname,'/autovinted_wda_fixture');
const {Pool} = createRequire(process.env.WDA_TEST_PG_PACKAGE ?? import.meta.url)('pg');
const pool = new Pool({connectionString:databaseUrl.href});
const owner = {user_id:randomUUID(),scopes:['autovinted:read','autovinted:control']};
const outsider = {...owner,user_id:randomUUID()};
const bound = {deviceId:randomUUID(),instanceId:randomUUID()};
const udid = '00008030-1111222233334444';
const otherPhone = '00008030-5555666677778888';
const taskId = randomUUID();
const itemId = randomUUID();
const planId = randomUUID();
const batchId = randomUUID();
const packageInfo = {teamId:'TESTTEAM01',buildId:'20270102T010203123456Z-abcd0123',expiresAt:'2027-01-07T14:00:00Z'};

try {
  await pool.query(`CREATE TABLE online_auth_users(id uuid PRIMARY KEY);
    CREATE TABLE desktop_ios_jobs(id uuid PRIMARY KEY,udid text NOT NULL,status text NOT NULL)`);
  for (const name of ['016_remote_control.sql','019_remote_wda.sql']) {
    await pool.query(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));
  }
  await pool.query('INSERT INTO online_auth_users VALUES($1),($2)',[owner.user_id,outsider.user_id]);
  const service = createControlService({authPool:pool,businessPool:pool});
  await service.executor(owner,'register', {
    ...bound, name:'maintenance fixture', version:'0.1.21', enabled:true,
    capabilities:{wda:{version:1,phones:[
      {udid,connected:true,ready:true,available:{...packageInfo,secret:'never expose'}},
      {udid:otherPhone,connected:true,ready:true},
    ]}},
  });
  const snapshot = await service.invoke(owner,'get_wda_status',bound);
  assert.equal(snapshot.wda.phones[0].installed,null);
  assert.equal(snapshot.wda.phones[0].available.buildId,packageInfo.buildId);
  assert.doesNotMatch(JSON.stringify(snapshot),/never expose/);
  await assert.rejects(service.invoke(outsider,'get_wda_status',bound),{code:'EXECUTOR_NOT_FOUND'});
  await assert.rejects(service.invoke({...owner,scopes:['autovinted:read']},'install_wda',bound),{code:'INSUFFICIENT_SCOPE'});
  await pool.query(`INSERT INTO online_auth_control_plans(id,user_id,device_id,country_code,route,concurrency,account_ids,expires_at)
    VALUES($1,$2,$3,'GB','ios',2,'["197"]',now())`,[planId,owner.user_id,bound.deviceId]);
  await pool.query(`INSERT INTO online_auth_control_batches(id,plan_id,user_id,device_id,country_code,route,concurrency)
    VALUES($1,$2,$3,$4,'GB','ios',2)`,[batchId,planId,owner.user_id,bound.deviceId]);
  await pool.query(`INSERT INTO online_auth_control_items(id,batch_id,country_code,account_id,task_id,position,state)
    VALUES($1,$2,'GB',197,$3,1,'finished')`,[itemId,batchId,taskId]);
  await pool.query("INSERT INTO desktop_ios_jobs VALUES($1,$2,'running')",[taskId,udid]);
  const args = {requestId:randomUUID(),deviceId:bound.deviceId,udid,itemId};
  await assert.rejects(service.invoke(owner,'install_wda',args),{code:'WDA_CLEANUP_NOT_ELIGIBLE'});
  await pool.query("UPDATE desktop_ios_jobs SET status='failed' WHERE id=$1",[taskId]);
  await assert.rejects(service.invoke(owner,'install_wda',{...args,udid:otherPhone}),{code:'WDA_CLEANUP_NOT_ELIGIBLE'});
  const submissions = await Promise.all([
    service.invoke(owner,'install_wda',args),
    service.invoke(owner,'install_wda',args),
  ]);
  assert.deepEqual(submissions[0],submissions[1]);
  assert.equal(submissions[0].state,'queued');
  await assert.rejects(service.invoke(owner,'recover_ios_cleanup',{...args,requestId:randomUUID()}),{code:'WDA_DEVICE_BUSY'});
  await assert.rejects(service.executor(owner,'wdaclaim',{...bound,instanceId:randomUUID()}),{code:'EXECUTOR_INSTANCE_CHANGED'});
  const claim=await service.executor(owner,'wdaclaim',bound);
  assert.deepEqual(claim.job,{requestId:args.requestId,udid,action:'install',cleanupTaskId:taskId});
  assert.deepEqual(await service.executor(owner,'wdaclaim',bound),claim);
  await assert.rejects(service.executor(owner,'wdafinish',{...bound,requestId:args.requestId,result:{code:'updated'}}),{code:'WDA_INVALID_RESULT'});
  const finish={...bound,requestId:args.requestId,
    result:{...packageInfo,code:'verified_cleanup_pending',verifiedAt:'2027-01-02T14:00:00Z',secret:'must be removed'}};
  assert.deepEqual(await service.executor(owner,'wdafinish',finish),{accepted:true});
  assert.deepEqual(await service.executor(owner,'wdafinish',finish),{accepted:true});
  await assert.rejects(service.executor(owner,'wdafinish',{...finish,result:{code:'cleanup_released'}}),{code:'WDA_RECEIPT_CONFLICT'});
  const completed=await service.invoke(owner,'get_wda_maintenance',args);
  assert.equal(completed.state,'finished');
  assert.equal(completed.result.code,'verified_cleanup_pending');
  assert.doesNotMatch(JSON.stringify(completed),/must be removed/);
  assert.equal((await pool.query('SELECT status FROM desktop_ios_jobs WHERE id=$1',[taskId])).rows[0].status,'failed');
  assert.equal((await pool.query('SELECT status FROM online_auth_control_batches WHERE id=$1',[batchId])).rows[0].status,'dispatching');
  const cleanup=await service.invoke(owner,'recover_ios_cleanup',{...args,requestId:randomUUID()});
  assert.equal(cleanup.state,'queued');
  console.log('PASS: WDA owner checks, exact phone and original task, deduplication, instance fencing, and independent cleanup status.');
} finally {
  await pool.end();
}
