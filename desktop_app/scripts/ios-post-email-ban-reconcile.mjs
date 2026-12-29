// Reconcile the stopped acceptance account from its original submit evidence
// and a read-only observation. No phone action, registration or code request.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {RemotePool} from '../dist-electron/remote-db.js';
import {formatRemarkEntry} from '../dist-electron/registration-result.js';
const [jobId,observationId]=process.argv.slice(2);
for(const id of [jobId,observationId])assert.match(id??'',/^[a-f\d-]{36}$/i);
const endpoint='https://43.139.54.101/api/v1';
const auth=await onlineLoginStore(process.env.APPDATA+'/autovinted',endpoint).read();
const pool=new RemotePool(endpoint);await pool.login(auth.username,auth.password);
const db=await pool.connect();
const recorder=async path=>{const r=await fetch('http://127.0.0.1:8765'+path);assert.ok(r.ok);return r.json();};
const decode=s=>typeof s.evidence_json==='string'?JSON.parse(s.evidence_json):s.evidence_json;
let receipt={jobId,observationId,startedAt:new Date().toISOString(),historicalEvidenceReconciliation:true};
try{
  await db.query('BEGIN');
  const {rows:[job]}=await db.query('SELECT * FROM desktop_ios_jobs WHERE id=$1 FOR UPDATE',[jobId]);
  assert.ok(job&&job.status!=='running'&&job.network_state==='released');
  const {rows:[latest]}=await db.query('SELECT id FROM desktop_ios_jobs WHERE lower(udid)=lower($1) ORDER BY created_at DESC LIMIT 1',[job.udid]);
  assert.equal(latest.id,jobId,'A subsequent device cycle invalidates this continuity check');
  const sourceRun=job.recorder_runs['task-three'];assert.ok(sourceRun);
  const source=await recorder('/runs/'+sourceRun),steps=await recorder('/steps?run_id='+sourceRun);
  const observed=await recorder('/runs/'+observationId),observations=await recorder('/steps?run_id='+observationId);
  const device=createHash('sha256').update(job.udid.toLowerCase()).digest('hex').slice(0,24);
  assert.equal(source.device_id,device);assert.equal(observed.device_id,device);assert.equal(observed.status,'passed');
  assert.ok(Date.parse(observed.started_at)>Date.parse(source.ended_at));
  const observedBan=observations.find(s=>s.status==='passed'&&decode(s)?.account_ban_visible===true
    &&decode(s)?.credentials_typed===false&&decode(s)?.registration_submitted===false);
  assert.ok(observedBan);
  assert.ok(job.evidence?.mail_strictly_verified&&job.evidence.mail_digit_length===6);
  const input=steps.find(s=>s.status==='passed'&&s.action==='Enter the mailbox verification code'
    &&decode(s)?.code_readback_verified===true&&decode(s)?.explicit_submit_clicks===1&&decode(s)?.email_verification_page_advanced===true);
  const screenshot=steps.find(s=>s.status==='passed'&&s.action==='Capture an original screenshot of the blocked page'&&decode(s)?.screenshot_saved===true&&s.seq>input?.seq);
  assert.ok(input&&screenshot);
  const path='D:/CodexData/vinted-automation/evidence/blocked-'+sourceRun+'.png';
  const imageHash=createHash('sha256').update(await readFile(path)).digest('hex');
  const {rows:[account]}=await db.query(`SELECT email,fields,registration_route,ios_device_udid FROM email_accounts
    WHERE country_code=$1 AND id=$2 FOR UPDATE`,[job.country_code,job.account_id]);
  assert.equal(account.registration_route,'ios');assert.equal(account.fields.registration_confirmed?.value,'true');
  assert.ok(account.fields.registration_submitted_at?.value);
  assert.ok(!account.ios_device_udid||account.ios_device_udid.toLowerCase()===job.udid.toLowerCase());
  const proof={sourceRun,inputStepId:input.id,screenshotStepId:screenshot.id,screenshot:path,imageHash,observationId,observationStepId:observedBan.id};
  if(job.evidence?.account_ban_reconciled?.sourceRun!==sourceRun){
    const old=account.fields.registration_remark?.value??'';
    const entry=formatRemarkEntry(`iOS 本次新验证码已完整回读并单次提交，随后原始现场明确显示 Your account is blocked；只读复核确认封禁，停止该账号，保留注册事实和原提交，不认定已到手机号页。Recorder ${sourceRun}；复核 ${observationId}`);
    const status=account.fields.shop_status?.value==='已申诉'?'已申诉':'已封禁';
    await db.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2`,[job.country_code,job.account_id,
      JSON.stringify({shop_status:{label:'店铺状态',value:status},registration_remark:{label:'备注',value:[old,entry].filter(Boolean).join('\n')}})]);
    await db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('account_ban_reconciled',$2::jsonb) WHERE id=$1`,[jobId,JSON.stringify(proof)]);
  }
  await db.query('COMMIT');
  const {rows:[saved]}=await db.query(`SELECT fields->'shop_status'->>'value' AS status,fields->'registration_confirmed'->>'value' AS registration_confirmed,
    fields->'registration_submitted_at'->>'value' AS submitted_at,fields->'registration_remark'->>'value' AS remark FROM email_accounts WHERE id=$1 AND country_code=$2`,[job.account_id,job.country_code]);
  assert.equal(saved.registration_confirmed,'true');assert.ok(['已封禁','已申诉'].includes(saved.status));
  receipt={...receipt,accountId:job.account_id,udid:job.udid,proof,status:saved.status,registrationConfirmed:true,submittedAtPreserved:saved.submitted_at===account.fields.registration_submitted_at.value,remarkReadbackVerified:saved.remark.includes(observationId),networkState:'released'};
}catch(error){await db.query('ROLLBACK').catch(()=>{});receipt.error=String(error);process.exitCode=1;}
finally{receipt.endedAt=new Date().toISOString();await writeFile('D:/CodexData/CodexDownloads/ios-network-evidence/ios-resume-ban-reconcile.json',JSON.stringify(receipt,null,2));db.release();await pool.end();console.log(JSON.stringify(receipt));}
