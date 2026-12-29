import type { Pool } from 'pg';
import type { BitBrowserApi } from './adapters.js';
import type { RegistrationStepRunner } from './registration.js';
import { fieldValue, registrationEligibility } from './registration-eligibility.js';
import { formatRemarkEntry } from './registration-result.js';
import { closeAccountWindow } from './window-cleanup.js';

type Owner = { country: string; row: string | number; windowId: string; deviceId: string };
type Account = { fields: Record<string, { value?: string | null }>; registration_route: string;
  bitbrowser_window_id: string | null; bitbrowser_device_id: string | null };
type Api = Pick<BitBrowserApi, 'list' | 'post' | 'pids' | 'close'>;

/** A rejected login never establishes this proof. Keep original submissions as
 * historical evidence so an unregistered result cannot silently requeue itself. */
export function assertUnregisteredCleanupProof(account: Account, owner: Owner) {
  const fields = account.fields;
  if (account.registration_route !== 'bit' || account.bitbrowser_window_id !== owner.windowId
      || account.bitbrowser_device_id !== owner.deviceId) throw new Error('未注册窗口清理的国家、账号、设备或绑定已变化');
  if (registrationEligibility(fields) === 'registered') throw new Error('账号已有注册事实，禁止删除绑定窗口');
  if (['shop_name','shop_password','registration_date'].some(key => Boolean(fieldValue(fields, key)))) {
    throw new Error('账号存在既有注册资料，不能按未注册清理窗口');
  }
  if (fieldValue(fields, 'registration_unregistered_confirmed') !== 'true'
      || fieldValue(fields, 'registration_rejected') !== 'session-blocked-http-403'
      || fieldValue(fields, 'registration_response_status') !== '403'
      || fieldValue(fields, 'registration_response_path') !== '/web/api/auth/email-register'
      || !fieldValue(fields, 'registration_submitted_at')
      || fieldValue(fields, 'registration_cleanup_submission_at') !== fieldValue(fields, 'registration_submitted_at')
      || !['pending','failed'].includes(fieldValue(fields, 'registration_cleanup_state'))) {
    throw new Error('缺少同一次注册被明确拒绝的完整证据，保留绑定与窗口');
  }
}

export async function cleanupUnregisteredWindow(db: Pick<Pool, 'query'>, api: Api, owner: Owner,
  step: RegistrationStepRunner = (_name, operation) => operation()) {
  if (!/^[a-zA-Z0-9-]+$/.test(owner.windowId)) throw new Error('窗口ID无效');
  const values = [owner.country, owner.row, owner.windowId, owner.deviceId];
  const read = async () => {
    const { rows: [account] } = await db.query<Account>(`SELECT fields,registration_route,bitbrowser_window_id,bitbrowser_device_id
      FROM email_accounts WHERE country_code=$1 AND id=$2`, values.slice(0, 2));
    if (!account) throw new Error('邮箱账号不存在');
    if (!account.bitbrowser_window_id && fieldValue(account.fields, 'registration_cleanup_state') === 'deleted'
        && fieldValue(account.fields, 'registration_cleanup_window_id') === owner.windowId) return null;
    assertUnregisteredCleanupProof(account, owner);
    const conflict = await db.query(`SELECT 1 FROM email_accounts WHERE bitbrowser_window_id=$3 AND bitbrowser_device_id=$4
      AND (country_code,id) IS DISTINCT FROM ($1::text,$2::bigint) LIMIT 1`, values);
    if (conflict.rowCount) throw new Error('窗口存在其他账号归属，禁止删除');
    return account;
  };
  const before = await step('核实同次注册拒绝证据与窗口独占归属', read);
  if (!before) return { deleted: true, recovered: true };
  try {
    await step('关闭未注册窗口并核实进程已退出', async () => {
      const profiles = await api.list();
      if (profiles.some(profile => String(profile.id) === owner.windowId)) await closeAccountWindow(api, owner.windowId);
      else if (await api.pids(owner.windowId)) throw new Error('窗口配置不存在但进程仍存活，保留占用');
    });
    await step('再次核实归属后删除本次未注册窗口配置', async () => {
      await read();
      const profiles = await api.list();
      if (profiles.some(profile => String(profile.id) === owner.windowId)) {
        let deletionError: unknown;
        try { await api.post('/browser/delete', { id: owner.windowId }); }
        catch (error) { deletionError = error; }
        // A timed-out delete is resolved by inventory, never by blindly deleting again.
        if ((await api.list()).some(profile => String(profile.id) === owner.windowId)) {
          throw deletionError ?? new Error('删除请求已返回，但窗口配置仍存在');
        }
      }
      if (await api.pids(owner.windowId)) throw new Error('删除后仍检测到窗口进程，保留绑定');
    });
    await step('线上解除窗口和网络绑定并追加收尾备注', async () => {
      const patch = { registration_cleanup_state: { value: 'deleted' },
        registration_cleanup_window_id: { value: owner.windowId }, registration_cleanup_completed_at: { value: new Date().toISOString() },
        shop_status: { label: '店铺状态', value: '未注册' }, ad_phone_number: { label: 'AD/手机编号', value: null } };
      const remark = formatRemarkEntry(`本次注册未成功；已关闭并删除窗口 ${owner.windowId}，已解除窗口及网络绑定；保留原提交、候选信息和 Recorder，不重复提交。`);
      const saved = await db.query(`UPDATE email_accounts SET bitbrowser_window_id=NULL,bitbrowser_window_seq=NULL,
        bitbrowser_device_id=NULL,registration_network_pair_key=NULL,fields=fields || $5::jsonb ||
        jsonb_build_object('registration_remark',jsonb_build_object('label','备注','value',
          concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),$6::text)))
        WHERE country_code=$1 AND id=$2 AND bitbrowser_window_id=$3 AND bitbrowser_device_id=$4
          AND COALESCE(fields->'registration_confirmed'->>'value','false')<>'true'
          AND fields->'registration_unregistered_confirmed'->>'value'='true'
          AND fields->'registration_rejected'->>'value'='session-blocked-http-403'
          AND fields->'registration_cleanup_submission_at'->>'value'=fields->'registration_submitted_at'->>'value'
        RETURNING id`, [...values, JSON.stringify(patch), remark]);
      if (!saved.rowCount) throw new Error('窗口已删除，但线上绑定未成功解除；保留清理记录供恢复');
      await db.query(`DELETE FROM desktop_network_windows WHERE country_code=$1 AND account_id=$2
        AND window_id=$3 AND device_id=$4`, values);
    });
    await step('通过线上数据库读回确认解除绑定和清理结果', async () => {
      if (await read()) throw new Error('线上读回仍存在窗口绑定');
    });
    return { deleted: true, recovered: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.query(`UPDATE email_accounts SET fields=fields || $5::jsonb ||
      jsonb_build_object('registration_remark',jsonb_build_object('label','备注','value',
        concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),$6::text)))
      WHERE country_code=$1 AND id=$2 AND bitbrowser_window_id=$3 AND bitbrowser_device_id=$4`,
    [...values, JSON.stringify({ registration_cleanup_state: { value: 'failed' }, registration_cleanup_window_id: { value: owner.windowId } }),
      formatRemarkEntry(`未注册窗口清理未完成，保留绑定与占用；${message}`)]);
    throw error;
  }
}
