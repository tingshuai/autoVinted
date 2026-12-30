import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const base=process.env.IOS_VERIFICATION_TEST_OUTPUT;
const moduleUrl=name=>base?pathToFileURL(path.join(base,name)).href:new URL('../dist-electron/'+name,import.meta.url).href;
const {IosAccountBridge}=await import(moduleUrl('ios-account-bridge.js'));
const {resolveIosEmailVerification,claimIosEmailVerificationJob,claimIosJob}=await import(moduleUrl('ios-jobs.js'));
const {canContinueIosEmailVerification}=await import(moduleUrl('ios-verification-eligibility.js'));
const {registrationEligibility}=await import(moduleUrl('registration-eligibility.js'));

function fixture(){
  const job={id:randomUUID(),country:'GB',accountId:286,udid:'a'.repeat(40),kind:'email-verification'};
  const row={email:'ios-fixture@example.invalid',enabled:true,registration_route:'ios',ios_device_udid:null,bitbrowser_window_id:null,
    fields:{shop_email:{value:'ios-fixture@example.invalid'},registration_confirmed:{value:'true'},registration_submitted_at:{value:new Date(Date.now()-60000).toISOString()},
      shop_status:{value:'待验证邮箱'},shop_name:{value:'fixture-shop'},registration_remark:{value:'original history'}}};
  const proof={runId:randomUUID(),identityStepId:randomUUID(),settingsStepId:randomUUID()};
  const run={id:proof.runId,status:'running',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),labels_json:JSON.stringify(['cycle:'+job.id])};
  const identity={id:proof.identityStepId,run_id:proof.runId,status:'passed',action:'Open Vinted Profile and verify the selected shop identity',evidence_json:JSON.stringify({identity_matches_selected_shop:true})};
  const settings={id:proof.settingsStepId,run_id:proof.runId,status:'passed',action:"Read verification notices on the selected account's settings",evidence_json:JSON.stringify({account_settings_reached:true,bound_email_matches_selected:true,selected_email_verified:true,phone_pending_in_settings:true,phone_verified:false,explicit_status:'待验证手机号'})};
  const writes=[],serviceCalls=[],queries=[];
  let active=true,history=[{id:randomUUID(),udid:job.udid,pair_key:'pair',evidence:{mailbox_prepared:{taskId:randomUUID()}}}],serviceError;
  const pairs=[{refreshUrl:'https://example.invalid/refresh',socks5:'',intervalMinutes:5}];
  history[0].pair_key=createHash('sha256').update('ios-fixed:'+pairs[0].refreshUrl).digest('hex');
  const db={async query(sql,values=[]){
    if(sql.includes('SELECT registration_task_id FROM email_accounts'))return {rows:[{registration_task_id:job.id}],rowCount:1};
    if(sql.includes('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
    if(sql.includes('SELECT * FROM email_accounts'))return {rows:[{enabled:true,...structuredClone(row)}],rowCount:1};

    queries.push({sql,values});
    if(sql.includes('SELECT 1 FROM desktop_ios_jobs'))return {rows:active?[{}]:[],rowCount:active?1:0};
    if(sql.includes('SELECT recorder_runs FROM desktop_ios_jobs'))return {rows:[{recorder_runs:{'email-verification':proof.runId}}],rowCount:1};
    if(sql.includes('SELECT email,fields')||sql.includes('SELECT fields,enabled')||sql.includes('SELECT fields,registration_route'))return {rows:[structuredClone(row)],rowCount:1};
    if(sql.includes('SELECT id,udid,pair_key,evidence'))return {rows:structuredClone(history),rowCount:history.length};
    if(sql.includes('SELECT network_pairs'))return {rows:[{network_pairs:pairs}],rowCount:1};
    if(sql.includes('SELECT ios_fixed_pair_key'))return {rows:[{ios_fixed_pair_key:history[0]?.pair_key}],rowCount:1};
    if(sql.includes('SELECT 1 FROM email_accounts'))return {rows:[],rowCount:0};
    if(sql.includes('UPDATE email_accounts SET fields=')){
      const patch=JSON.parse(values[2]);Object.assign(row.fields,patch);writes.push(patch);
      if(sql.includes('ios_device_udid=$4'))row.ios_device_udid=values[3];
      return {rows:[{id:286}],rowCount:1};
    }
    if(sql.includes('UPDATE desktop_ios_jobs'))return {rows:[],rowCount:active?1:0};
    if(sql.includes('INSERT INTO desktop_ios_jobs'))return {rows:[],rowCount:1};
    return {rows:[],rowCount:0};
  },async connect(){return {...this,release(){}};}};
  const recorder={async request(method,url){return structuredClone(url.startsWith('/runs/')?run:[identity,settings]);}};
  const service={async xinlanRequest(route,method,body){serviceCalls.push({route,method,body});if(serviceError){const current=serviceError;serviceError=null;throw current;}return {id:randomUUID(),profileId:randomUUID(),ready:true};}};
  return {job,row,proof,run,identity,settings,writes,queries,serviceCalls,db,recorder,service,
    setHistory:value=>{history=value;},history,pairs,setActive:value=>{active=value;},setServiceError:value=>{serviceError=value;}};
}

test('resume eligibility is independent of registration eligibility and cannot permit a new registration',()=>{
  const f=fixture();assert.equal(canContinueIosEmailVerification(f.row),true);
  assert.equal(registrationEligibility(f.row.fields),'registered');
  for(const status of ['待验证邮箱','验证邮箱失败']){f.row.fields.shop_status.value=status;assert.equal(canContinueIosEmailVerification(f.row),true);}
  for(const status of ['未注册','待复核','待验证手机号','已封禁']){f.row.fields.shop_status.value=status;assert.equal(canContinueIosEmailVerification(f.row),false);}
  f.row.fields.shop_status.value='待验证邮箱';f.row.fields.registration_confirmed.value='false';assert.equal(canContinueIosEmailVerification(f.row),false);
  f.row.fields.registration_confirmed.value='true';f.row.registration_route='bit';assert.equal(canContinueIosEmailVerification(f.row),false);
});

test('resume derives one original device and pair from persisted registration evidence without binding an unreviewed account',async()=>{
  const f=fixture(),context=await resolveIosEmailVerification(f.db,'GB',286);
  assert.equal(context.udid,f.job.udid);assert.equal(context.previousMailboxTaskId,f.history[0].evidence.mailbox_prepared.taskId);
  assert.equal(f.row.ios_device_udid,null);assert.equal(f.writes.length,0);
  const started=await claimIosEmailVerificationJob(f.db,'GB',286,'desktop',randomUUID());
  assert.equal(started.kind,'email-verification');assert.equal(started.phase,'email-verification');assert.equal(started.udid,context.udid);
  const insert=f.queries.find(q=>q.sql.includes('INSERT INTO desktop_ios_jobs'));
  assert.match(insert.sql,/'email-verification'/);assert.equal(JSON.parse(insert.values[7]).kind,'email-verification');
  assert.ok(f.queries.some(q=>q.sql.includes('FOR UPDATE')));assert.ok(f.queries.some(q=>q.sql.includes('pg_advisory_xact_lock')));
  await assert.rejects(claimIosJob(f.db,'GB',f.job.udid,'desktop',randomUUID(),286),/已确认注册/);
});

test('missing or ambiguous original history, another bound device, country and removed network pair stop resume',async()=>{
  const f=fixture();f.setHistory([]);await assert.rejects(resolveIosEmailVerification(f.db,'GB',286),/唯一确认/);
  f.setHistory([...f.history,{...f.history[0],udid:'b'.repeat(40)}]);await assert.rejects(resolveIosEmailVerification(f.db,'GB',286),/唯一确认/);
  f.setHistory(f.history);f.row.ios_device_udid='b'.repeat(40);await assert.rejects(resolveIosEmailVerification(f.db,'GB',286),/不一致/);
  f.row.ios_device_udid=null;await assert.rejects(resolveIosEmailVerification(f.db,'IT',286),/英国站/);
  f.pairs.splice(0);await assert.rejects(claimIosEmailVerificationJob(f.db,'GB',286,'desktop',randomUUID()),/原注册网络配置已移除/);
});

test('phone/home transitions retain registration and username while refusing email verification or early device binding',async()=>{
  for(const method of ['complete','complete_home']){
    const f=fixture(),bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);
    const result=await bridge.request(method,{username:'fixture-shop',selected_email_verified:true,protected_settings_confirmed:true});
    assert.equal(result.verified,false);assert.equal(result.verification_review_required,true);
    assert.equal(f.row.fields.registration_confirmed.value,'true');assert.equal(f.row.fields.shop_name.value,'fixture-shop');
    assert.equal(f.row.fields.shop_status.value,'待验证邮箱');assert.equal(f.row.fields.verification_email_completed,undefined);
    assert.equal(f.row.fields.email_verified_at,undefined);assert.equal(f.row.ios_device_udid,null);
    assert.match(f.row.fields.registration_remark.value,/^original history\n\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]/);
  }
});

test('optional protected-settings proof is independently verified before saving its account facts',async()=>{
  const f=fixture(),bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);
  await assert.rejects(bridge.request('verified-email',{username:'fixture-shop',selected_email_verified:true}),/Recorder/);
  const result=await bridge.request('verified-email',{username:'fixture-shop',proof:f.proof});
  assert.equal(result.verified,true);assert.equal(f.row.fields.verification_email_completed.value,'true');
  assert.equal(f.row.fields.shop_status.value,'待验证手机号');assert.equal(f.row.ios_device_udid,f.job.udid);
});

function phoneFixture(prior=false){
  const f=fixture(),now=Date.now()-30000;
  f.job.pairKey=f.history[0].pair_key;
  f.row.fields.email_code_requested_at={value:new Date(now).toISOString()};
  const sourceId=prior?randomUUID():f.job.id,sourceRunId=prior?randomUUID():f.proof.runId;
  const mail={email:f.row.email,recipient:f.row.email,sender:'no-reply@vinted.co.uk',requestedAfter:new Date(now).toISOString(),receivedAt:new Date(now+1000).toISOString()};
  const current={id:f.job.id,country_code:'GB',account_id:286,udid:f.job.udid,pair_key:f.job.pairKey,
    recorder_runs:{'email-verification':f.proof.runId},evidence:prior?{completion_source_job_id:sourceId}:{mail}};
  const source={...current,id:sourceId,status:'blocked',recorder_runs:{'email-verification':sourceRunId},evidence:{mail}};
  if(prior)f.job.completionSourceJobId=sourceId;
  const step=(seq,action,evidence,start,end)=>({id:randomUUID(),run_id:sourceRunId,status:'passed',seq,action,
    started_at:new Date(now+start).toISOString(),ended_at:new Date(now+end).toISOString(),evidence_json:JSON.stringify(evidence)});
  const identity=step(1,'Confirm accepted iOS registration in shared account',{registration_confirmed:true,username_checkpoint_matched:true,email_verification_visible:true},-3000,-2000);
  const requested=step(2,'Request a fresh Vinted email verification code',{fresh_code_requested:true,verification_page_restored:true},-1000,500);
  const acquired=step(3,'Verify the current account and retrieve a fresh Vinted email code',{fresh_code_received:true,selected_account_matched:true},1000,2000);
  const input=step(4,'Enter the mailbox verification code',{mailbox_code_entered:true,mailbox_code_length:6,code_readback_verified:true,
    explicit_submit_clicks:1,page_changed_without_manual_submit:false,email_verification_page_advanced:true},3000,7000);
  const phone={...step(5,'Confirm Vinted phone verification gate after email code submission',{
    phone_gate_visible:true,phone_number_entered:false,current_device_session:true},8000,9000),run_id:f.proof.runId};
  const sourceSteps=[identity,requested,acquired,input],phoneProof={runId:f.proof.runId,phoneGateStepId:phone.id};
  const query=f.db.query;
  f.db.query=async(sql,values=[])=>{
    if(sql.startsWith('SELECT id,country_code,account_id,udid,pair_key,recorder_runs,evidence'))return {rows:[values[0]===f.job.id?current:source],rowCount:1};
    return query(sql,values);
  };
  f.recorder.request=async(method,url)=>{
    if(url.startsWith('/runs/'))return {...f.run,id:url.slice('/runs/'.length),status:prior&&url.endsWith(sourceRunId)?'blocked':'running',labels_json:JSON.stringify(['cycle:'+(url.endsWith(sourceRunId)?sourceId:f.job.id)])};
    return url.endsWith(sourceRunId)?(prior?sourceSteps:[...sourceSteps,phone]):[phone];
  };
  return {...f,source,sourceSteps,input,phone,requested,acquired,phoneProof,current};
}

test('same-account current fresh-code readback and single submit plus confirmed phone gate completes without settings or binding a phone number',async()=>{
  const f=phoneFixture(),bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);
  const result=await bridge.request('complete',{username:'fixture-shop',proof:f.phoneProof});
  assert.equal(result.verified,true);assert.equal(result.shop_status,'待验证手机号');assert.equal(result.phone_number_bound,false);
  assert.equal(f.row.fields.verification_email_completed.value,'true');assert.equal(f.row.ios_device_udid,f.job.udid);
  assert.equal(f.serviceCalls.length,0,'completion itself must never request or submit another code');
});

test('read-only phone-gate completion links a prior blocked run without changing its historical status or repeating any vendor call',async()=>{
  const f=phoneFixture(true),bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);
  const result=await bridge.request('complete',{username:'fixture-shop',proof:f.phoneProof});
  assert.equal(result.verified,true);assert.equal(f.source.status,'blocked');assert.equal(f.serviceCalls.length,0);
  assert.ok(f.queries.every(q=>!q.sql.includes('UPDATE desktop_ios_jobs')||q.values[0]===f.job.id));
});

test('bare gate, missing current-request identity, stale receipt, missing full readback and repeated submit cannot complete',async()=>{
  const cases=[f=>{f.current.evidence.mail.recipient='another@example.invalid';},
    f=>{f.row.fields.email_code_requested_at.value=new Date().toISOString();},
    f=>{const e=JSON.parse(f.input.evidence_json);e.code_readback_verified=false;f.input.evidence_json=JSON.stringify(e);},
    f=>{const e=JSON.parse(f.input.evidence_json);e.explicit_submit_clicks=2;f.input.evidence_json=JSON.stringify(e);},
    f=>{f.sourceSteps[0].status='failed';},f=>{f.phone.status='failed';}];
  for(const mutate of cases){const f=phoneFixture();mutate(f);await assert.rejects(new IosAccountBridge(f.db,f.job,f.service,f.recorder).request('complete',{username:'fixture-shop',proof:f.phoneProof}));assert.equal(f.writes.length,0);}
});

test('prior completion cannot cross an account, device, original pair or unrelated historical job',async()=>{
  for(const mutate of [f=>{f.source.account_id=287;},f=>{f.source.udid='b'.repeat(40);},f=>{f.source.pair_key='different';},f=>{f.job.completionSourceJobId=randomUUID();}]){
    const f=phoneFixture(true);mutate(f);await assert.rejects(new IosAccountBridge(f.db,f.job,f.service,f.recorder).request('complete',{username:'fixture-shop',proof:f.phoneProof}));assert.equal(f.writes.length,0);
  }
});

test('wrong device/cycle, unfinished steps, missing bound mailbox or missing Verified marker cannot write verification facts',async()=>{
  const mutations=[f=>{f.run.device_id='another';},f=>{f.run.labels_json='[]';},f=>{f.settings.status='running';},
    f=>{const data=JSON.parse(f.settings.evidence_json);data.bound_email_matches_selected=false;f.settings.evidence_json=JSON.stringify(data);},
    f=>{const data=JSON.parse(f.settings.evidence_json);data.selected_email_verified=false;f.settings.evidence_json=JSON.stringify(data);}];
  for(const mutate of mutations){const f=fixture();mutate(f);const bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);
    await assert.rejects(bridge.request('verified-email',{username:'fixture-shop',proof:f.proof}));assert.equal(f.writes.length,0);assert.equal(f.row.ios_device_udid,null);}
});

test('blocked verification appends Beijing-time reason and preserves registration; resume refuses registration RPCs',async()=>{
  const f=fixture(),bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);
  await assert.rejects(bridge.request('attempt',{}),/不得重新注册/);await assert.rejects(bridge.request('submission',{}),/不得重新注册/);
  await bridge.request('email-blocked',{});assert.equal(f.row.fields.shop_status.value,'验证邮箱失败');assert.equal(f.row.fields.registration_confirmed.value,'true');
  assert.match(f.row.fields.registration_remark.value,/original history\n\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\].+Your session has been blocked/);
});

test('expired server context alone permits fresh prepare and never rewrites expiry or sends a speculative code request',async()=>{
  const f=fixture();f.job.previousMailboxTaskId=randomUUID();f.setServiceError(new Error('原取码上下文已过期，请重新开始任务'));
  const bridge=new IosAccountBridge(f.db,f.job,f.service,f.recorder);await bridge.request('prepare-code',{});
  assert.equal(f.serviceCalls.length,2);assert.equal(f.serviceCalls[0].body.previousTaskId,f.job.previousMailboxTaskId);
  assert.equal(f.serviceCalls[1].body.previousTaskId,undefined);assert.ok(f.serviceCalls.every(call=>call.route==='/xinlan/tasks'));
  const other=fixture();other.job.previousMailboxTaskId=randomUUID();other.setServiceError(new Error('原取码授权或邮箱已变更，请重新开始任务'));
  await assert.rejects(new IosAccountBridge(other.db,other.job,other.service,other.recorder).request('prepare-code',{}),/授权或邮箱已变更/);
  assert.equal(other.serviceCalls.length,1);
});
