import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {IosAppealBridge} from '../dist-electron/ios-appeal-bridge.js';
const hash=s=>createHash('sha256').update(s).digest('hex');
const body='Please review the decision to permanently block my account. Please check the registration and account activity records and explain which activity prompted this decision. If the restriction was applied in error, please restore access. Thank you for reviewing my case.';
function fixture(){
  const job={id:randomUUID(),country:'GB',accountId:42,udid:'a'.repeat(40),pairKey:'original-network'};
  const runId=randomUUID(),formStep=randomUUID(),receiptStep=randomUUID(),banRun=randomUUID(),banStep=randomUUID();
  const decisionKey=`ios-account-ban:${banRun}:${banStep}`,noticeDigest=hash('official notice');
  const source={...job,country_code:'GB',account_id:42,pair_key:job.pairKey,status:'running',network_state:'held',
    recorder_runs:{'task-three':banRun,appeal:runId},evidence:{mail_strictly_verified:true,mail_digit_length:6,
      account_ban:{runId:banRun,stepId:banStep,inputStepId:randomUUID(),accountId:42,udid:job.udid}}};
  const row={email:'fixture@example.invalid',registration_route:'ios',ios_device_udid:null,registration_task_id:job.id,fields:{
    registration_confirmed:{value:'true'},registration_submitted_at:{value:'2026-12-30T00:00:00Z'},
    shop_name:{value:'fixture-shop'},shop_status:{value:'已封禁'},registration_remark:{value:'original history'}}};
  const base={decision_key:decisionKey,notice_digest:noticeDigest,body_digest:hash(body),current_account_continuity:true};
  const steps=[{id:formStep,run_id:runId,seq:1,status:'passed',action:'Verify iOS appeal form and complete body before single submission',
    evidence_json:{...base,body_readback_verified:true,official_notice_verified:true,submit_enabled:true}},
    {id:randomUUID(),run_id:runId,seq:2,status:'passed',action:'Submit the saved iOS appeal exactly once',evidence_json:{...base,explicit_submit_clicks:1}},
    {id:receiptStep,run_id:runId,seq:3,status:'passed',action:'Verify the matching iOS official support receipt',
      evidence_json:{...base,outgoing_body_matches:true,official_support_sender:true,support_acknowledgement:true}}];
  const run={id:runId,status:'running',device_id:hash(job.udid).slice(0,24),labels_json:['cycle:'+job.id]};
  const recorder={request:async(_method,path)=>path.startsWith('/runs/')?run:steps};
  let writes=0;
  const db={query:async(sql,values=[])=>{
    if(sql.startsWith('SELECT registration_task_id'))return {rows:[{registration_task_id:row.registration_task_id}]};
    if(sql.startsWith('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes('SELECT id,country_code'))return {rows:source.status==='running'?[structuredClone(source)]:[]};
    if(sql.includes('SELECT email,fields'))return {rows:[structuredClone(row)]};
    if(sql.includes('UPDATE email_accounts')){writes++;Object.assign(row.fields,JSON.parse(values[2]));if(values[3])row.ios_device_udid=values[3];}
    if(sql.includes('UPDATE desktop_ios_jobs'))source.evidence[sql.includes('ios_appeal_failure')?'ios_appeal_failure':'ios_appeal']=JSON.parse(values[1]);
    if(sql.includes('SELECT fields,ios_device_udid'))return {rows:[structuredClone(row)]};
    return {rows:[],rowCount:1};
  },async connect(){return {...this,release(){}};}};
  return {bridge:new IosAppealBridge(db,job,recorder),job,source,row,run,steps,writes:()=>writes,
    form:{runId,stepId:formStep,body,noticeDigest},receipt:{runId,stepId:receiptStep}};
}
test('iOS appeal persists before one submit and confirms only its matching receipt without changing registration or phone facts',async()=>{
  const f=fixture();const submitted=f.row.fields.registration_submitted_at.value;
  assert.equal((await f.bridge.request('appeal-attempt',f.form)).created,true);
  assert.equal(f.row.fields.shop_status.value,'已封禁');
  assert.equal((await f.bridge.request('appeal-attempt',f.form)).created,false);
  assert.equal(f.writes(),1);
  assert.equal((await f.bridge.request('appeal-complete',f.receipt)).verified,true);
  assert.equal(f.row.fields.shop_status.value,'已申诉');
  assert.equal(f.row.fields.registration_confirmed.value,'true');assert.equal(f.row.fields.registration_submitted_at.value,submitted);
  assert.equal(f.row.fields.verification_phone_completed,undefined);
  assert.equal(f.row.fields.verification_email_completed,undefined);
  assert.match(f.row.fields.registration_remark.value,/original history\n\[.* UTC\]/);
  await f.bridge.request('appeal-complete',f.receipt);assert.equal(f.writes(),2);
});
test('wrong country/device/network/cycle, missing fresh-mail or registration proof prevents any appeal write',async()=>{
  for(const change of [f=>f.job.country='IT',f=>f.source.udid='b'.repeat(40),f=>f.source.pair_key='changed',
    f=>f.run.labels_json=[],f=>f.run.device_id='other',f=>f.source.status='passed',
    f=>f.source.evidence.mail_strictly_verified=false,f=>f.row.fields.registration_confirmed.value='false']){
    const f=fixture();change(f);await assert.rejects(f.bridge.request('appeal-attempt',f.form));assert.equal(f.writes(),0);
  }
});
test('unread body, nonofficial notice or disabled submit cannot create a pending appeal',async()=>{
  for(const key of ['body_readback_verified','official_notice_verified','submit_enabled']){
    const f=fixture();f.steps[0].evidence_json[key]=false;
    await assert.rejects(f.bridge.request('appeal-attempt',f.form));assert.equal(f.writes(),0);
  }
});
test('bare acknowledgement, wrong outgoing body, changed notice or repeated submit never marks appealed',async()=>{
  for(const change of [f=>f.steps[2].evidence_json.outgoing_body_matches=false,
    f=>f.steps[2].evidence_json.official_support_sender=false,f=>f.steps[2].evidence_json.support_acknowledgement=false,
    f=>f.steps[2].evidence_json.body_digest=hash('other'),f=>f.steps[2].evidence_json.notice_digest=hash('other notice'),
    f=>f.steps.push({...f.steps[1],id:randomUUID()}),f=>f.steps.splice(1,1)]){
    const f=fixture();await f.bridge.request('appeal-attempt',f.form);change(f);
    await assert.rejects(f.bridge.request('appeal-complete',f.receipt));assert.equal(f.row.fields.shop_status.value,'已封禁');
    assert.equal(f.row.fields.ios_appeal_attempt.confirmed,false);
  }
});
test('a pending attempt is immutable and failures preserve it and append one reason per run',async()=>{
  const f=fixture();await f.bridge.request('appeal-attempt',f.form);const attempt=structuredClone(f.row.fields.ios_appeal_attempt);
  f.steps[0].evidence_json.body_digest=hash(body+' Another request.');
  await assert.rejects(f.bridge.request('appeal-attempt',{...f.form,body:body+' Another request.'}));
  for(let n=0;n<2;n++)await f.bridge.request('appeal-failure',{runId:f.form.runId,reason:'receipt unavailable'});
  assert.deepEqual(f.row.fields.ios_appeal_attempt,attempt);assert.equal(f.row.fields.shop_status.value,'已封禁');
  assert.equal(f.row.fields.registration_remark.value.match(/receipt unavailable/g).length,1);
});

function preEmailFixture(resume){
  const job={id:randomUUID(),country:'GB',accountId:42,udid:'c'.repeat(40),pairKey:'original-network',
    ...(resume?{kind:'email-verification',originalJobId:randomUUID()}:{})};
  const runId=randomUUID(),acceptedRun=resume?randomUUID():runId,stepId=randomUUID();
  const accepted={id:randomUUID(),run_id:acceptedRun,seq:1,status:'passed',
    action:'Confirm accepted iOS registration in shared account',evidence_json:{registration_confirmed:true,
      username_checkpoint_matched:true,email_verification_visible:true}};
  const notice={id:stepId,run_id:runId,seq:3,status:'passed',action:'Record explicit iOS account ban without confirmed email completion',
    evidence_json:{account_ban_visible:true,notice:'Your account is blocked',email_completion_confirmed:false}};
  const current={id:job.id,country_code:'GB',account_id:42,udid:job.udid,pair_key:job.pairKey,status:'running',network_state:'held',
    recorder_runs:{[resume?'email-verification':'task-three']:runId},evidence:resume?{original_job_id:job.originalJobId}:{}};
  const row={registration_route:'ios',registration_network_pair_key:job.pairKey,ios_device_udid:null,email:'fixture@example.invalid',
    registration_task_id:resume?job.originalJobId:job.id,fields:{
    registration_confirmed:{value:'true'},registration_submitted_at:{value:'2026-12-30T00:00:00Z'},shop_name:{value:'selected-shop'},
    shop_status:{value:'待验证邮箱'},registration_remark:{value:'original history'}}};
  const original={...current,id:job.originalJobId,recorder_runs:{'task-three':acceptedRun}};
  const activeSteps=resume?[{id:randomUUID(),run_id:runId,seq:1,status:'passed',
    action:'Confirm accepted registration before continuing the original iOS email session',
    evidence_json:{registration_confirmed:true,registration_submit_attempted:false,automatic_login_attempted:false}},notice]:[accepted,notice];
  const runs=new Map([[runId,{id:runId,status:'running',device_id:hash(job.udid).slice(0,24),labels_json:['cycle:'+job.id]}]]);
  if(resume)runs.set(acceptedRun,{id:acceptedRun,status:'blocked',device_id:hash(job.udid).slice(0,24),labels_json:['cycle:'+job.originalJobId]});
  const control={intervening:false,writes:0};
  const db={query:async(sql,values=[])=>{
    if(sql.startsWith('SELECT registration_task_id'))return {rows:[{registration_task_id:row.registration_task_id}]};
    if(sql.startsWith('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes("AND status<>'running'"))return {rows:[structuredClone(original)]};
    if(sql.startsWith('SELECT 1 FROM desktop_ios_jobs'))return {rows:control.intervening?[{}]:[],rowCount:control.intervening?1:0};
    if(sql.startsWith('SELECT id,country_code'))return {rows:[structuredClone(current)]};
    if(sql.startsWith('SELECT status,network_state'))return {rows:[structuredClone(current)]};
    if(sql.startsWith('SELECT fields,registration_route')||sql.startsWith('SELECT email,fields')||sql.startsWith('SELECT fields,ios_device_udid'))return {rows:[structuredClone(row)]};
    if(sql.startsWith('UPDATE email_accounts')){control.writes++;Object.assign(row.fields,JSON.parse(values[2]));}
    if(sql.startsWith('UPDATE desktop_ios_jobs'))current.evidence.account_ban=JSON.parse(values[1]);
    return {rows:[],rowCount:1};
  },async connect(){return {...this,release(){}};}};
  const recorder={request:async(_method,path)=>path.startsWith('/runs/')?runs.get(path.slice(6)):
    (path.endsWith(acceptedRun)&&resume?[accepted]:activeSteps)};
  return {bridge:new IosAppealBridge(db,job,recorder),job,current,row,accepted,notice,runs,control,payload:{runId,stepId}};
}
test('explicit ban before email completion saves from fresh or original accepted-registration proof without claiming email success',async()=>{
  for(const resume of [false,true]){
    const f=preEmailFixture(resume);
    const result=await f.bridge.request('appeal-save-visible-ban',f.payload);
    assert.equal(result.saved,true);assert.equal(f.row.fields.shop_status.value,'已封禁');
    assert.equal(f.row.fields.registration_confirmed.value,'true');assert.equal(f.row.fields.verification_email_completed,undefined);
    assert.equal(f.current.evidence.account_ban.stage,'email-completion-unconfirmed');
    assert.match((await f.bridge.request('appeal-context',{})).decisionKey,/^ios-account-ban:/);
    await f.bridge.request('appeal-save-visible-ban',f.payload);assert.equal(f.control.writes,1);
  }
});
test('pre-email ban cannot use a missing accepted identity, another device, changed network or intervening account session',async()=>{
  for(const change of [f=>f.accepted.evidence_json.username_checkpoint_matched=false,
    f=>f.notice.evidence_json.account_ban_visible=false,f=>f.row.fields.registration_confirmed.value='false',
    f=>f.row.registration_network_pair_key='other',f=>f.control.intervening=true,
    f=>f.runs.get(f.payload.runId).device_id='other']){
    const f=preEmailFixture(true);change(f);
    await assert.rejects(f.bridge.request('appeal-save-visible-ban',f.payload));assert.equal(f.control.writes,0);
    assert.equal(f.row.fields.shop_status.value,'待验证邮箱');
  }
});
