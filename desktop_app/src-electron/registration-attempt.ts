import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { canAutomaticallyStartRegistration, classifyRegistrationRetry } from './registration-retry.js';
import { fieldValue } from './registration-eligibility.js';

export const attemptKeys = ['registration_submitted_at','registration_attempt','registration_password_attempt',
  'registration_rejected','registration_response_status','registration_response_path','registration_response_at',
  'registration_unregistered_confirmed','registration_cleanup_submission_at','registration_cleanup_state',
  'registration_cleanup_window_id','registration_cleanup_completed_at','registration_candidate_login_rejected',
  'registration_failure_kind','registration_failure_job_id','registration_review_job_id','email_code_requested_at'];
export const utcRetryRemark = (message:string) => `[${new Date().toISOString().slice(0,19).replace('T',' ')} UTC] ${message}`;

type RegistrationState = {
  fields?: Parameters<typeof fieldValue>[0] | null;
  registration_route: string | null;
};

/** A restored queue entry is checked against its current persisted state at dispatch. */
export async function requireSchemaForRegistrationRetry(client: Pick<PoolClient, 'query'>,
  account: RegistrationState, route: 'bit' | 'ios') {
  const fields = account.fields ?? {};
  const hasHistory = attemptKeys.some(key => Boolean(fieldValue(fields, key)));
  const changingRoute = account.registration_route != null && account.registration_route !== route;
  if (!hasHistory && !changingRoute && canAutomaticallyStartRegistration(fields)) return;

  const { rows } = await client.query(`SELECT
    has_table_privilege(current_user, to_regclass('desktop_registration_attempt_history'), 'SELECT')
    AND has_table_privilege(current_user, to_regclass('desktop_registration_attempt_history'), 'INSERT')
    AND EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgrelid = to_regclass('email_accounts') AND tgname = 'desktop_account_route_guard'
        AND tgenabled IN ('O','A') AND tgfoid = to_regprocedure('desktop_guard_account_route()')
        AND position('safe_route_reselection' in pg_get_functiondef(tgfoid)) > 0) AS ready`);
  if (rows[0]?.ready !== true) throw new Error('注册重试未启动：数据库迁移 012 尚未就绪。');
}

export async function archiveRegistrationAttempt(client: Pick<PoolClient,'query'>, country:string,
  accountId:string|number, account:{fields:Record<string,unknown>;registration_route:string|null;
    bitbrowser_window_id?:string|null;bitbrowser_window_seq?:string|null;bitbrowser_device_id?:string|null;
    ios_device_udid?:string|null;registration_network_pair_key?:string|null}) {
  const fields=account.fields ?? {};
  const snapshot:Record<string,unknown>=Object.fromEntries(['shop_status','registration_remark','registration_retry_manual_only',...attemptKeys]
    .filter(key=>key in fields).map(key=>[key,fields[key]]));
  for(const [key,old] of Object.entries({previous_window_id:account.bitbrowser_window_id,
    previous_window_seq:account.bitbrowser_window_seq,previous_device_id:account.bitbrowser_device_id,
    previous_ios_udid:account.ios_device_udid,previous_network_pair_key:account.registration_network_pair_key})) {
    if(old) snapshot[key]={value:old};
  }
  const id=randomUUID();
  await client.query(`INSERT INTO desktop_registration_attempt_history(id,country_code,account_id,original_account_id,registration_route,snapshot)
    VALUES($1,$2,$3,$3,$4,$5::jsonb)`,[id,country,accountId,account.registration_route,JSON.stringify(snapshot)]);
  return id;
}

/** Called inside the same transaction that reserves the account's network or
 * iOS job. The shared advisory lock serializes both routes across desktops. */
export async function prepareRegistrationAttempt(client: Pick<PoolClient,'query'>, country: string,
  accountId: string | number, route: 'bit' | 'ios', allowRetry: boolean) {
  await client.query('SELECT pg_advisory_xact_lock(631292702)');
  const {rows:[account]}=await client.query(`SELECT fields,registration_route,bitbrowser_window_id,
    bitbrowser_window_seq,bitbrowser_device_id,ios_device_udid,registration_network_pair_key
    FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`,[country,accountId]);
  if (!account) throw new Error('邮箱账号不存在或已停用');
  const fields=account.fields ?? {};
  const explicitEligibility=classifyRegistrationRetry(fields);
  const eligibility=allowRetry ? explicitEligibility :
    (canAutomaticallyStartRegistration(fields) ? 'eligible' : explicitEligibility==='registered' ? 'registered' : 'review');
  if (eligibility==='registered') throw new Error('该账号已确认注册，不得重新提交注册');
  if (eligibility!=='eligible') throw new Error('注册结果不明，须人工核实后再处理');
  if (account.registration_route==='review' && !allowRetry) throw new Error('账号注册路线待核实');
  const hasOldAttempt=attemptKeys.some(key=>Boolean(fieldValue(fields,key)));
  const changing=account.registration_route!==null && account.registration_route!==route;
  if ((hasOldAttempt || changing) && !allowRetry) throw new Error('历史注册尝试必须由用户手动选择后重试');
  await requireSchemaForRegistrationRetry(client, account, route);
  let archiveId:string|undefined;
  if (hasOldAttempt || changing) {
    if (account.bitbrowser_window_id || account.bitbrowser_window_seq || account.bitbrowser_device_id ||
        account.ios_device_udid || account.registration_network_pair_key) {
      throw new Error('旧窗口、设备或网络绑定尚未解除，不能重新选择路线');
    }
    const {rows:[occupancy]}=await client.query(`SELECT
      EXISTS(SELECT 1 FROM desktop_network_windows WHERE country_code=$1 AND account_id=$2) AS bit,
      EXISTS(SELECT 1 FROM desktop_ios_jobs WHERE country_code=$1 AND account_id=$2
        AND (status='running' OR network_state<>'released')) AS ios`,[country,accountId]);
    if (occupancy?.bit || occupancy?.ios) throw new Error('账号的旧任务或网络仍被占用，等待释放');
    archiveId=await archiveRegistrationAttempt(client,country,accountId,account);
  }
  if (hasOldAttempt || account.registration_route!==route) {
    const {rows:[updated]}=await client.query(`UPDATE email_accounts SET registration_route=$3,
      fields=(CASE WHEN $5::boolean THEN jsonb_set(fields-$4::text[],'{shop_status}',
        jsonb_build_object('label','店铺状态','value','未注册'),true) ELSE fields END) ||
        CASE WHEN $6::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('registration_retry_manual_only',jsonb_build_object('value','true')) END ||
        CASE WHEN $6::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('registration_remark',
          jsonb_build_object('label','备注','value',concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),$6::text))) END
      WHERE country_code=$1 AND id=$2 RETURNING fields`,
    [country,accountId,route,hasOldAttempt ? attemptKeys : [],hasOldAttempt,
      archiveId ? utcRetryRemark(`旧注册尝试已归档 ${archiveId}；用户选择 ${route==='bit'?'比特浏览器':'iOS'} 路线重新启动。`) : null]);
    if (!updated) throw new Error('更新注册路线失败');
    return {fields:updated.fields,archived:hasOldAttempt || changing};
  }
  return {fields,archived:false};
}
