import { registrationStartReason } from './registration-policy.js';
export { registrationStartReason } from './registration-policy.js';
import { attemptKeys } from './registration-attempt.js';
/** One transaction is the only authority for both routes and all start buttons. */
export async function beginRegistrationTask(client, country, accountId, route, deviceId, id) {
    await client.query('SELECT pg_advisory_xact_lock(631292702)');
    const { rows: [account] } = await client.query(`SELECT * FROM email_accounts
    WHERE country_code=$1 AND id=$2 FOR UPDATE`, [country, accountId]);
    const reason = registrationStartReason(account);
    if (reason)
        throw new Error(reason);
    const { rows: [busy] } = await client.query(`SELECT
    EXISTS(SELECT 1 FROM desktop_registration_tasks WHERE country_code=$1 AND account_id=$2 AND status='running') OR
    EXISTS(SELECT 1 FROM desktop_ios_jobs WHERE country_code=$1 AND account_id=$2 AND status='running') OR
    EXISTS(SELECT 1 FROM desktop_network_windows n WHERE country_code=$1 AND account_id=$2 AND NOT retired AND owner_pid<>0
      AND NOT EXISTS(SELECT 1 FROM desktop_registration_tasks t WHERE t.id=n.run_token AND t.status='finished')
      AND $3::text<>'注册失败') AS busy`, [country, accountId, account.fields?.shop_status?.value ?? '']);
    if (busy?.busy)
        throw new Error('该账号已有任务执行中；失联任务须先复核，不能重复注册');
    await client.query(`INSERT INTO desktop_registration_tasks(id,country_code,account_id,route,device_id,snapshot,owner_pid,original_account_id)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$3)`, [id, country, accountId, route, deviceId, JSON.stringify(account), process.pid]);
    if (account.bitbrowser_window_id) {
        if (!account.bitbrowser_device_id)
            throw new Error('旧窗口设备归属不明，须先核实');
        await client.query(`INSERT INTO desktop_retired_windows(country_code,account_id,device_id,window_id,delete_profile)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(device_id,window_id) DO NOTHING`, [country, accountId, account.bitbrowser_device_id, account.bitbrowser_window_id,
            account.fields?.registration_unregistered_confirmed?.value === 'true']);
    }
    await client.query(`UPDATE desktop_network_windows SET retired=true,keep_open=false
    WHERE country_code=$1 AND account_id=$2 AND NOT retired`, [country, accountId]);
    await client.query("SELECT set_config('autovinted.registration_task',$1,true)", [id]);
    // Existing execution adapters use account fields as a projection of this
    // attempt. The independent task snapshot above preserves the original whole.
    const { rows: [updated] } = await client.query(`UPDATE email_accounts SET registration_task_id=$3,registration_route=$4,
    bitbrowser_window_id=NULL,bitbrowser_window_seq=NULL,bitbrowser_device_id=NULL,ios_device_udid=NULL,
    registration_network_pair_key=NULL,
    fields=jsonb_set(jsonb_set(fields-$5::text[],'{shop_status}',
      jsonb_build_object('label','店铺状态','value','未注册'),true),'{ad_phone_number}',
      jsonb_build_object('label','AD/手机编号','value',NULL::text),true)
    WHERE country_code=$1 AND id=$2 RETURNING *`, [country, accountId, id, route, attemptKeys]);
    return updated;
}
/** A transaction-local fence also rejects writes from older client versions. */
export async function registrationTaskContext(client, country, accountId, expected) {
    const { rows: [account] } = await client.query(`SELECT registration_task_id FROM email_accounts
    WHERE country_code=$1 AND id=$2 FOR UPDATE`, [country, accountId]);
    if (expected && account?.registration_task_id !== expected)
        throw new Error('账号任务已变化，拒绝旧任务继续执行');
    if (expected) {
        const { rowCount } = await client.query("SELECT 1 FROM desktop_registration_tasks WHERE id=$1 AND status='running'", [expected]);
        if (!rowCount)
            throw new Error('本次注册任务已结束');
    }
    if (account?.registration_task_id)
        await client.query("SELECT set_config('autovinted.registration_task',$1,true)", [account.registration_task_id]);
}
export async function finishRegistrationTask(db, id, outcome, detail = '', recorderIds = []) {
    await db.query(`UPDATE desktop_registration_tasks t SET status='finished',outcome=$2,detail=$3,
    result=to_jsonb(a),recorder_ids=$4::jsonb,finished_at=now()
    FROM email_accounts a WHERE t.id=$1 AND t.status='running' AND a.registration_task_id=t.id`, [id, outcome, detail, JSON.stringify(recorderIds)]);
}
/** The owner has verified its old process is gone. Missing submission markers
 * are safe only when no pre-click attempt marker exists. iOS records its
 * completed click later; an attempt without that acknowledgement is uncertain. */
export async function recoverRegistrationTasks(db, deviceId, processRunning) {
    const { rows } = await db.query(`SELECT id,owner_pid FROM desktop_registration_tasks WHERE device_id=$1 AND status='running'`, [deviceId]);
    for (const row of rows) {
        if (processRunning(row.owner_pid))
            continue;
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const { rows: [account] } = await client.query('SELECT id,country_code FROM email_accounts WHERE registration_task_id=$1 FOR UPDATE', [row.id]);
            if (account) {
                await registrationTaskContext(client, account.country_code, account.id, row.id);
                await client.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object(
          'shop_status',jsonb_build_object('value',CASE WHEN NULLIF(fields->'registration_submitted_at'->>'value','') IS NULL AND NULLIF(fields->'registration_attempt'->>'value','') IS NULL AND NULLIF(fields->'registration_password_attempt'->>'value','') IS NULL THEN '注册失败' ELSE '未知' END),
          'registration_failure_kind',jsonb_build_object('value',CASE WHEN NULLIF(fields->'registration_submitted_at'->>'value','') IS NULL AND NULLIF(fields->'registration_attempt'->>'value','') IS NULL AND NULLIF(fields->'registration_password_attempt'->>'value','') IS NULL THEN 'pre-submission' ELSE NULL END))
          WHERE registration_task_id=$1 AND COALESCE(fields->'registration_confirmed'->>'value','false')<>'true'
          AND fields->'shop_status'->>'value' IN ('未注册','待复核','未知','注册失败')`, [row.id]);
                await finishRegistrationTask(client, row.id, 'interrupted', '已核实本机旧主进程退出；按持久化提交证据恢复');
            }
            await client.query('COMMIT');
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
            client.release();
        }
    }
}
/** Cleanup touches only the retired resource, never the account's new binding. */
export async function cleanRetiredWindows(db, deviceId, api, step = (_action, operation) => operation()) {
    const { rows } = await db.query(`SELECT * FROM desktop_retired_windows WHERE device_id=$1 AND status='pending' ORDER BY id`, [deviceId]);
    for (const row of rows) {
        try {
            await step(`清理失效窗口 ${row.window_id}（账号 ${row.account_id}）`, async () => {
                const { rowCount } = await db.query(`SELECT 1 FROM email_accounts WHERE bitbrowser_device_id=$1 AND bitbrowser_window_id=$2`, [deviceId, row.window_id]);
                if (rowCount)
                    throw new Error('窗口已被当前账号绑定，停止清理');
                await api.close(row.window_id);
                if (await api.pids(row.window_id))
                    throw new Error('旧窗口进程仍存在');
                if (row.delete_profile)
                    await api.delete(row.window_id);
                await db.query(`DELETE FROM desktop_network_windows WHERE device_id=$1 AND window_id=$2 AND retired`, [deviceId, row.window_id]);
                await db.query(`UPDATE desktop_retired_windows SET status='done',detail='已核实旧进程退出并释放占用',cleaned_at=now() WHERE id=$1`, [row.id]);
            });
        }
        catch (error) {
            await db.query('UPDATE desktop_retired_windows SET detail=$2 WHERE id=$1', [row.id, error instanceof Error ? error.message : String(error)]);
        }
    }
}
