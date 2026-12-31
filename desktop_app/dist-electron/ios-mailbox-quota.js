/** A vendor-confirmed quota failure is a handled iOS waiting outcome. */
import { createHash } from 'node:crypto';
import { registrationTaskContext } from './registration-tasks.js';
import { XINLAN_QUOTA_CODE, isXinlanQuotaError } from './xinlan-ms-quota.js';
export { XINLAN_QUOTA_CODE, isXinlanQuotaError } from './xinlan-ms-quota.js';
const reason = (scope) => `${scope === 'ms_helper' ? '心蓝 MS 邮箱辅助插件' : scope === 'http_api' ? '心蓝 HTTP API 插件' : '心蓝收信服务'}额度不足，请充值后继续邮箱验证。`;
const decode = (s) => typeof s?.evidence_json === 'string' ? JSON.parse(s.evidence_json) : s?.evidence_json;
export async function saveIosMailboxQuota(db, job, error, operation) {
    if (!isXinlanQuotaError(error) || !Number.isSafeInteger(job.accountId))
        throw new Error('没有明确的心蓝额度不足接口错误。');
    const scope = ['ms_helper', 'http_api'].includes(error.quotaScope ?? '') ? error.quotaScope : 'unknown';
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const { rows: [live] } = await client.query(`SELECT status,network_state,evidence FROM desktop_ios_jobs
      WHERE id=$1 AND country_code=$2 AND account_id=$3 AND lower(udid)=lower($4) AND pair_key=$5 FOR UPDATE`, [job.id, job.country, job.accountId, job.udid, job.pairKey]);
        if (live?.status !== 'running' || live.network_state !== 'held')
            throw new Error('额度失败不属于当前有效 iOS 占用。');
        const { rows: [row] } = await client.query(`SELECT fields,registration_route,ios_device_udid FROM email_accounts
      WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [job.country, job.accountId]);
        if (!row || row.registration_route !== 'ios' || row.ios_device_udid && row.ios_device_udid.toLowerCase() !== job.udid.toLowerCase()) {
            throw new Error('额度失败的账号或原设备已变化。');
        }
        await registrationTaskContext(client, job.country, job.accountId, job.kind === 'email-verification' ? undefined : job.id);
        const fields = row.fields ?? {}, registered = fields.registration_confirmed?.value === 'true';
        const pending = registered && fields.verification_email_completed?.value !== 'true'
            && ['待验证邮箱', '验证邮箱失败', '已注册'].includes(fields.shop_status?.value);
        const observed = error.quotaObservation;
        const observation = observed?.source === 'live-ms-plugin-controls' && observed.remaining === 0 && (observed.enabled === true || observed.enabled === null)
            && observed.sharedClientMatched === true && observed.changedControls === 0
            ? { source: observed.source, total: observed.total, remaining: 0, enabled: observed.enabled, pid: observed.pid,
                observedAtUtc: observed.observedAtUtc, sharedClientMatched: true, changedControls: 0 } : undefined;
        const evidence = { code: XINLAN_QUOTA_CODE, scope, message: error.message || reason(scope), operation, atUtc: new Date().toISOString(),
            registrationConfirmed: registered, emailPending: pending, handled: false,
            ...(observation ? { observation } : {}) };
        if (!live.evidence?.mailbox_quota) {
            const entry = `[${evidence.atUtc.slice(0, 19).replace('T', ' ')} UTC] ${evidence.message} ${pending ? '保留待验证邮箱和注册事实' : registered ? '保留已核实账号状态' : '本次尚未确认注册，保留原账号状态'}；停止本次取码及重发，正常收尾。任务 ${job.id}`;
            await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2`, [job.country, job.accountId, JSON.stringify({ ...(pending ? { shop_status: { label: '店铺状态', value: '待验证邮箱' } } : {}),
                    registration_remark: { label: '备注', value: [fields.registration_remark?.value, entry].filter(Boolean).join('\n') } })]);
            await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('mailbox_quota',$2::jsonb)
        WHERE id=$1 AND status='running'`, [job.id, JSON.stringify(evidence)]);
        }
        await client.query('COMMIT');
        return live.evidence?.mailbox_quota ?? evidence;
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
export async function completeIosMailboxQuota(db, job, recorder, payload) {
    if (![payload.runId, payload.stepId].every(id => typeof id === 'string' && /^[a-f\d-]{36}$/i.test(id)))
        throw new Error('额度收尾证据编号无效。');
    const { rows: [live] } = await db.query(`SELECT status,evidence,recorder_runs FROM desktop_ios_jobs
    WHERE id=$1 AND country_code=$2 AND account_id=$3 AND lower(udid)=lower($4) AND pair_key=$5`, [job.id, job.country, job.accountId, job.udid, job.pairKey]);
    const quota = live?.evidence?.mailbox_quota;
    if (live?.status !== 'running' || quota?.code !== XINLAN_QUOTA_CODE || !recorder
        || ![live.recorder_runs?.['task-three'], live.recorder_runs?.['email-verification']].includes(payload.runId)) {
        throw new Error('缺少本次接口实际返回的额度不足证据。');
    }
    const run = await recorder.request('GET', '/runs/' + payload.runId);
    const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
    if (run.id !== payload.runId || run.status !== 'running' || run.device_id !== createHash('sha256').update(job.udid.toLowerCase()).digest('hex').slice(0, 24)
        || !Array.isArray(labels) || !labels.includes('cycle:' + job.id))
        throw new Error('额度收尾的设备或运行归属不一致。');
    const steps = await recorder.request('GET', '/steps?run_id=' + payload.runId);
    const step = steps.find(s => s.id === payload.stepId && s.run_id === payload.runId && s.status === 'passed'
        && s.action === 'End iOS email processing for exhausted Xinlan quota');
    if (!step || decode(step)?.quota_exhausted !== true || decode(step)?.new_code_requested !== false
        || decode(step)?.email_completion_confirmed !== false)
        throw new Error('额度不足后的停止取码证据不完整。');
    const { rows: [account] } = await db.query(`SELECT fields,registration_route,ios_device_udid,enabled FROM email_accounts WHERE country_code=$1 AND id=$2`, [job.country, job.accountId]);
    if (!account?.enabled || account.registration_route !== 'ios' || account.ios_device_udid && account.ios_device_udid.toLowerCase() !== job.udid.toLowerCase()) {
        throw new Error('额度收尾时账号、路线或设备已变化。');
    }
    if (quota.emailPending && (account?.fields?.shop_status?.value !== '待验证邮箱' || account.fields.registration_confirmed?.value !== 'true')) {
        throw new Error('额度不足后的待验证邮箱状态读回不一致。');
    }
    const saved = await db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('mailbox_quota',$2::jsonb)
    WHERE id=$1 AND status='running' RETURNING id`, [job.id, JSON.stringify({ ...quota, handled: true, runId: payload.runId, stepId: payload.stepId })]);
    if (!saved.rowCount)
        throw new Error('额度收尾未能持久保存到当前任务。');
    return { saved: true, quota_exhausted: true, shop_status: account?.fields?.shop_status?.value, registration_confirmed: quota.registrationConfirmed };
}
