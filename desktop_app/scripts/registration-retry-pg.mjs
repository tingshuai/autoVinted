import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import pg from 'pg';

const options={host:'127.0.0.1',port:Number(process.env.AUTOVINTED_TEST_DB_PORT||54329),user:'autovinted'};
const database='retry_fixture_'+randomUUID().replaceAll('-','');
const businessRole='retry_business_'+randomUUID().replaceAll('-','');
const admin=new pg.Client({...options,database:'postgres'});
const pool=new pg.Pool({...options,database,max:4,options:'-c statement_timeout=5000'});
const read=name=>readFile(new URL(`../../online_service/migrations/${name}`,import.meta.url),'utf8');
const compiled=process.env.AUTOVINTED_RETRY_COMPILED;
if (!compiled) throw new Error('Set AUTOVINTED_RETRY_COMPILED to the isolated compiled Electron directory');
const {prepareRegistrationAttempt}=await import(pathToFileURL(path.join(compiled,'registration-attempt.js')).href);
const {retireFailedBitAttempt}=await import(pathToFileURL(path.join(compiled,'failed-bit-retry.js')).href);
const submitted='2026-12-29T16:47:50.801Z';
const pack=object=>Object.fromEntries(Object.entries(object).map(([k,v])=>[k,{value:v}]));
const refused=pack({shop_status:'未注册',registration_submitted_at:submitted,registration_attempt:'candidate',
  registration_unregistered_confirmed:'true',registration_rejected:'session-blocked-http-403',
  registration_response_status:'403',registration_response_path:'/web/api/auth/email-register',
  registration_cleanup_submission_at:submitted,registration_cleanup_state:'deleted'});
await admin.connect();
let created=false,roleCreated=false;
try {
  await admin.query('CREATE DATABASE '+database); created=true;
  await admin.query('CREATE ROLE '+businessRole+' NOLOGIN');roleCreated=true;
  await pool.query(`CREATE TABLE countries(code text PRIMARY KEY);
    INSERT INTO countries VALUES('GB');
    CREATE TABLE email_accounts(country_code text NOT NULL DEFAULT 'GB',id bigint PRIMARY KEY,fields jsonb NOT NULL,enabled boolean NOT NULL DEFAULT true,
      registration_network_pair_key text,bitbrowser_window_id text,bitbrowser_window_seq text,bitbrowser_device_id text);
    CREATE TABLE desktop_network_windows(country_code text,account_id bigint,window_id text,device_id text,
      run_token uuid,owner_pid integer,retain_until timestamptz);
    CREATE TABLE desktop_ios_jobs(country_code text,account_id bigint,status text,network_state text);`);
  await pool.query(await read('006_account_routes.sql'));
  await pool.query(await read('010_unregistered_window_cleanup.sql'));
  await pool.query(await read('012_registration_retry.sql'));
  const insert=async(id,fields,route='bit')=>pool.query(
    'INSERT INTO email_accounts(id,fields,registration_route) VALUES($1,$2,$3)',[id,JSON.stringify(fields),route]);
  const switchRoute=id=>pool.query("UPDATE email_accounts SET registration_route='ios' WHERE id=$1",[id]);
  await insert(1,refused);
  await switchRoute(1);
  assert.equal((await pool.query('SELECT registration_route FROM email_accounts WHERE id=1')).rows[0].registration_route,'ios');
  await insert(2,{...refused,registration_confirmed:{value:'true'}});
  await assert.rejects(switchRoute(2),/不能更改注册路线/);
  await insert(3,{...refused,registration_cleanup_submission_at:{value:'other'}});
  await assert.rejects(switchRoute(3),/不能更改注册路线/);
  await insert(4,{...refused,registration_cleanup_state:{value:'failed'}});
  await assert.rejects(switchRoute(4),/不能更改注册路线/);
  await insert(5,refused);
  await pool.query("INSERT INTO desktop_network_windows(country_code,account_id) VALUES('GB',5)");
  await assert.rejects(switchRoute(5),/不能更改注册路线/);
  await insert(6,refused);
  await pool.query("INSERT INTO desktop_ios_jobs VALUES('GB',6,'failed','blocked')");
  await assert.rejects(switchRoute(6),/不能更改注册路线/);
  await insert(7,pack({shop_status:'注册失败',registration_failure_kind:'pre-submission'}));
  await switchRoute(7);
  await insert(8,pack({shop_status:'未注册',registration_submitted_at:submitted}));
  await assert.rejects(switchRoute(8),/不能更改注册路线/);
  await insert(9,refused);
  await pool.query("UPDATE email_accounts SET bitbrowser_window_id='fixture-window',bitbrowser_device_id='fixture' WHERE id=9");
  await assert.rejects(switchRoute(9),/不能更改注册路线/);
  await insert(14,pack({shop_status:'注册失败'}));
  await assert.rejects(switchRoute(14),/不能更改注册路线/);
  const before=(await pool.query('SELECT fields FROM email_accounts WHERE id=1')).rows[0].fields;
  assert.deepEqual(before,refused,'route change itself preserves previous evidence');
  await insert(10,refused);
  const first=await pool.connect();
  try {
    await first.query('BEGIN');
    const started=await prepareRegistrationAttempt(first,'GB',10,'ios',true);
    assert.equal(started.archived,true);
    assert.equal(started.fields.registration_submitted_at,undefined);
    assert.equal(started.fields.registration_retry_manual_only.value,'true');
    const history=await first.query('SELECT registration_route,snapshot FROM desktop_registration_attempt_history WHERE account_id=10');
    assert.equal(history.rows.length,1);
    assert.equal(history.rows[0].registration_route,'bit');
    assert.equal(history.rows[0].snapshot.registration_submitted_at.value,submitted);
    assert.equal(history.rows[0].snapshot.registration_attempt.value,'candidate');
    await first.query('ROLLBACK');
  } finally {first.release();}
  assert.deepEqual((await pool.query('SELECT fields,registration_route FROM email_accounts WHERE id=10')).rows[0],
    {fields:refused,registration_route:'bit'},'failed allocation rolls back archive and route');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM desktop_registration_attempt_history WHERE account_id=10')).rows[0].n,0);

  const a=await pool.connect(),b=await pool.connect();
  try {
    await a.query('BEGIN');
    await prepareRegistrationAttempt(a,'GB',10,'ios',true);
    await a.query("INSERT INTO desktop_ios_jobs VALUES('GB',10,'running','held')");
    await b.query('BEGIN');
    const competing=assert.rejects(prepareRegistrationAttempt(b,'GB',10,'bit',true),/占用/);
    let blocked=false;
    for(let i=0;i<100&&!blocked;i++) {
      blocked=(await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[b.processID])).rows[0]?.wait_event_type==='Lock';
      if(!blocked) await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.ok(blocked,'competing route waits on the shared allocation lock');
    await a.query('COMMIT');
    await competing;
    await b.query('ROLLBACK');
  } finally {await a.query('ROLLBACK').catch(()=>{});await b.query('ROLLBACK').catch(()=>{});a.release();b.release();}
  const committed=(await pool.query('SELECT fields,registration_route FROM email_accounts WHERE id=10')).rows[0];
  assert.equal(committed.registration_route,'ios');
  assert.equal(committed.fields.registration_submitted_at,undefined);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM desktop_registration_attempt_history WHERE account_id=10')).rows[0].n,1);
  await insert(11,refused);
  const noRetry=await pool.connect();
  try {await noRetry.query('BEGIN');await assert.rejects(prepareRegistrationAttempt(noRetry,'GB',11,'bit',false),/不明|核实/);await noRetry.query('ROLLBACK');}
  finally {noRetry.release();}
  const form=pack({shop_status:'注册失败',registration_submitted_at:submitted,registration_attempt:'candidate',
    registration_failure_kind:'form-rejected',registration_rejected:'form-error',registration_response_status:'422',
    registration_response_path:'/web/api/auth/email-register'});
  await insert(12,form);
  await pool.query("UPDATE email_accounts SET bitbrowser_window_id='fixture-window',bitbrowser_window_seq='42',bitbrowser_device_id='fixture' WHERE id=12");
  await assert.rejects(pool.query("UPDATE email_accounts SET registration_route='ios',bitbrowser_window_id=NULL,bitbrowser_window_seq=NULL,bitbrowser_device_id=NULL WHERE id=12"),/不能更改注册路线/);
  let closes=0;
  const api={pids:async()=>null,close:async()=>{closes++;},post:async()=>({data:{}})};
  const detached=await retireFailedBitAttempt(pool,api,'GB',12,'fixture','ios',()=>false,()=>false);
  assert.equal(detached.windowId,'fixture-window');assert.equal(closes,0);
  const retired=(await pool.query('SELECT fields,registration_route,bitbrowser_window_id FROM email_accounts WHERE id=12')).rows[0];
  assert.equal(retired.registration_route,'ios');assert.equal(retired.bitbrowser_window_id,null);
  assert.equal(retired.fields.shop_status.value,'未注册');assert.equal(retired.fields.registration_submitted_at,undefined);
  assert.equal(retired.fields.registration_retry_manual_only.value,'true');
  const archived=(await pool.query('SELECT snapshot FROM desktop_registration_attempt_history WHERE id=$1',[detached.archiveId])).rows[0].snapshot;
  assert.equal(archived.previous_window_id.value,'fixture-window');assert.equal(archived.registration_submitted_at.value,submitted);
  await pool.query(`GRANT USAGE ON SCHEMA public TO ${businessRole}`);
  await pool.query(`GRANT SELECT,DELETE ON email_accounts TO ${businessRole}`);
  await pool.query(`GRANT SELECT,INSERT ON desktop_registration_attempt_history TO ${businessRole}`);
  const restricted=await pool.connect();
  try {await restricted.query('SET ROLE '+businessRole);await restricted.query('DELETE FROM email_accounts WHERE id=12');}
  finally {await restricted.query('RESET ROLE');restricted.release();}
  const retained=(await pool.query('SELECT account_id,original_account_id,snapshot FROM desktop_registration_attempt_history WHERE id=$1',[detached.archiveId])).rows[0];
  assert.equal(retained.account_id,null);assert.equal(String(retained.original_account_id),'12');
  assert.equal(retained.snapshot.previous_window_id.value,'fixture-window');
  await insert(13,form);
  await pool.query("UPDATE email_accounts SET bitbrowser_window_id='unknown-window',bitbrowser_device_id='fixture' WHERE id=13");
  await assert.rejects(retireFailedBitAttempt(pool,{...api,post:async()=>({})},'GB',13,'fixture','ios',()=>false,()=>false),/无法核实/);
  assert.equal((await pool.query('SELECT bitbrowser_window_id FROM email_accounts WHERE id=13')).rows[0].bitbrowser_window_id,'unknown-window');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM desktop_registration_attempt_history WHERE account_id=13')).rows[0].n,0);
  await insert(15,form);
  await pool.query("UPDATE email_accounts SET bitbrowser_window_id='active-window',bitbrowser_device_id='fixture' WHERE id=15");
  const token=randomUUID();
  await pool.query("INSERT INTO desktop_network_windows VALUES('GB',15,'active-window','fixture',$1,0,now()+interval '1 minute')",[token]);
  let alive=true, closeCount=0;
  const runningApi={pids:async()=>alive?123:null,close:async()=>{closeCount++;alive=false;},
    post:async()=>({data:alive?{'active-window':123}:{}})};
  await assert.rejects(retireFailedBitAttempt(pool,runningApi,'GB',15,'fixture','ios',()=>false,()=>false),/保留期/);
  assert.equal(closeCount,0,'retention prevents closing the window');
  assert.equal((await pool.query('SELECT bitbrowser_window_id FROM email_accounts WHERE id=15')).rows[0].bitbrowser_window_id,'active-window');
  await pool.query("UPDATE desktop_network_windows SET retain_until=now()-interval '1 second' WHERE account_id=15");
  await retireFailedBitAttempt(pool,runningApi,'GB',15,'fixture','ios',()=>false,()=>false);
  assert.equal(closeCount,1,'only the failed account window is closed');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM desktop_network_windows WHERE account_id=15')).rows[0].n,0);
  assert.equal((await pool.query('SELECT registration_route FROM email_accounts WHERE id=15')).rows[0].registration_route,'ios');
  console.log('PASS isolated PostgreSQL route protection, archival, rollback, competing routes and failed-window retirement');
} finally {
  await pool.end();
  try {if(created) await admin.query('DROP DATABASE '+database);if(roleCreated)await admin.query('DROP ROLE '+businessRole);} finally {await admin.end();}
}
