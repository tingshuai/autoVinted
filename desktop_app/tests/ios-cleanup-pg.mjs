// Run only against a restored, isolated PostgreSQL acceptance database.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {claimCleanup,cleanupDatabase,renewCleanup,finishCleanup} from '../dist-electron/ios-cleanup.js';
const name=process.env.IOS_CLEANUP_TEST_DB;
assert.match(name??'',/^autovinted_cleanup_test_[a-z0-9_]+$/);
const {Pool}=createRequire(process.env.IOS_CLEANUP_PG_PACKAGE||'/opt/autovinted-online/package.json')('pg');
const db=new Pool({host:'/var/run/postgresql',user:'postgres',database:name});
try{
  const {rows:[old]}=await db.query('SELECT * FROM desktop_ios_jobs WHERE account_id=314 ORDER BY created_at DESC LIMIT 1');
  assert.ok(old&&old.status!=='running'&&old.network_state!=='released');
  const claims=await Promise.all([claimCleanup(db,old.id,old.udid,'test-a','test-instance-a'),claimCleanup(db,old.id,old.udid,'test-b','test-instance-b')]);
  assert.equal(claims.filter(Boolean).length,1,'Only one cleanup owner may be admitted');
  const first=claims.find(Boolean),scoped=cleanupDatabase(db,first);
  await assert.rejects(db.query("UPDATE desktop_ios_jobs SET network_state='released' WHERE id=$1",[old.id]),/stale client/);
  assert.equal(await claimCleanup(db,old.id,old.udid,'test-c','test-instance-c',true),null,'Manual retry cannot steal a live claim');
  await renewCleanup(scoped);
  await assert.rejects(finishCleanup(scoped,old.id,true,'missing evidence'),/清理证据/);
  await finishCleanup(scoped,old.id,false,'fixture failure');
  assert.equal(await claimCleanup(db,old.id,old.udid,'test-d','test-instance-d'),null,'Backoff persists');
  assert.equal(await claimCleanup(db,old.id,old.udid,'test-d','test-instance-d',true,old.cleanup_attempts),null,
    'A click on the previous attempt cannot bypass the new backoff');
  const second=await claimCleanup(db,old.id,old.udid,'test-d','test-instance-d',true,old.cleanup_attempts+1);
  assert.ok(second&&second.token!==first.token);
  await assert.rejects(renewCleanup(scoped),/清理权限/);
  const current=cleanupDatabase(db,second);
  await current.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('network_cleanup',
    jsonb_build_object('disconnected',true,'cleanupToken',$2::text,'runId','fixture')) WHERE id=$1`,[old.id,second.token]);
  await finishCleanup(current,old.id,true,'fixture verified');
  const {rows:[saved]}=await db.query('SELECT status,network_state,owner_device_id FROM desktop_ios_jobs WHERE id=$1',[old.id]);
  assert.equal(saved.network_state,'released');assert.equal(saved.status,old.status);assert.equal(saved.owner_device_id,old.owner_device_id);
  const {rows:[history]}=await db.query("SELECT evidence->'cleanup_history' AS items FROM desktop_ios_jobs WHERE id=$1",[old.id]);
  assert.equal(history.items.length,2);
  assert.equal(history.items[0].recorderRunId,old.recorder_runs['network-cleanup']);
  await assert.rejects(renewCleanup(current),/清理权限/);
  await assert.rejects(db.query("UPDATE desktop_ios_jobs SET network_state='blocked' WHERE id=$1",[old.id]),/stale client/);
  console.log('PASS exclusive cleanup, live ownership, stale writers, evidence requirement, persisted backoff, transfer fencing, release and original registration preservation');
}finally{await db.end();}
