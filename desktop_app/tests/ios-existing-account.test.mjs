import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {IosAccountBridge} from '../dist-electron/ios-account-bridge.js';

function fixture(){
  const job={id:randomUUID(),udid:'a'.repeat(40),country:'GB',accountId:42};
  const runId=randomUUID(),noticeId=randomUUID(),verifiedId=randomUUID();
  const row={email:'fixture@example.invalid',registration_route:'ios',ios_device_udid:null,fields:{
    shop_status:{value:'未知'},registration_attempt:{value:'2026-12-29T10:00:00Z'},
    registration_submitted_at:{value:'2026-12-29T10:00:01Z'},registration_remark:{value:'original'}}};
  const evidence={};let writes=0;
  const run={id:runId,status:'running',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),labels_json:JSON.stringify(['cycle:'+job.id])};
  const add=(seq,action,proof,id=randomUUID())=>({id,run_id:runId,seq,status:'passed',action,evidence_json:JSON.stringify(proof)});
  const steps=[add(1,'Fill Vinted email registration credentials and random username',{email_verified_in_field:true}),
    add(2,'Submit Vinted email registration',{}),
    add(3,'Record existing Vinted email on registration form',{existing_email_visible:true,matched_entered_email:true},noticeId),
    add(4,'Enter and verify existing Vinted login credentials',{email_readback_verified:true,password_readback_verified:true}),
    add(5,'Submit existing Vinted login once',{explicit_submit_clicks:1}),
    add(6,'Confirm existing account in protected settings',{bound_email_matches:true,account_settings_reached:true,
      email_verified:true,phone_verified:false,phone_pending:true,status:'待验证手机号',
      username_sha256:createHash('sha256').update('actual-shop').digest('hex')},verifiedId)];
  const recorder={request:async(_method,url)=>url.startsWith('/runs/')?run:steps};
  const db={async query(sql,values=[]){
    if(sql.includes('SELECT registration_task_id FROM email_accounts'))return {rows:[{registration_task_id:job.id}],rowCount:1};
    if(sql.includes('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes('SELECT * FROM email_accounts'))return {rows:[{enabled:true,...structuredClone(row)}],rowCount:1};

    if(sql.includes('SELECT 1 FROM desktop_ios_jobs'))return {rowCount:1,rows:[{}]};
    if(sql.includes('SELECT recorder_runs,evidence'))return {rowCount:1,rows:[{recorder_runs:{'task-three':runId},evidence:structuredClone(evidence)}]};
    if(sql.includes('SELECT email,fields'))return {rowCount:1,rows:[structuredClone(row)]};
    if(sql.includes('SELECT 1 FROM email_accounts'))return {rowCount:0,rows:[]};
    if(sql.includes('UPDATE email_accounts')){writes++;Object.assign(row.fields,JSON.parse(values[2]));if(sql.includes('ios_device_udid=$4'))row.ios_device_udid=values[3];return {rowCount:1,rows:[{id:42}]};}
    if(sql.includes('UPDATE desktop_ios_jobs')){evidence[sql.includes("'existing_account'")?'existing_account':'existing_login']=JSON.parse(values[1]);return {rowCount:1,rows:[]};}
    return {rowCount:0,rows:[]};
  },async connect(){return {...this,release(){}};}};
  return {bridge:new IosAccountBridge(db,job,null,recorder),row,run,steps,evidence,notice:{runId,stepId:noticeId},
    verified:{runId,stepId:verifiedId,username:'actual-shop'},writes:()=>writes};
}

test('existing notice is persisted before login; verified settings update only the actual account',async()=>{
  const f=fixture();await f.bridge.request('existing-account',f.notice);
  assert.equal(f.row.fields.registration_confirmed.value,'true');assert.equal(f.row.fields.shop_status.value,'未知');
  assert.equal(f.row.fields.shop_name,undefined);assert.equal(f.row.fields.registration_submitted_at.value,'2026-12-29T10:00:01Z');
  await f.bridge.request('existing-login-verified',f.verified);
  assert.equal(f.row.fields.shop_name.value,'actual-shop');assert.equal(f.row.fields.shop_status.value,'待验证手机号');
  assert.equal(f.row.fields.verification_email_completed.value,'true');assert.equal(f.row.ios_device_udid,'a'.repeat(40));
  assert.match(f.row.fields.registration_remark.value,/original/);
  await f.bridge.request('existing-account',f.notice);await f.bridge.request('existing-login-verified',f.verified);
  assert.equal(f.writes(),2);
});

test('wrong device, mismatched email, unverified input, duplicate submit or inconsistent status cannot write',async()=>{
  for(const change of [f=>{f.run.device_id='wrong';},f=>{f.steps[0].evidence_json='{}';},
    f=>{f.steps[2].evidence_json=JSON.stringify({existing_email_visible:true,matched_entered_email:false});}]){
    const f=fixture();change(f);await assert.rejects(f.bridge.request('existing-account',f.notice));assert.equal(f.writes(),0);
  }
  for(const change of [f=>{f.steps[3].evidence_json='{}';},f=>{f.steps[4].evidence_json=JSON.stringify({explicit_submit_clicks:2});},
    f=>{const p=JSON.parse(f.steps[5].evidence_json);p.bound_email_matches=false;f.steps[5].evidence_json=JSON.stringify(p);},
    f=>{const p=JSON.parse(f.steps[5].evidence_json);p.email_verified=false;f.steps[5].evidence_json=JSON.stringify(p);},
    f=>{f.verified.username='candidate';},f=>{f.row.fields.shop_status.value='已封禁';}]){
    const f=fixture();await f.bridge.request('existing-account',f.notice);change(f);
    await assert.rejects(f.bridge.request('existing-login-verified',f.verified));assert.equal(f.writes(),1);
  }
});
