import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {IosAccountBridge} from '../dist-electron/ios-account-bridge.js';
import {registrationEligibility} from '../dist-electron/registration-eligibility.js';
function fixture(){
  const job={id:randomUUID(),udid:'a'.repeat(40),country:'GB',accountId:42};
  const runId=randomUUID(),stepId=randomUUID();let active=true;
  const row={email:'fixture@example.invalid',registration_route:'ios',ios_device_udid:null,fields:{
    registration_confirmed:{value:'true'},registration_submitted_at:{value:'2026-12-29T10:00:00Z'},
    registration_remark:{value:'original history'},shop_status:{value:'待验证邮箱'}}};
  const evidence={};let writes=0;
  const proof={cleared:false,retry_limit:5,attempts:6,retries:5,reason:'slider_still_visible',
    attempt_log:Array.from({length:6},(_,i)=>({attempts:i+1,retries:i,cleared:false,drag_steps:48,drag_elapsed_ms:2000}))};
  const run={id:runId,status:'running',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),labels_json:JSON.stringify(['cycle:'+job.id])};
  const recorder={request:async(method,url)=>url.startsWith('/runs/')?run:[{id:stepId,run_id:runId,status:'passed',
    action:'Resolve Vinted human verification',evidence_json:JSON.stringify(proof)}]};
  const db={query:async(sql,values=[])=>{
    if(sql.includes('SELECT registration_task_id FROM email_accounts'))return {rows:[{registration_task_id:job.id}],rowCount:1};
    if(sql.includes('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes('SELECT * FROM email_accounts'))return {rows:[{enabled:true,...structuredClone(row)}],rowCount:1};

    if(sql.includes('SELECT 1 FROM desktop_ios_jobs'))return {rowCount:active?1:0,rows:active?[{}]:[]};
    if(sql.includes('SELECT recorder_runs,evidence'))return {rows:[{recorder_runs:{'task-three':runId},evidence:structuredClone(evidence)}]};
    if(sql.includes('SELECT email,fields'))return {rows:[structuredClone(row)]};
    if(sql.includes('UPDATE email_accounts')){writes++;Object.assign(row.fields,JSON.parse(values[2]));}
    if(sql.includes('UPDATE desktop_ios_jobs'))evidence.challenge_failure=JSON.parse(values[1]);
    return {rows:[],rowCount:1};
  },async connect(){return {...this,release(){}};}};
  const bridge=new IosAccountBridge(db,job,null,recorder);
  return {bridge,proof,row,run,payload:{runId,stepId},writes:()=>writes,stop:()=>{active=false;}};
}
test('six failed attempts append a timestamped remark while preserving the registration fact and submission',async()=>{
  const f=fixture();await f.bridge.request('challenge-failed',f.payload);
  assert.equal(f.row.fields.shop_status.value,'注册失败');
  assert.equal(f.row.fields.registration_confirmed.value,'true');
  assert.equal(f.row.fields.registration_submitted_at.value,'2026-12-29T10:00:00Z');
  assert.match(f.row.fields.registration_remark.value,/original history\n/);
  assert.match(f.row.fields.registration_remark.value,/实际尝试 6 次、重试 5 次/);
  assert.equal(registrationEligibility(f.row.fields),'registered');
  await f.bridge.request('challenge-failed',f.payload);assert.equal(f.writes(),1);
});
test('an old two-attempt result, another device or an ended job cannot write the new failure outcome',async()=>{
  const short=fixture();short.proof.attempts=2;short.proof.retries=1;short.proof.attempt_log.length=2;
  await assert.rejects(short.bridge.request('challenge-failed',short.payload),/次数/);assert.equal(short.writes(),0);
  const other=fixture();other.run.device_id='another-phone';await assert.rejects(other.bridge.request('challenge-failed',other.payload),/设备/);
  const ended=fixture();ended.stop();await assert.rejects(ended.bridge.request('challenge-failed',ended.payload),/结束/);
});
