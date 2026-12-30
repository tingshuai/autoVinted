import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { beginRegistrationTask, registrationTaskContext, finishRegistrationTask, cleanRetiredWindows, recoverRegistrationTasks } from '../dist-electron/registration-tasks.js';
import { claimIosJob, finishIosJob } from '../dist-electron/ios-jobs.js';
import { IosAccountBridge } from '../dist-electron/ios-account-bridge.js';
import { reserveNetworkPair, saveNetworkPairs, networkPairKey, networkResourceKeys } from '../dist-electron/network-config.js';

const config={host:'127.0.0.1',port:54329,user:'autovinted'};
const name='unified_start_'+randomUUID().replaceAll('-','');
const dir=await mkdtemp('D:/CodexData/CodexDownloads/vinted-test-evidence/unified-pg-');
const admin=new pg.Client({...config,database:'postgres'});
let db,app,created=false,roleCreated=false;
const role='fixture_registration_'+randomUUID().replaceAll('-','');
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,{value:v}]));
const emit=(action,evidence={})=>console.log('EVIDENCE '+JSON.stringify({action,...evidence}));
async function claim(account,route='bit',device='desktop-new',id=randomUUID()) {
  const c=await db.connect();try{await c.query('BEGIN');const a=await beginRegistrationTask(c,'GB',account,route,device,id);await c.query('COMMIT');return a;}
  catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function patch(account,task,values) {
  const c=await db.connect();try{await c.query('BEGIN');await registrationTaskContext(c,'GB',account,task);
    await c.query('UPDATE email_accounts SET fields=fields || $2::jsonb WHERE id=$1',[account,fields(values)]);await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
try{
  await admin.connect();await admin.query('CREATE DATABASE '+name);created=true;db=new pg.Pool({...config,database:name});
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+path.join(dir,'desktop'),'.'],env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:name,AUTOVINTED_ACCEPTANCE_MODE:'1'}});
  const page=await app.firstWindow();await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));await app.close();app=null;
  const migration=await readFile(new URL('../../online_service/migrations/014_registration_tasks.sql',import.meta.url),'utf8');
  await db.query(migration); // repeated application must preserve data and guard behaviour
  const batch=(await db.query("INSERT INTO email_imports(filename,country_code) VALUES('unified-fixture.txt','GB') RETURNING id")).rows[0].id;
  async function account(label,extra={},route=null,window=null,device=null,udid=null) {
    return (await db.query(`INSERT INTO email_accounts(import_id,email,country_code,fields,registration_route,bitbrowser_window_id,bitbrowser_device_id,ios_device_udid)
      VALUES($1,$2,'GB',$3,$4,$5,$6,$7) RETURNING id`,[batch,label+'@example.invalid',fields({shop_status:'注册失败',registration_failure_kind:'pre-submission',...extra}),route,window,device,udid])).rows[0].id;
  }
  const pairs=await saveNetworkPairs(db,'GB',[{refreshUrl:'https://fixture.invalid/a',socks5:'127.0.0.1:11001',intervalMinutes:1},
    {refreshUrl:'https://fixture.invalid/b',socks5:'127.0.0.1:11002',intervalMinutes:1}]);
  const a=await account('foreign',{},'bit','old-window','desktop-old');
  await db.query(`INSERT INTO desktop_network_windows(pair_key,country_code,account_id,window_id,run_token,owner_pid,keep_open,device_id,resource_keys)
    VALUES($1,'GB',$2,'old-window',$3,0,true,'desktop-old',$4)`,[networkPairKey(pairs[0]),a,randomUUID(),networkResourceKeys(pairs[0])]);
  const first=await claim(a);assert.equal(first.bitbrowser_window_id,null);
  assert.equal((await db.query('SELECT retired FROM desktop_network_windows WHERE account_id=$1',[a])).rows[0].retired,true);
  const lease=await reserveNetworkPair(db,'GB',a,undefined,first.registration_task_id,false,undefined,undefined,'desktop-new');
  assert.equal(lease.key,networkPairKey(pairs[1]));
  await patch(a,first.registration_task_id,{shop_status:'注册失败',registration_failure_kind:'pre-submission'});
  await finishRegistrationTask(db,first.registration_task_id,'failed','fixture pre-submit');
  await db.query('UPDATE desktop_network_windows SET owner_pid=0 WHERE run_token=$1',[first.registration_task_id]);
  emit('Foreign failed window is detached without waiting; its network remains reserved',{account:a});

  // Retired cleanup failure is independent; the new task and account remain usable.
  let closed=[];
  await cleanRetiredWindows(db,'desktop-old',{close:async()=>{throw new Error('offline')},pids:async()=>false,delete:async()=>{}});
  assert.equal((await db.query('SELECT status FROM desktop_retired_windows')).rows[0].status,'pending');
  await cleanRetiredWindows(db,'desktop-old',{close:async id=>closed.push(id),pids:async()=>false,delete:async()=>{}});
  assert.deepEqual(closed,['old-window']);assert.equal((await db.query('SELECT bitbrowser_window_id FROM email_accounts WHERE id=$1',[a])).rows[0].bitbrowser_window_id,null);
  assert.equal((await db.query('SELECT count(*)::int n FROM desktop_network_windows WHERE account_id=$1',[a])).rows[0].n,1);
  emit('Offline cleanup retries and releases only the retired lease');

  // Opposite routes contend on a single global account claim.
  const b=await account('race');const c1=await db.connect(),c2=await db.connect();
  let task;
  try {
    await c1.query('BEGIN');await c2.query('BEGIN');task=await beginRegistrationTask(c1,'GB',b,'bit','one',randomUUID());
    const race=assert.rejects(beginRegistrationTask(c2,'GB',b,'ios','two',randomUUID()),/已有任务/);
    await c1.query('COMMIT');await race;await c2.query('ROLLBACK');
  }finally{c1.release();c2.release();}
  await patch(b,task.registration_task_id,{shop_status:'注册失败',registration_failure_kind:'pre-submission'});
  await finishRegistrationTask(db,task.registration_task_id,'failed');
  const next=await claim(b,'ios');
  await assert.rejects(patch(b,task.registration_task_id,{shop_status:'正常'}),/任务已变化/);
  await assert.rejects(db.query("UPDATE email_accounts SET fields=fields || '{\"shop_status\":{\"value\":\"正常\"}}' WHERE id=$1",[b]),/旧任务写回/);
  assert.equal(next.registration_route,'ios');
  await patch(b,next.registration_task_id,{shop_status:'注册失败',registration_failure_kind:'pre-submission'});await finishRegistrationTask(db,next.registration_task_id,'failed');
  emit('Concurrent cross-route start has one winner; stale and old-client writes are rejected');

  const phone='00008030-0000000000000001';
  // Release only the known fixture's current lease so the iOS allocator can choose it.
  await db.query('DELETE FROM desktop_network_windows WHERE run_token=$1',[first.registration_task_id]);
  const ios=await claimIosJob(db,'GB',phone,'new-desktop',randomUUID(),a);
  assert.equal((await db.query('SELECT registration_task_id FROM email_accounts WHERE id=$1',[a])).rows[0].registration_task_id,ios.id);
  await patch(a,ios.id,{shop_status:'注册失败',registration_failure_kind:'pre-submission'});
  await finishIosJob(db,ios,'failed');await finishRegistrationTask(db,ios.id,'failed');
  const back=await claim(a,'bit');assert.equal(back.registration_route,'bit');assert.equal(back.ios_device_udid,null);
  assert.equal((await db.query('SELECT network_state FROM desktop_ios_jobs WHERE id=$1',[ios.id])).rows[0].network_state,'held');
  const otherLease=await reserveNetworkPair(db,'GB',a,undefined,back.registration_task_id,false,undefined,undefined,'desktop-new');
  assert.notEqual(otherLease.key,ios.pairKey);
  emit('Actual iOS allocator and Bit allocator switch both ways; old phone lease remains isolated');

  for(const [label,extra] of [['accepted',{registration_confirmed:'true'}],['pending',{shop_status:'待验证邮箱'}],['uncertain',{registration_submitted_at:'2026-12-30T08:00:00Z'}]]){
    const id=await account(label,extra);await assert.rejects(claim(id),/已确认注册|待复核/);
  }
  const acceptedTask=await claim(b,'bit');
  await patch(b,acceptedTask.registration_task_id,{registration_confirmed:'true',shop_status:'待验证邮箱'});
  await assert.rejects(patch(b,acceptedTask.registration_task_id,{registration_confirmed:'false'}),/不能清除/);
  emit('Confirmed and uncertain accounts cannot resubmit; accepted fact is immutable');

  const pre=await account('crashed-before'),post=await account('crashed-after'),between=await account('crashed-during-click');
  const preTask=await claim(pre),postTask=await claim(post),betweenTask=await claim(between);
  await patch(between,betweenTask.registration_task_id,{registration_attempt:new Date().toISOString(),shop_status:'待复核'});
  await patch(post,postTask.registration_task_id,{registration_submitted_at:new Date().toISOString(),shop_status:'未知'});
  await recoverRegistrationTasks(db,'desktop-new',()=>true);
  assert.equal((await db.query('SELECT status FROM desktop_registration_tasks WHERE id=$1',[preTask.registration_task_id])).rows[0].status,'running');
  await recoverRegistrationTasks(db,'desktop-new',()=>false);
  assert.equal((await db.query("SELECT fields->'shop_status'->>'value' s FROM email_accounts WHERE id=$1",[pre])).rows[0].s,'注册失败');
  assert.equal((await db.query("SELECT fields->'shop_status'->>'value' s FROM email_accounts WHERE id=$1",[post])).rows[0].s,'未知');
  await claim(pre);await assert.rejects(claim(post),/待复核/);await assert.rejects(claim(between),/待复核/);
  emit('Restart checks actual process state; before-submit failure retries and submitted interruption stays in review');

  // Cleanup must never touch a window that is currently bound, even if a bad
  // historical cleanup entry names it.
  const guarded=await account('cleanup-guard',{},'bit','current-window','desktop-old');
  await db.query(`INSERT INTO desktop_retired_windows(country_code,account_id,device_id,window_id)
    VALUES('GB',$1,'desktop-old','current-window')`,[guarded]);
  const before=closed.length;
  await cleanRetiredWindows(db,'desktop-old',{close:async id=>closed.push(id),pids:async()=>false,delete:async()=>{}});
  assert.equal(closed.length,before);
  assert.equal((await db.query("SELECT status FROM desktop_retired_windows WHERE window_id='current-window'")).rows[0].status,'pending');
  emit('A currently bound window is never cleaned from a stale cleanup entry');

  await saveNetworkPairs(db,'GB',[...pairs,{refreshUrl:'https://fixture.invalid/c',socks5:'127.0.0.1:11003',intervalMinutes:1}]);
  const bridgeAccount=await account('bridge-ios');
  const bridgeJob=await claimIosJob(db,'GB','00008030-0000000000000002','bridge-desktop',randomUUID(),bridgeAccount);
  const bridge=new IosAccountBridge(db,bridgeJob,{xinlanRequest:async()=>({id:randomUUID(),profileId:randomUUID(),ready:true})});
  await bridge.request('attempt',{});await bridge.request('submission',{});await bridge.request('accepted',{username:'fixture-accepted-shop'});
  const accepted=(await db.query('SELECT fields FROM email_accounts WHERE id=$1',[bridgeAccount])).rows[0].fields;
  assert.equal(accepted.registration_confirmed.value,'true');assert.equal(accepted.shop_status.value,'待验证邮箱');
  await assert.rejects(bridge.request('attempt',{}),/注册资格|提交尝试/);
  await finishIosJob(db,bridgeJob,'passed');await finishRegistrationTask(db,bridgeJob.id,'passed');
  emit('Actual iOS account bridge persists attempt, submission and acceptance through fenced PostgreSQL transactions (fixture service)');

  // Exercise the new tables and transaction-local context with a non-owner,
  // DML-only role, as used by the production HTTPS SQL transport.
  await admin.query('CREATE ROLE '+role);roleCreated=true;
  await db.query('GRANT USAGE ON SCHEMA public TO '+role);
  await db.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO '+role);
  await db.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO '+role);
  const restrictedAccount=await account('restricted-role');
  const restricted=await db.connect();
  try {
    await restricted.query('SET ROLE '+role);await restricted.query('BEGIN');
    await beginRegistrationTask(restricted,'GB',restrictedAccount,'bit','restricted-desktop',randomUUID());
    await restricted.query('COMMIT');
    assert.equal((await restricted.query('SELECT rolsuper,rolcreatedb FROM pg_roles WHERE rolname=current_user')).rows[0].rolsuper,false);
    await assert.rejects(restricted.query('CREATE TABLE fixture_forbidden(x integer)'),/permission denied/);
  }finally{await restricted.query('RESET ROLE');restricted.release();}
  emit('Restricted DML-only runtime role can execute the unified flow and still cannot create tables');

  const snapshots=(await db.query('SELECT count(*)::int n FROM desktop_registration_tasks WHERE snapshot IS NOT NULL')).rows[0].n;
  assert.ok(snapshots>=9);
  await db.query(migration);assert.equal((await db.query('SELECT count(*)::int n FROM desktop_registration_tasks')).rows[0].n,snapshots);
  emit('Migration is repeatable and preserves independent attempt snapshots',{snapshots});
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+path.join(dir,'desktop'),'.'],env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:name,AUTOVINTED_ACCEPTANCE_MODE:'1'}});
  const restarted=await app.firstWindow();
  const readback=await restarted.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  assert.equal(readback.emails.find(row=>row.id===String(bridgeAccount))?.fields.registration_confirmed.value,'true');
  assert.ok((await db.query("SELECT pg_get_functiondef('desktop_guard_account_route()'::regprocedure) definition")).rows[0].definition.includes('autovinted.registration_task'));
  assert.equal((await db.query('SELECT count(*)::int n FROM desktop_registration_tasks')).rows[0].n,snapshots);
  emit('Actual desktop restart reads persisted registration facts and does not downgrade the task guard');
  console.log('PASS unified registration PostgreSQL and actual route allocators');
}catch(error){console.error(error);throw error;}
finally{if(app)await app.close();if(db)await db.end();if(created)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');if(roleCreated)await admin.query('DROP ROLE '+role);await admin.end();}
