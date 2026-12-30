import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {XINLAN_QUOTA_CODE,isXinlanQuotaError,saveIosMailboxQuota,completeIosMailboxQuota} from '../dist-electron/ios-mailbox-quota.js';

// Isolated contract fixtures only; no real vendor, mailbox or phone is used.
const quotaError=(scope='ms_helper')=>Object.assign(new Error('untrusted vendor text: synthetic-secret'),
  {code:XINLAN_QUOTA_CODE,quotaScope:scope});
function fixture(){
  const job={id:randomUUID(),country:'GB',accountId:42,udid:'a'.repeat(40),pairKey:'original-pair'};
  const owner=structuredClone(job),runId=randomUUID(),stepId=randomUUID();
  const live={status:'running',network_state:'held',evidence:{},recorder_runs:{'task-three':runId}};
  const account={enabled:true,registration_route:'ios',ios_device_udid:null,registration_task_id:job.id,fields:{
    shop_status:{value:'待验证邮箱'},registration_confirmed:{value:'true'},
    registration_submitted_at:{value:'2026-12-30T10:00:00Z'},shop_name:{value:'synthetic-shop'},
    shop_password:{value:'synthetic-store-password'},registration_remark:{value:'original history'}}};
  const run={id:runId,status:'running',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),
    labels_json:JSON.stringify(['cycle:'+job.id])};
  const step={id:stepId,run_id:runId,status:'passed',action:'End iOS email processing for exhausted Xinlan quota',
    evidence_json:JSON.stringify({quota_exhausted:true,new_code_requested:false,email_completion_confirmed:false})};
  const writes={account:0,job:0};
  const matches=values=>String(values[0])===owner.id&&values[1]===owner.country&&Number(values[2])===owner.accountId
    &&String(values[3]).toLowerCase()===owner.udid.toLowerCase()&&values[4]===owner.pairKey;
  const db={async query(sql,values=[]){
    if(sql.startsWith('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.startsWith('SELECT ')&&sql.includes('FROM desktop_ios_jobs'))return {rows:matches(values)?[structuredClone(live)]:[],rowCount:matches(values)?1:0};
    if(sql.startsWith('SELECT ')&&sql.includes('FROM email_accounts')){
      const exists=values[0]===owner.country&&Number(values[1])===owner.accountId
        &&(!sql.includes('AND enabled')||account.enabled);
      return {rows:exists?[structuredClone(account)]:[],rowCount:exists?1:0};
    }
    if(sql.startsWith('UPDATE email_accounts')){
      writes.account++;Object.assign(account.fields,JSON.parse(values[2]));return {rows:[],rowCount:1};
    }
    if(sql.startsWith('UPDATE desktop_ios_jobs')){
      if(values[0]!==owner.id||live.status!=='running')return {rows:[],rowCount:0};
      writes.job++;live.evidence.mailbox_quota=JSON.parse(values[1]);return {rows:[{id:owner.id}],rowCount:1};
    }
    return {rows:[],rowCount:0};
  },async connect(){return {...this,release(){}};}};
  const recorder={request:async(method,path)=>{
    assert.equal(method,'GET');
    if(path==='/runs/'+runId)return structuredClone(run);
    if(path==='/steps?run_id='+runId)return [structuredClone(step)];
    throw new Error('Unexpected Recorder request');
  }};
  return {job,live,account,run,step,db,recorder,writes,payload:{runId,stepId}};
}

test('only an explicit typed service quota error can create this outcome',async()=>{
  for(const error of [new Error('次数不足'),Object.assign(new Error('未收到验证码'),{code:'XINLAN_POLL_LIMIT'}),
    Object.assign(new Error('接口连接超时'),{code:'XINLAN_TRANSPORT'}),{code:XINLAN_QUOTA_CODE,message:'额度不足'},null]){
    const f=fixture();assert.equal(isXinlanQuotaError(error),false);
    await assert.rejects(saveIosMailboxQuota(f.db,f.job,error,'code'));
    assert.deepEqual(f.writes,{account:0,job:0});
  }
  assert.equal(isXinlanQuotaError(quotaError()),true);
});

test('registered account keeps pending email and original submission, credentials and history; repeated save is idempotent',async()=>{
  const f=fixture(),before=structuredClone(f.account.fields);
  const first=await saveIosMailboxQuota(f.db,f.job,quotaError(),'code');
  assert.equal(first.registrationConfirmed,true);assert.equal(first.emailPending,true);assert.equal(first.handled,false);
  assert.equal(f.account.fields.shop_status.value,'待验证邮箱');
  for(const key of ['registration_confirmed','registration_submitted_at','shop_name','shop_password']){
    assert.deepEqual(f.account.fields[key],before[key]);
  }
  assert.match(f.account.fields.registration_remark.value,/original history\n\[\d{4}-\d{2}-\d{2} .* UTC\]/);
  assert.match(f.account.fields.registration_remark.value,/MS 邮箱辅助插件额度不足/);
  assert.doesNotMatch(f.account.fields.registration_remark.value,/synthetic-secret/);
  assert.equal(f.account.fields.verification_email_completed,undefined);
  const second=await saveIosMailboxQuota(f.db,f.job,quotaError(),'code');
  assert.deepEqual(second,first);assert.deepEqual(f.writes,{account:1,job:1});
});

test('ban, appeal and explicitly verified states are preserved instead of moving backwards',async()=>{
  for(const [status,emailVerified] of [['已封禁',false],['已申诉',false],['待验证手机号',true],['待验证身份ID',true],['正常',true]]){
    const f=fixture();f.account.fields.shop_status.value=status;
    if(emailVerified)f.account.fields.verification_email_completed={value:'true'};
    const result=await saveIosMailboxQuota(f.db,f.job,quotaError('http_api'),'code');
    assert.equal(result.emailPending,false);assert.equal(f.account.fields.shop_status.value,status);
    if(emailVerified)assert.equal(f.account.fields.verification_email_completed.value,'true');
    assert.equal(f.account.fields.registration_confirmed.value,'true');
  }
});

test('historical later-stage statuses remain facts even without a newer email-completed boolean',async()=>{
  for(const status of ['待验证手机号','待验证身份ID','正常','复查正常']){
    const f=fixture();f.account.fields.shop_status.value=status;
    const result=await saveIosMailboxQuota(f.db,f.job,quotaError(),'code');
    assert.equal(result.emailPending,false,status);assert.equal(f.account.fields.shop_status.value,status);
  }
});

test('quota before accepted registration does not fabricate registration or pending verification',async()=>{
  const f=fixture();f.account.fields.shop_status.value='未注册';delete f.account.fields.registration_confirmed;
  delete f.account.fields.registration_submitted_at;delete f.account.fields.shop_name;delete f.account.fields.shop_password;
  const result=await saveIosMailboxQuota(f.db,f.job,quotaError('not-a-known-scope'),'prepare-code');
  assert.equal(result.registrationConfirmed,false);assert.equal(result.emailPending,false);assert.equal(result.scope,'unknown');
  assert.equal(f.account.fields.shop_status.value,'未注册');
  for(const key of ['registration_confirmed','registration_submitted_at','shop_name','shop_password','verification_email_completed']){
    assert.equal(f.account.fields[key],undefined);
  }
});

test('ended, released, wrong-account, changed-device or wrong-route jobs cannot save quota against another resource',async()=>{
  for(const change of [f=>f.live.status='passed',f=>f.live.network_state='released',f=>f.job.accountId=99,
    f=>f.job.udid='b'.repeat(40),f=>f.job.pairKey='other-pair',f=>f.account.registration_route='bit',
    f=>f.account.ios_device_udid='b'.repeat(40),f=>f.account.enabled=false]){
    const f=fixture();change(f);await assert.rejects(saveIosMailboxQuota(f.db,f.job,quotaError(),'code'));
    assert.deepEqual(f.writes,{account:0,job:0});
  }
});

test('normal completion needs a previously saved explicit error and its current Recorder proof',async()=>{
  const f=fixture();await assert.rejects(completeIosMailboxQuota(f.db,f.job,f.recorder,f.payload));
  await saveIosMailboxQuota(f.db,f.job,quotaError(),'code');
  await assert.rejects(completeIosMailboxQuota(f.db,f.job,undefined,f.payload));
  assert.equal(f.live.evidence.mailbox_quota.handled,false);
  const result=await completeIosMailboxQuota(f.db,f.job,f.recorder,f.payload);
  assert.equal(result.saved,true);assert.equal(result.quota_exhausted,true);assert.equal(result.shop_status,'待验证邮箱');
  assert.equal(f.live.evidence.mailbox_quota.handled,true);
  assert.equal(f.live.evidence.mailbox_quota.runId,f.payload.runId);assert.equal(f.live.evidence.mailbox_quota.stepId,f.payload.stepId);
  assert.equal(f.account.fields.verification_email_completed,undefined);
});

test('wrong Recorder device, cycle, run, step or a resend claim cannot mark quota handled',async()=>{
  for(const change of [f=>f.run.device_id='other',f=>f.run.labels_json='[]',f=>f.run.status='passed',
    f=>f.step.status='failed',f=>f.step.action='Other action',f=>f.step.run_id=randomUUID(),f=>f.payload.stepId=randomUUID(),
    f=>f.step.evidence_json=JSON.stringify({quota_exhausted:true,new_code_requested:true,email_completion_confirmed:false}),
    f=>f.step.evidence_json=JSON.stringify({quota_exhausted:true,new_code_requested:false,email_completion_confirmed:true}),
    f=>f.live.evidence.mailbox_quota.code='XINLAN_TRANSPORT']){
    const f=fixture();await saveIosMailboxQuota(f.db,f.job,quotaError(),'code');change(f);
    await assert.rejects(completeIosMailboxQuota(f.db,f.job,f.recorder,f.payload));
    assert.equal(f.live.evidence.mailbox_quota.handled,false);
  }
});

test('changed account identity or a mismatched pending-state readback prevents normal completion',async()=>{
  for(const change of [f=>f.account.enabled=false,f=>f.account.registration_route='bit',
    f=>f.account.ios_device_udid='b'.repeat(40),f=>f.account.fields.registration_confirmed.value='false',
    f=>f.account.fields.shop_status.value='未知',f=>f.live.status='failed']){
    const f=fixture();await saveIosMailboxQuota(f.db,f.job,quotaError(),'code');change(f);
    await assert.rejects(completeIosMailboxQuota(f.db,f.job,f.recorder,f.payload));
    assert.equal(f.live.evidence.mailbox_quota.handled,false);
  }
});
