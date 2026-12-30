import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import pg from 'pg';

const compiled=process.env.AUTOVINTED_RETRY_COMPILED;
if(!compiled) throw new Error('Set AUTOVINTED_RETRY_COMPILED to the isolated compiled Electron directory');
const load=name=>import(pathToFileURL(path.join(compiled,name+'.js')).href);
const {initializeNetworkConfig,reserveNetworkPair}=await load('network-config');
const {claimIosJob,finishIosJob,releaseIosNetwork}=await load('ios-jobs');
const {saveUncertainIosOutcome}=await load('ios-registration-outcome');
const {classifyRegistrationRetry,canAutomaticallyStartRegistration}=await load('registration-retry');
const {IosAccountBridge}=await load('ios-account-bridge');
const options={host:'127.0.0.1',port:Number(process.env.AUTOVINTED_TEST_DB_PORT||54329),user:'autovinted'};
const name='retry_alloc_'+randomUUID().replaceAll('-',''),admin=new pg.Client({...options,database:'postgres'});
let pool,created=false;
const stamp='2026-12-29T16:47:50.801Z';
const wrap=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,{value:v}]));
const fields=wrap({shop_status:'未注册',shop_email:'fixture@example.invalid',registration_submitted_at:stamp,
  registration_attempt:'candidate',registration_password_attempt:'candidate-password',
  registration_unregistered_confirmed:'true',registration_rejected:'session-blocked-http-403',
  registration_response_status:'403',registration_response_path:'/web/api/auth/email-register',
  registration_cleanup_submission_at:stamp,registration_cleanup_state:'deleted'});
try {
  await admin.connect();await admin.query('CREATE DATABASE '+name);created=true;
  pool=new pg.Pool({...options,database:name,max:6,options:'-c statement_timeout=5000'});
  await pool.query(`CREATE TABLE countries(code text PRIMARY KEY); INSERT INTO countries VALUES('GB');
    CREATE TABLE country_config(country_code text PRIMARY KEY,refresh_url text,socks5 text,network_pairs jsonb);
    CREATE TABLE email_accounts(country_code text NOT NULL DEFAULT 'GB',id bigint PRIMARY KEY,email text,
      fields jsonb NOT NULL,enabled boolean NOT NULL DEFAULT true,registration_network_pair_key text,
      bitbrowser_window_id text,bitbrowser_window_seq text,bitbrowser_device_id text);`);
  await initializeNetworkConfig(pool);
  for(const file of ['006_account_routes.sql','007_ios_jobs.sql','009_ios_network.sql','010_unregistered_window_cleanup.sql','011_network_pair_selection.sql','012_registration_retry.sql'])
    await pool.query(await readFile(new URL('../../online_service/migrations/'+file,import.meta.url),'utf8'));
  const pairs=['a','b'].map(x=>({refreshUrl:`https://${x}.invalid/r`,socks5:`${x}.invalid:1080:user:pass`,intervalMinutes:5}));
  await pool.query('INSERT INTO country_config(country_code,network_pairs) VALUES($1,$2)',['GB',JSON.stringify(pairs)]);
  for(const id of [1,2,3,4]) await pool.query("INSERT INTO email_accounts(id,email,fields,registration_route) VALUES($1,'fixture@example.invalid',$2,'bit')",[id,JSON.stringify(fields)]);
  await assert.rejects(reserveNetworkPair(pool,'GB',1,undefined,randomUUID(),false,undefined,undefined,'fixture',{allowRetry:false}),/不明|核实/);
  assert.equal((await pool.query('SELECT count(*)::int n FROM desktop_registration_attempt_history')).rows[0].n,0);
  const bit=await reserveNetworkPair(pool,'GB',1,undefined,randomUUID(),false,undefined,undefined,'fixture',{allowRetry:true});
  assert.equal(bit.registrationFields.registration_submitted_at,undefined);
  assert.equal((await pool.query('SELECT count(*)::int n FROM desktop_network_windows WHERE account_id=1')).rows[0].n,1);
  const oldBit=(await pool.query('SELECT snapshot FROM desktop_registration_attempt_history WHERE account_id=1')).rows[0].snapshot;
  assert.equal(oldBit.registration_submitted_at.value,stamp);
  assert.equal(oldBit.registration_attempt.value,'candidate');
  const ios=await claimIosJob(pool,'GB','a'.repeat(40),'fixture',randomUUID(),2,true);
  assert.notEqual(ios.pairKey,bit.key);
  const saved=(await pool.query('SELECT fields,registration_route FROM email_accounts WHERE id=2')).rows[0];
  assert.equal(saved.registration_route,'ios');assert.equal(saved.fields.registration_submitted_at,undefined);
  assert.equal((await pool.query('SELECT count(*)::int n FROM desktop_registration_attempt_history WHERE account_id=2')).rows[0].n,1);
  await assert.rejects(claimIosJob(pool,'GB','b'.repeat(40),'fixture',randomUUID(),3,true));
  assert.deepEqual((await pool.query('SELECT fields FROM email_accounts WHERE id=3')).rows[0].fields,fields);
  assert.equal((await pool.query('SELECT count(*)::int n FROM desktop_registration_attempt_history WHERE account_id=3')).rows[0].n,0);
  await pool.query(`UPDATE email_accounts SET fields=fields || $2::jsonb WHERE id=$1`,[2,JSON.stringify(wrap({
    shop_status:'待复核',registration_attempt:'2026-12-30T08:00:00Z',registration_submitted_at:'2026-12-30T08:00:01Z'}))]);
  await finishIosJob(pool,ios,'failed');
  const recorderId=randomUUID();
  assert.equal(await saveUncertainIosOutcome(pool,ios,'failed','task-three',recorderId),true);
  assert.equal(await saveUncertainIosOutcome(pool,ios,'failed','task-three',recorderId),false);
  const uncertain=(await pool.query('SELECT fields FROM email_accounts WHERE id=2')).rows[0].fields;
  assert.equal(uncertain.shop_status.value,'未知');assert.match(uncertain.registration_remark.value,/人工核实/);
  assert.ok(uncertain.registration_remark.value.includes(recorderId));
  await releaseIosNetwork(pool,ios,true,'fixture only');
  await assert.rejects(claimIosJob(pool,'GB','a'.repeat(40),'fixture',randomUUID(),2,true),/核实|禁止/);
  await pool.query('DELETE FROM desktop_network_windows WHERE account_id=1');
  await pool.query("UPDATE email_accounts SET fields=jsonb_set(fields,'{registration_confirmed}', '{\"value\":\"true\"}'::jsonb) WHERE id=4");
  await assert.rejects(claimIosJob(pool,'GB','b'.repeat(40),'fixture',randomUUID(),4,true),/已注册/);
  for(const id of [5,6])await pool.query("INSERT INTO email_accounts(id,email,fields,registration_route) VALUES($1,'fresh@example.invalid',$2,'ios')",
    [id,JSON.stringify(wrap({shop_status:'未注册'}))]);
  const before=await claimIosJob(pool,'GB','b'.repeat(40),'fixture',randomUUID(),5,true);
  await finishIosJob(pool,before,'failed');
  await saveUncertainIosOutcome(pool,before,'failed','task-two',randomUUID());
  let outcome=(await pool.query('SELECT fields FROM email_accounts WHERE id=5')).rows[0].fields;
  assert.equal(outcome.shop_status.value,'注册失败');assert.equal(outcome.registration_failure_kind.value,'pre-submission');
  assert.equal(classifyRegistrationRetry(outcome),'eligible');assert.equal(canAutomaticallyStartRegistration(outcome),false);
  await releaseIosNetwork(pool,before,true,'fixture only');
  const uncertainJob=await claimIosJob(pool,'GB','b'.repeat(40),'fixture',randomUUID(),6,true);
  await finishIosJob(pool,uncertainJob,'failed');
  await saveUncertainIosOutcome(pool,uncertainJob,'failed','task-three',randomUUID());
  outcome=(await pool.query('SELECT fields FROM email_accounts WHERE id=6')).rows[0].fields;
  assert.equal(outcome.shop_status.value,'未知');assert.equal(classifyRegistrationRetry(outcome),'review');
  await releaseIosNetwork(pool,uncertainJob,true,'fixture only');
  const mailbox='fixture7@example.invalid',mailPassword='fixture-mail-password';
  await pool.query("INSERT INTO email_accounts(id,email,fields,registration_route) VALUES(7,$1,$2,'ios')",
    [mailbox,JSON.stringify(wrap({shop_status:'未注册',shop_email:mailbox,shop_email_password:mailPassword}))]);
  const signup=await claimIosJob(pool,'GB','c'.repeat(40),'fixture',randomUUID(),7,true);
  const runId=randomUUID();
  await pool.query("UPDATE desktop_ios_jobs SET recorder_runs=jsonb_build_object('task-three',$2::text) WHERE id=$1",[signup.id,runId]);
  const run={id:runId,status:'running',device_id:createHash('sha256').update(signup.udid).digest('hex').slice(0,24),labels_json:JSON.stringify(['cycle:'+signup.id])};
  const steps=[{id:randomUUID(),run_id:runId,seq:1,status:'passed',action:'Fill Vinted email registration credentials and random username',
    evidence_json:JSON.stringify({email_verified_in_field:true,password_entered_and_verified:true})},
    {id:randomUUID(),run_id:runId,seq:2,status:'running',action:'Submit Vinted email registration',evidence_json:'{}'}];
  const recorder={request:async(_method,url)=>url.startsWith('/runs/')?run:steps};
  const service={xinlanRequest:async()=>({id:randomUUID(),profileId:randomUUID(),ready:true})};
  const bridge=new IosAccountBridge(pool,signup,service,recorder);
  const {password}=await bridge.request('new-registration-password',{});
  assert.notEqual(password,mailPassword);
  await bridge.request('attempt',{});
  let savedFields=(await pool.query('SELECT fields FROM email_accounts WHERE id=7')).rows[0].fields;
  assert.equal(savedFields.registration_password_attempt.value,password);assert.equal(savedFields.shop_password,undefined);
  steps[1].status='passed';await bridge.request('submission',{});
  await bridge.request('accepted',{username:'fixture-shop'});
  savedFields=(await pool.query('SELECT fields FROM email_accounts WHERE id=7')).rows[0].fields;
  assert.equal(savedFields.shop_password.value,password);assert.equal(savedFields.registration_confirmed.value,'true');
  await finishIosJob(pool,signup,'passed');await releaseIosNetwork(pool,signup,true,'fixture only');
  for(const id of [8,9]) {
    await pool.query("INSERT INTO email_accounts(id,email,fields,registration_route) VALUES($1,'fresh@example.invalid',$2,'ios')",
      [id,JSON.stringify(wrap({shop_status:'未注册'}))]);
    const job=await claimIosJob(pool,'GB','d'.repeat(40),'fixture',randomUUID(),id,true);
    const runId=randomUUID(),run={id:runId,status:'failed',
      device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),
      labels_json:JSON.stringify(['action:vinted.google_register','cycle:'+job.id])};
    const steps=[{run_id:runId,seq:8,action:'Choose Vinted email and password registration method',status:'passed'},
      {run_id:runId,seq:9,action:'Fill Vinted email registration credentials and random username',status:'failed',
        error_type:'WDAError',error_message:'field readback failed'}];
    const recorder={request:async(_method,url)=>url.startsWith('/runs/')?run:steps};
    if(id===9)await pool.query("UPDATE email_accounts SET fields=fields || $2::jsonb WHERE id=$1",
      [id,JSON.stringify(wrap({registration_password_attempt:'uncertain-candidate'}))]);
    await finishIosJob(pool,job,'failed');
    await saveUncertainIosOutcome(pool,job,'failed','task-three',runId,recorder);
    const saved=(await pool.query('SELECT fields FROM email_accounts WHERE id=$1',[id])).rows[0].fields;
    assert.equal(saved.shop_status.value,id===8?'注册失败':'未知');
    assert.equal(classifyRegistrationRetry(saved),id===8?'eligible':'review');
    assert.match(saved.registration_remark.value,id===8?/未提交注册/:/人工核实/);
    await releaseIosNetwork(pool,job,true,'fixture only');
    if(id===8) {
      const bitRetry=await reserveNetworkPair(pool,'GB',id,undefined,randomUUID(),false,undefined,undefined,'fixture',{allowRetry:true});
      const state=(await pool.query('SELECT registration_route FROM email_accounts WHERE id=$1',[id])).rows[0];
      const old=(await pool.query('SELECT snapshot FROM desktop_registration_attempt_history WHERE account_id=$1',[id])).rows[0];
      assert.equal(state.registration_route,'bit');assert.equal(old.snapshot.registration_failure_kind.value,'pre-submission');
      assert.ok(bitRetry.key);await pool.query('DELETE FROM desktop_network_windows WHERE account_id=$1',[id]);
    }
  }
  console.log('PASS actual Bit and iOS allocations archive the rejected attempt once; shortage and auto selection preserve it');
} finally {if(pool)await pool.end();try{if(created)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');}finally{await admin.end();}}
