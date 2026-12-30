import { archiveRegistrationAttempt, attemptKeys, requireSchemaForRegistrationRetry, utcRetryRemark } from './registration-attempt.js';
import { classifyRegistrationRetry } from './registration-retry.js';
import { closeAccountWindow } from './window-cleanup.js';
export class RetryResourceUnavailable extends Error {
}
/** Retire a conclusively failed Bit attempt while preserving its profile and
 * evidence. Call only for a user-initiated retry on the profile's own PC. */
export async function retireFailedBitAttempt(db, api, country, accountId, deviceId, route, isRunActive, ownerRunning, step = (_name, operation) => operation(), recorderRunId) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        const { rows: [account] } = await client.query(`SELECT fields,registration_route,bitbrowser_window_id,
      bitbrowser_window_seq,bitbrowser_device_id,ios_device_udid,registration_network_pair_key
      FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [country, accountId]);
        if (!account)
            throw new Error('邮箱账号不存在或已停用');
        if (!account.bitbrowser_window_id) {
            await client.query('COMMIT');
            return null;
        }
        if (account.registration_route !== 'bit' || account.bitbrowser_device_id !== deviceId) {
            throw new Error('旧窗口不在本机或账号归属不匹配，不能切换注册路线');
        }
        if (classifyRegistrationRetry(account.fields ?? {}) !== 'eligible' ||
            account.fields?.shop_status?.value !== '注册失败') {
            throw new Error('旧窗口的注册结果不能确认失败，保留原绑定');
        }
        await requireSchemaForRegistrationRetry(client, account, route);
        const { rows: leases } = await client.query(`SELECT window_id,device_id,run_token,owner_pid,
      retain_until>statement_timestamp() AS retained FROM desktop_network_windows
      WHERE country_code=$1 AND account_id=$2 FOR UPDATE`, [country, accountId]);
        if (leases.length > 1 || leases.some(lease => lease.device_id !== deviceId ||
            lease.window_id !== account.bitbrowser_window_id || lease.retained ||
            isRunActive(String(lease.run_token)) || (lease.owner_pid && ownerRunning(Number(lease.owner_pid))))) {
            throw new RetryResourceUnavailable('旧窗口任务或网络保留期尚未结束，等待释放');
        }
        const { rows: [ios] } = await client.query(`SELECT EXISTS(SELECT 1 FROM desktop_ios_jobs
      WHERE country_code=$1 AND account_id=$2 AND (status='running' OR network_state<>'released')) AS busy`, [country, accountId]);
        if (ios?.busy)
            throw new RetryResourceUnavailable('账号的 iOS 任务或网络仍被占用');
        const windowId = String(account.bitbrowser_window_id);
        await step('关闭旧失败窗口并核实进程退出', async () => {
            await closeAccountWindow(api, windowId);
            const result = await api.post('/browser/pids/alive', { ids: [windowId] });
            if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data))
                throw new Error('无法核实旧窗口进程状态');
            const pid = result.data[windowId];
            if (pid !== undefined && pid !== null && pid !== 0 && pid !== '0')
                throw new Error('旧窗口进程仍存在，保留绑定');
        });
        const archiveId = await step('准备归档旧尝试及窗口归属，等待事务提交', () => archiveRegistrationAttempt(client, country, accountId, account));
        if (leases.length) {
            const removed = await client.query(`DELETE FROM desktop_network_windows WHERE country_code=$1 AND account_id=$2
        AND device_id=$3 AND window_id=$4 AND run_token=$5 AND owner_pid=$6 RETURNING account_id`, [country, accountId, deviceId, windowId, leases[0].run_token, leases[0].owner_pid]);
            if (!removed.rowCount)
                throw new Error('旧网络占用已变化，保留窗口绑定');
        }
        const updated = await client.query(`UPDATE email_accounts SET registration_route=$3,bitbrowser_window_id=NULL,
      bitbrowser_window_seq=NULL,bitbrowser_device_id=NULL,registration_network_pair_key=NULL,
      fields=jsonb_set(jsonb_set(fields-$4::text[],'{shop_status}',
        jsonb_build_object('label','店铺状态','value','未注册'),true),'{ad_phone_number}',
        jsonb_build_object('label','AD/手机编号','value',NULL::text),true) ||
        jsonb_build_object('registration_retry_manual_only',jsonb_build_object('value','true')) ||
        jsonb_build_object('registration_remark',jsonb_build_object('label','备注','value',
          concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),$7::text)))
      WHERE country_code=$1 AND id=$2 AND bitbrowser_window_id=$5 AND bitbrowser_device_id=$6 RETURNING id`, [country, accountId, route, attemptKeys, windowId, deviceId, utcRetryRemark(`明确注册失败；旧窗口 ${windowId} 已关闭并解除绑定，配置保留；尝试归档 ${archiveId}${recorderRunId ? `；Recorder ${recorderRunId}` : ''}；用户选择 ${route === 'bit' ? '比特浏览器' : 'iOS'} 路线。`)]);
        if (!updated.rowCount)
            throw new Error('旧窗口绑定已变化，未切换路线');
        await client.query('COMMIT');
        return { windowId, archiveId };
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
