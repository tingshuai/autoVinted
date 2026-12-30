import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {IosAccountBridge} from '../dist-electron/ios-account-bridge.js';
function fixture(){
  const job={id:randomUUID(),udid:'a'.repeat(40),country:'GB',accountId:42};
  const runId=randomUUID(),stepId=randomUUID();let active=true,writes=0;
  const row={email:'fixture@example.invalid',registration_route:'ios',ios_device_udid:null,fields:{
    registration_confirmed:{value:'true'},registration_submitted_at:{value:'2026-12-29T10:00:00Z'},
    shop_status:{value:'待验证邮箱'},registration_remark:{value:'original history'}}};
  const evidence={mail_strictly_verified:true,mail_digit_length:6};
  const run={id:runId,status:'running',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),labels_json:JSON.stringify(['cycle:'+job.id])};
  const steps=[{id:randomUUID(),run_id:runId,seq:1,status:'passed',action:'Enter the mailbox verification code',evidence_json:JSON.stringify({code_readback_verified:true,mailbox_code_length:6,email_verification_page_advanced:true,explicit_submit_clicks:1})},
    {id:stepId,run_id:runId,seq:2,status:'passed',action:'Record explicit Vinted account ban during verification',evidence_json:JSON.stringify({account_ban_visible:true,post_email_transition:true,notice:'Your account is blocked'})}];
  const recorder={request:async(method,url)=>url.startsWith('/runs/')?run:steps};
  const db={query:async(sql,values=[])=>{
    if(sql.includes('SELECT registration_task_id FROM email_accounts'))return {rows:[{registration_task_id:job.id}],rowCount:1};
    if(sql.includes('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes('SELECT * FROM email_accounts'))return {rows:[{enabled:true,...structuredClone(row)}],rowCount:1};

    if(sql.includes('SELECT 1 FROM desktop_ios_jobs'))return {rowCount:active?1:0,rows:active?[{}]:[]};
    if(sql.includes('SELECT recorder_runs,evidence'))return {rows:[{recorder_runs:{'task-three':runId},evidence:structuredClone(evidence)}]};
    if(sql.includes('SELECT email,fields'))return {rows:[structuredClone(row)]};
    if(sql.includes('UPDATE email_accounts')){writes++;Object.assign(row.fields,JSON.parse(values[2]));}
    if(sql.includes('UPDATE desktop_ios_jobs'))evidence.account_ban=JSON.parse(values[1]);
    return {rows:[],rowCount:1};
  },async connect(){return {...this,release(){}};}};
  return {bridge:new IosAccountBridge(db,job,null,recorder),payload:{runId,stepId},row,evidence,run,steps,writes:()=>writes,stop:()=>{active=false;}};
}
test('post-code explicit ban persists Beijing-time reason and keeps registration and submission; retry is idempotent',async()=>{
  const f=fixture();await f.bridge.request('account-banned',f.payload);
  assert.equal(f.row.fields.shop_status.value,'已封禁');
  assert.equal(f.row.fields.registration_confirmed.value,'true');
  assert.equal(f.row.fields.registration_submitted_at.value,'2026-12-29T10:00:00Z');
  assert.match(f.row.fields.registration_remark.value,/original history\n/);
  assert.match(f.row.fields.registration_remark.value,/Your account is blocked/);
  assert.match(f.row.fields.registration_remark.value,/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]/);
  await f.bridge.request('account-banned',f.payload);assert.equal(f.writes(),1);
});
test('wrong device, ended job, missing verified mail or unproven single submit cannot mark an account banned',async()=>{
  for(const change of [f=>{f.run.device_id='other';},f=>f.stop(),f=>{f.evidence.mail_strictly_verified=false;},
      f=>{f.steps[0].evidence_json=JSON.stringify({code_readback_verified:false});}]){
    const f=fixture();change(f);await assert.rejects(f.bridge.request('account-banned',f.payload));assert.equal(f.writes(),0);
  }
});
