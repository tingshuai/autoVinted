import type { Pool } from 'pg';
import type { IosJob } from './ios-jobs.js';
import type { RecorderService } from './recorder-service.js';
import { createHash } from 'node:crypto';
import { utcRetryRemark } from './registration-attempt.js';

/** Failure details belong to the account even after registration is confirmed.
 * Run inside the caller's account-locked registration-task transaction. */
export async function saveIosFailureRemark(db:Pick<Pool,'query'>,job:IosJob,status:string,
  detail:string,phase?:string,recorderRunId?:string) {
  if(job.accountId===undefined || !['failed','blocked','interrupted'].includes(status) || !detail.trim())return false;
  const marker=`iOS 任务 ${job.id} 失败原因`;
  const entry=utcRetryRemark(`${marker}：${detail.trim()}；阶段 ${phase||job.phase}；`+
    `${recorderRunId?`Recorder ${recorderRunId}`:'缺少该阶段 Recorder 编号'}。`);
  const result=await db.query(`UPDATE email_accounts a SET fields=jsonb_set(a.fields,'{registration_remark}',
      jsonb_build_object('label','备注','value',concat_ws(E'\\n',
        NULLIF(a.fields->'registration_remark'->>'value',''),$3::text)),true)
    FROM desktop_ios_jobs j
    WHERE a.country_code=$1 AND a.id=$2 AND a.registration_route='ios'
      AND j.id=$4 AND j.country_code=a.country_code AND j.account_id=a.id
      AND lower(j.udid)=lower($5) AND j.pair_key=$6 AND j.status=$7
      AND (a.ios_device_udid IS NULL OR lower(a.ios_device_udid)=lower(j.udid))
      AND (a.registration_task_id IS NULL OR a.registration_task_id=$8::uuid)
      AND position($9::text in COALESCE(a.fields->'registration_remark'->>'value',''))=0
    RETURNING a.id`,
    [job.country,job.accountId,entry,job.id,job.udid,job.pairKey,status,
      job.kind==='email-verification'?job.originalJobId??null:job.id,marker]);
  return Boolean(result.rowCount);
}

/** A failed native-email form is retryable only when the completed,
 * account-bound recording proves that this form was never submitted. */
export async function provenIosFormPreSubmissionFailure(recorder:Pick<RecorderService,'request'>,
  job:IosJob,runId:string):Promise<boolean> {
  try {
    const run=await recorder.request<any>('GET','/runs/'+runId);
    const labels=typeof run.labels_json==='string'?JSON.parse(run.labels_json):run.labels_json;
    if(run.id!==runId || !['failed','blocked'].includes(run.status) ||
      run.device_id!==createHash('sha256').update(job.udid.toLowerCase()).digest('hex').slice(0,24) ||
      !Array.isArray(labels) || !labels.includes('cycle:'+job.id) ||
      !labels.includes('action:vinted.google_register')) return false;
    const steps=await recorder.request<any[]>('GET','/steps?run_id='+runId);
    if(!Array.isArray(steps) || steps.some(step=>step.run_id!==runId || step.status==='running')) return false;
    const select=steps.find(step=>step.action==='Choose Vinted email and password registration method' && step.status==='passed');
    const failed=steps.find(step=>step.status==='failed' && step.seq>select?.seq &&
      ['Fill Vinted email registration credentials and random username',
        'Save row-bound Vinted username checkpoint',
        'Prepare shared mailbox before registration submission'].includes(step.action) &&
      typeof step.error_type==='string' && step.error_type.trim() &&
      typeof step.error_message==='string' && step.error_message.trim());
    return Boolean(select && failed && !steps.some(step=>step.action==='Submit Vinted email registration' ||
      step.action==='Continue Vinted signup after selecting the suggested name and both options'));
  } catch { return false; }
}

/** A stopped iOS attempt with a persisted submission remains in manual review.
 * Never replace a confirmed registration or the separately recorded challenge outcome. */
export async function saveUncertainIosOutcome(db:Pick<Pool,'query'>,job:IosJob,status:string,
  phase:string|undefined,recorderRunId?:string,recorder?:Pick<RecorderService,'request'>) {
  if (job.accountId===undefined || job.kind==='email-verification' || !['failed','blocked'].includes(status)) return false;
  const beforeRegistration=phase==='task-one'||phase==='task-two'||
    Boolean(phase==='task-three' && recorder && recorderRunId && await provenIosFormPreSubmissionFailure(recorder,job,recorderRunId));
  const beforeRemark=utcRetryRemark(`iOS ${phase||'注册任务'}${phase==='task-three'?'在填写资料或准备邮箱时失败':'前置阶段未通过'}；已核实未提交注册；`+
    `${recorderRunId ? `Recorder ${recorderRunId}` : `任务 ${job.id}，缺少该阶段 Recorder 编号`}。`);
  const reviewRemark=utcRetryRemark(`iOS ${phase||'注册任务'}未完成；注册结果未确认，需人工核实；`+
    `${recorderRunId ? `Recorder ${recorderRunId}` : `任务 ${job.id}，缺少该阶段 Recorder 编号`}。`);
  const noRecordedAttempt=`NOT EXISTS (SELECT 1 FROM jsonb_each(fields) AS f(name,entry)
    WHERE name IN ('registration_attempt','registration_submitted_at','registration_password_attempt',
      'registration_rejected','registration_response_status','registration_response_path','registration_response_at',
      'registration_unregistered_confirmed','registration_cleanup_state','registration_review_job_id',
      'email_code_requested_at','registration_date')
      AND NULLIF(btrim(entry->>'value'),'') IS NOT NULL)`;
  const result=await db.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object(
      'shop_status',CASE WHEN $5::boolean AND ${noRecordedAttempt}
          THEN jsonb_build_object('label','店铺状态','value','注册失败')
        WHEN fields->'shop_status'->>'value'='注册失败' THEN fields->'shop_status'
        ELSE jsonb_build_object('label','店铺状态','value','未知') END,
      'registration_remark',jsonb_build_object('label','备注','value',
        concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),
          CASE WHEN $5::boolean AND ${noRecordedAttempt}
            THEN $3::text ELSE $6::text END))) ||
      CASE WHEN $5::boolean AND ${noRecordedAttempt}
        THEN jsonb_build_object('registration_failure_kind',jsonb_build_object('value','pre-submission'),
          'registration_failure_job_id',jsonb_build_object('value',$4::text))
        ELSE jsonb_build_object('registration_review_job_id',jsonb_build_object('value',$4::text)) END
    WHERE country_code=$1 AND id=$2 AND registration_route='ios'
      AND COALESCE(fields->'registration_confirmed'->>'value','false')<>'true'
      AND COALESCE(fields->'registration_review_job_id'->>'value','')<>$4::text
      AND COALESCE(fields->'registration_failure_job_id'->>'value','')<>$4::text
      AND COALESCE(fields->'shop_status'->>'value','') IN ('未注册','待复核','未知','注册失败')
      RETURNING id`,
  [job.country,job.accountId,beforeRemark,job.id,beforeRegistration,reviewRemark]);
  return Boolean(result.rowCount);
}
