import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {IosAccountBridge} from '../dist-electron/ios-account-bridge.js';

function fixture(){
  const job={id:randomUUID(),udid:'a'.repeat(40),country:'GB',accountId:42};
  const runId=randomUUID(),password='fixture-signup-password';
  const row={email:'fixture@example.invalid',registration_route:'ios',ios_device_udid:null,fields:{
    shop_status:{value:'未注册'},shop_email_password:{value:password}}};
  const run={id:runId,status:'running',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),
    labels_json:JSON.stringify(['cycle:'+job.id])};
  const step=(seq,action,evidence)=>({id:randomUUID(),run_id:runId,seq,status:'passed',action,evidence_json:JSON.stringify(evidence)});
  const steps=[step(1,'Fill Vinted email registration credentials and random username',
    {email_verified_in_field:true,password_entered_and_verified:true}),step(2,'Submit Vinted email registration',{})];
  steps[1].status='running';
  const saved={recorder_runs:{'task-three':runId},evidence:{}};
  const recorder={request:async(_method,url)=>url.startsWith('/runs/')?run:steps};
  const db={async query(sql,values=[]){
    if(sql.includes('SELECT registration_task_id FROM email_accounts'))return {rows:[{registration_task_id:job.id}],rowCount:1};
    if(sql.includes('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes('SELECT * FROM email_accounts'))return {rows:[{enabled:true,...structuredClone(row)}],rowCount:1};

    if(sql.includes('SELECT 1 FROM desktop_ios_jobs'))return {rowCount:1,rows:[{}]};
    if(sql.includes('SELECT recorder_runs,evidence'))return {rowCount:1,rows:[saved]};
    if(sql.includes('SELECT email,fields'))return {rowCount:1,rows:[structuredClone(row)]};
    if(sql.includes('SELECT 1 FROM email_accounts'))return {rowCount:0,rows:[]};
    if(sql.includes('UPDATE email_accounts')){Object.assign(row.fields,JSON.parse(values[2]));return {rowCount:1,rows:[{id:42}]};}
    return {rowCount:0,rows:[]};
  },async connect(){return {...this,release(){}};}};
  const bridge=new IosAccountBridge(db,job,null,recorder);
  bridge.prepareCode=async()=>({taskId:'fixture'});
  return {bridge,row,run,steps,saved,password};
}

async function submitted(f){
  const {password}=await f.bridge.request('new-registration-password',{});
  assert.notEqual(password,f.password);assert.equal(password.length,16);
  assert.match(password,/[A-Z]/);assert.match(password,/[a-z]/);assert.match(password,/[0-9]/);assert.match(password,/[!@#$%*_-]/);
  assert.equal(f.row.fields.registration_password_attempt,undefined);
  await f.bridge.request('attempt',{});
  assert.equal(f.row.fields.registration_password_attempt.value,password);
  assert.equal(f.row.fields.shop_password,undefined);
  f.row.fields.registration_submitted_at={value:'2026-12-29T10:00:01Z'};
  f.steps[1].status='passed';
  return password;
}

test('independent random password is saved before submit and promoted only after acceptance',async()=>{
  const f=fixture(),password=await submitted(f);
  const result=await f.bridge.request('accepted',{username:'actual-shop'});
  assert.equal(result.store_password_saved,true);assert.equal(f.row.fields.shop_password.value,password);
  assert.equal(f.row.fields.registration_confirmed.value,'true');assert.equal(f.row.fields.shop_status.value,'待验证邮箱');
});

test('missing proof, mismatched credentials, existing-account notice and existing password never overwrite credentials',async()=>{
  for(const change of [
    f=>{f.run.device_id='wrong';},f=>{f.steps[0].evidence_json='{}';},f=>{f.steps[1].status='failed';},
    f=>{f.saved.evidence.existing_account={stepId:randomUUID()};},
    f=>{f.row.fields.registration_password_attempt.value='changed';},
    f=>{f.row.fields.registration_rejected={value:'email-already-registered'};},
    f=>{f.row.fields.shop_password={value:'previous-actual-password'};},
  ]){
    const f=fixture();await submitted(f);change(f);const before=f.row.fields.shop_password?.value;
    const result=await f.bridge.request('accepted',{username:'actual-shop'});
    assert.equal(result.store_password_saved,false);assert.equal(f.row.fields.shop_password?.value,before);
    assert.equal(f.row.fields.registration_confirmed.value,'true');
  }
});

test('no submission proceeds when the entered random password was not verified',async()=>{
  const f=fixture();await f.bridge.request('new-registration-password',{});f.steps[0].evidence_json='{}';
  await assert.rejects(f.bridge.request('attempt',{}),/填写回读证据/);
  assert.equal(f.row.fields.registration_attempt,undefined);assert.equal(f.row.fields.registration_password_attempt,undefined);
});

test('a confirmed post-registration page also preserves the same submitted candidate',async()=>{
  const f=fixture(),password=await submitted(f);
  await f.bridge.request('complete_home',{username:'actual-shop'});
  assert.equal(f.row.fields.registration_confirmed.value,'true');
  assert.equal(f.row.fields.shop_password.value,password);
});
