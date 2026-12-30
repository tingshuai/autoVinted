/** Migration-014 integration; synthetic accounts, Recorder and vendor results only. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {IosAppealBridge} from '../dist-electron/ios-appeal-bridge.js';
import {saveIosMailboxQuota} from '../dist-electron/ios-mailbox-quota.js';
import {finishRegistrationTask} from '../dist-electron/registration-tasks.js';

const config={host:'127.0.0.1',port:54329,user:'autovinted',connectionTimeoutMillis:3000};
const name='ios_task_write_'+randomUUID().replaceAll('-','');
const admin=new pg.Client({...config,database:'postgres'});
const emit=(action,details={})=>console.log('EVIDENCE '+JSON.stringify({action,fixture:true,...details}));
const hash=value=>createHash('sha256').update(value).digest('hex');
const body='Please review the decision to permanently block my account. Please check the registration and account activity records and explain which activity prompted this decision. If the restriction was applied in error, please restore access. Thank you for reviewing my case.';
const pack=values=>Object.fromEntries(Object.entries(values).map(([key,value])=>[key,{value}]));
let db,created=false;
try{
  await admin.connect();await admin.query('CREATE DATABASE '+name);created=true;
  db=new pg.Pool({...config,database:name});
  await db.query(`CREATE TABLE countries(code text PRIMARY KEY);INSERT INTO countries VALUES('GB');
    CREATE TABLE email_accounts(id bigint PRIMARY KEY,country_code text,enabled boolean DEFAULT true,email text,
      fields jsonb NOT NULL DEFAULT '{}',registration_route text,ios_device_udid text,bitbrowser_window_id text,
      bitbrowser_device_id text,registration_network_pair_key text);
    CREATE TABLE desktop_network_windows(country_code text,account_id bigint);
    CREATE TABLE desktop_ios_jobs(id uuid PRIMARY KEY,country_code text,account_id bigint,udid text,pair_key text,
      status text,network_state text,recorder_runs jsonb,evidence jsonb,created_at timestamptz DEFAULT now());`);
  await db.query(await readFile(new URL('../../online_service/migrations/014_registration_tasks.sql',import.meta.url),'utf8'));
  await db.query('CREATE TRIGGER fixture_task_guard BEFORE UPDATE ON email_accounts FOR EACH ROW EXECUTE FUNCTION desktop_guard_account_route()');
  for(const [index,kind] of ['registration','email-verification','legacy-email-verification'].entries()){
    const resume=kind!=='registration',id=randomUUID(),originalId=resume?randomUUID():id;
    const job={id,country:'GB',accountId:index+1,udid:'abc'[index].repeat(40),pairKey:'fixture-pair-'+index,
      ...(resume?{kind:'email-verification',originalJobId:originalId}:{kind:'registration'})};
    const taskId=kind==='legacy-email-verification'?null:originalId;
    const runId=randomUUID(),acceptedRun=resume?randomUUID():runId,appealRun=randomUUID();
    const accepted={id:randomUUID(),run_id:acceptedRun,seq:1,status:'passed',
      action:'Confirm accepted iOS registration in shared account',evidence_json:{registration_confirmed:true,
        username_checkpoint_matched:true,email_verification_visible:true}};
    const notice={id:randomUUID(),run_id:runId,seq:3,status:'passed',
      action:'Record explicit iOS account ban without confirmed email completion',
      evidence_json:{account_ban_visible:true,notice:'Your account is blocked',email_completion_confirmed:false}};
    const resumeProof={id:randomUUID(),run_id:runId,seq:1,status:'passed',
      action:'Confirm accepted registration before continuing the original iOS email session',
      evidence_json:{registration_confirmed:true,registration_submit_attempted:false,automatic_login_attempted:false}};
    const decisionKey=`ios-account-ban:${runId}:${notice.id}`,noticeDigest=hash('fixture official notice');
    const evidence={decision_key:decisionKey,notice_digest:noticeDigest,body_digest:hash(body),current_account_continuity:true};
    const form={id:randomUUID(),run_id:appealRun,seq:1,status:'passed',
      action:'Verify iOS appeal form and complete body before single submission',evidence_json:{...evidence,
        body_readback_verified:true,official_notice_verified:true,submit_enabled:true}};
    const submitted={id:randomUUID(),run_id:appealRun,seq:2,status:'passed',
      action:'Submit the saved iOS appeal exactly once',evidence_json:{...evidence,explicit_submit_clicks:1}};
    const receipt={id:randomUUID(),run_id:appealRun,seq:3,status:'passed',
      action:'Verify the matching iOS official support receipt',evidence_json:{...evidence,
        outgoing_body_matches:true,official_support_sender:true,support_acknowledgement:true}};
    const runs=new Map([[runId,{id:runId,status:'running',device_id:hash(job.udid).slice(0,24),labels_json:['cycle:'+id]}],
      [appealRun,{id:appealRun,status:'running',device_id:hash(job.udid).slice(0,24),labels_json:['cycle:'+id]}]]);
    if(resume)runs.set(acceptedRun,{id:acceptedRun,status:'passed',device_id:hash(job.udid).slice(0,24),labels_json:['cycle:'+originalId]});
    const recorder={request:async(_method,path)=>path.startsWith('/runs/')?runs.get(path.slice(6)):
      path.endsWith(appealRun)?[form,submitted,receipt]:path.endsWith(acceptedRun)&&resume?[accepted]:[resume?resumeProof:accepted,notice]};
    await db.query(`INSERT INTO email_accounts(id,country_code,email,fields,registration_route,ios_device_udid,registration_network_pair_key)
      VALUES($1,'GB',$2,$3,'ios',$4,$5)`,[job.accountId,`fixture${index}@example.invalid`,pack({shop_status:'待验证邮箱',
        registration_confirmed:'true',registration_submitted_at:'2026-12-30T00:00:00Z',shop_name:'fixture-shop-'+index,
        registration_remark:'original fixture history'}),job.udid,job.pairKey]);
    if(taskId){
      await db.query(`INSERT INTO desktop_registration_tasks(id,country_code,account_id,original_account_id,route,device_id,owner_pid,snapshot,status)
        VALUES($1,'GB',$2,$2,'ios','fixture-desktop',$3,'{}',$4)`,[taskId,job.accountId,process.pid,resume?'finished':'running']);
      const client=await db.connect();
      try{await client.query('BEGIN');await client.query("SELECT set_config('autovinted.registration_task',$1,true)",[taskId]);
        await client.query('UPDATE email_accounts SET registration_task_id=$1 WHERE id=$2',[taskId,job.accountId]);await client.query('COMMIT');
      }finally{client.release();}
    }
    if(resume)await db.query(`INSERT INTO desktop_ios_jobs(id,country_code,account_id,udid,pair_key,status,network_state,recorder_runs,evidence,created_at)
      VALUES($1,'GB',$2,$3,$4,'passed','released',$5,'{}',now()-interval '1 minute')`,
      [originalId,job.accountId,job.udid,job.pairKey,{'task-three':acceptedRun}]);
    await db.query(`INSERT INTO desktop_ios_jobs(id,country_code,account_id,udid,pair_key,status,network_state,recorder_runs,evidence)
      VALUES($1,'GB',$2,$3,$4,'running','held',$5,$6)`,[id,job.accountId,job.udid,job.pairKey,
      {[resume?'email-verification':'task-three']:runId,appeal:appealRun},resume?{original_job_id:originalId}:{}]);
    const quota=Object.assign(new Error('Fixture quota exhaustion'),{code:'XINLAN_QUOTA_EXHAUSTED',quotaScope:'ms_helper'});
    assert.equal((await saveIosMailboxQuota(db,job,quota,'code')).emailPending,true);
    await saveIosMailboxQuota(db,job,quota,'code');
    let row=(await db.query('SELECT fields,registration_task_id FROM email_accounts WHERE id=$1',[job.accountId])).rows[0];
    assert.equal(row.registration_task_id,taskId);assert.equal(row.fields.shop_status.value,'待验证邮箱');
    assert.equal(row.fields.registration_remark.value.match(/额度不足/g).length,1);
    const bridge=new IosAppealBridge(db,job,recorder);
    await bridge.request('appeal-save-visible-ban',{runId,stepId:notice.id});
    await bridge.request('appeal-save-visible-ban',{runId,stepId:notice.id});
    const attempt={runId:appealRun,stepId:form.id,body,noticeDigest};
    assert.equal((await bridge.request('appeal-attempt',attempt)).created,true);
    assert.equal((await bridge.request('appeal-attempt',attempt)).created,false);
    await bridge.request('appeal-failure',{runId:appealRun,reason:'fixture interrupted receipt check'});
    assert.equal((await bridge.request('appeal-complete',{runId:appealRun,stepId:receipt.id})).verified,true);
    row=(await db.query('SELECT fields,registration_task_id FROM email_accounts WHERE id=$1',[job.accountId])).rows[0];
    assert.equal(row.registration_task_id,taskId);assert.equal(row.fields.shop_status.value,'已申诉');
    assert.equal(row.fields.registration_confirmed.value,'true');assert.equal(row.fields.verification_email_completed,undefined);
    assert.equal(row.fields.ios_appeal_attempt.confirmed,true);assert.match(row.fields.registration_remark.value,/original fixture history/);
    if(taskId)await assert.rejects(db.query('UPDATE email_accounts SET fields=fields || $1::jsonb WHERE id=$2',
      [pack({shop_status:'正常'}),job.accountId]),/拒绝旧任务写回/);
    if(!resume){
      const stale={...job,id:randomUUID()};
      await db.query(`INSERT INTO desktop_ios_jobs SELECT $1,country_code,account_id,udid,pair_key,status,network_state,recorder_runs,evidence,created_at
        FROM desktop_ios_jobs WHERE id=$2`,[stale.id,id]);
      await assert.rejects(saveIosMailboxQuota(db,stale,quota,'code'),/账号任务已变化/);
      await assert.rejects(new IosAppealBridge(db,stale,recorder).request('appeal-failure',
        {runId:appealRun,reason:'stale fixture'}),/账号任务已变化/);
      await finishRegistrationTask(db,id,'passed');
      await assert.rejects(saveIosMailboxQuota(db,job,quota,'code'),/本次注册任务已结束/);
      await assert.rejects(bridge.request('appeal-failure',{runId:appealRun,reason:'late fixture'}),/本次注册任务已结束/);
    }
    emit('Quota, visible ban, single appeal attempt, failure and receipt persist with the correct task context',
      {kind,taskIdPresent:!!taskId,oldClientRejected:!!taskId,registrationConfirmed:true,emailCompletionInvented:false});
  }
}finally{
  if(db)await db.end();
  if(created){await admin.query('DROP DATABASE '+name);emit('Disposable PostgreSQL integration database removed');}
  await admin.end();
}
