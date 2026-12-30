import { randomUUID, createHash } from 'node:crypto';
import { fieldValue } from './registration-eligibility.js';
import { getNetworkPairs, isCompletePair, isEnabledPair, networkPairKey, networkResourceKeys } from './network-config.js';
import { canContinueIosEmailVerification } from './ios-verification-eligibility.js';
import { canAutomaticallyStartRegistration, classifyRegistrationRetry } from './registration-retry.js';
import { prepareRegistrationAttempt } from './registration-attempt.js';
import { IosResourceUnavailable } from './ios-scheduler.js';
export async function resolveIosEmailVerification(db, country, accountId, lockAccount = false) {
    if (country !== 'GB' || !Number.isSafeInteger(accountId) || accountId < 1)
        throw new Error('请选择英国站有效的 iOS 邮箱账号。');
    const { rows: [account] } = await db.query(`SELECT fields,enabled,registration_route,ios_device_udid,bitbrowser_window_id
    FROM email_accounts WHERE country_code=$1 AND id=$2${lockAccount ? ' FOR UPDATE' : ''}`, [country, accountId]);
    if (!account || account.bitbrowser_window_id || !canContinueIosEmailVerification(account)) {
        throw new Error('仅已确认注册且待验证邮箱或验证邮箱失败的 iOS 账号可以继续邮箱验证。');
    }
    const submitted = fieldValue(account.fields, 'registration_submitted_at');
    if (!Number.isFinite(Date.parse(submitted)))
        throw new Error('缺少可信的原注册提交时间，不能选择恢复设备。');
    const { rows } = await db.query(`SELECT id,udid,pair_key,evidence
    FROM desktop_ios_jobs WHERE country_code=$1 AND account_id=$2 AND action='vinted.google_register'
    AND COALESCE(evidence->>'kind','registration')='registration' AND recorder_runs ? 'task-three'
    AND created_at <= $3::timestamptz AND updated_at >= $3::timestamptz ORDER BY created_at DESC`, [country, accountId, submitted]);
    const devices = new Set(rows.map(row => row.udid.toLowerCase()));
    const pairs = new Set(rows.map(row => row.pair_key));
    if (devices.size !== 1 || pairs.size !== 1 || !rows.length || !/^(?:[a-f\d]{40}|[a-f\d]{8}-[a-f\d]{16})$/i.test(rows[0].udid)) {
        throw new Error('原注册任务不能唯一确认设备及网络配置，停止恢复。');
    }
    const original = rows[0];
    if (account.ios_device_udid && account.ios_device_udid.toLowerCase() !== original.udid.toLowerCase()) {
        throw new Error('已绑定设备与可信原注册任务不一致，停止恢复。');
    }
    let previous = original.evidence?.mailbox_prepared?.taskId;
    const { rows: [mailRecovery] } = await db.query(`SELECT j.evidence,
    EXISTS(SELECT 1 FROM desktop_ios_jobs q WHERE q.country_code=$1 AND q.account_id=$2 AND lower(q.udid)=lower($3)
      AND q.pair_key=$4 AND q.evidence->'mailbox_quota'->>'code'='XINLAN_QUOTA_EXHAUSTED') AS had_quota
    FROM desktop_ios_jobs j WHERE j.country_code=$1 AND j.account_id=$2 AND lower(j.udid)=lower($3) AND j.pair_key=$4
      AND j.status<>'running' AND (j.evidence ? 'mailbox_prepared' OR j.evidence ? 'mailbox_quota')
    ORDER BY j.created_at DESC LIMIT 1`, [country, accountId, original.udid, original.pair_key]);
    if (mailRecovery?.had_quota)
        previous = mailRecovery.evidence?.mailbox_quota?.code === 'XINLAN_QUOTA_EXHAUSTED'
            ? undefined : mailRecovery.evidence?.mailbox_prepared?.taskId;
    const { rows: [completion] } = await db.query(`SELECT id FROM desktop_ios_jobs
    WHERE country_code=$1 AND account_id=$2 AND lower(udid)=lower($3) AND pair_key=$4
    AND status<>'running' AND evidence ? 'mail' ORDER BY created_at DESC LIMIT 1`, [country, accountId, original.udid, original.pair_key]);
    return { udid: original.udid, pairKey: original.pair_key, originalJobId: original.id,
        completionSourceJobId: completion?.id,
        previousMailboxTaskId: typeof previous === 'string' && /^[a-f\d-]{36}$/i.test(previous) ? previous : undefined };
}
export async function claimIosEmailVerificationJob(db, country, accountId, ownerDeviceId, ownerInstanceId) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        const context = await resolveIosEmailVerification(client, country, accountId, true);
        const pairs = await getNetworkPairs(client, country);
        const pair = pairs.find(candidate => candidate.refreshUrl && (isCompletePair(candidate) ? networkPairKey(candidate) :
            createHash('sha256').update('ios-fixed:' + candidate.refreshUrl).digest('hex')) === context.pairKey);
        if (!pair)
            throw new Error('原注册网络配置已移除，须恢复原配置才能继续邮箱验证。');
        if (!isEnabledPair(pair))
            throw new IosResourceUnavailable('原注册网络配置未勾选，勾选后才能继续邮箱验证。');
        const id = randomUUID();
        await client.query(`INSERT INTO desktop_ios_jobs
      (id,country_code,account_id,udid,pair_key,action,status,phase,owner_device_id,owner_instance_id,evidence,network_state,network_snapshot,resource_keys)
      VALUES($1,$2,$3,$4,$5,'vinted.google_register','running','email-verification',$6,$7,$8::jsonb,'held',$9::jsonb,$10)`, [id, country, accountId, context.udid, context.pairKey, ownerDeviceId, ownerInstanceId,
            JSON.stringify({ kind: 'email-verification', original_job_id: context.originalJobId,
                ...(context.completionSourceJobId ? { completion_source_job_id: context.completionSourceJobId } : {}) }),
            JSON.stringify(pair), isCompletePair(pair) ? networkResourceKeys(pair) : []]);
        await client.query('COMMIT');
        return { id, country, accountId, udid: context.udid, pair, pairKey: context.pairKey, phase: 'email-verification', kind: 'email-verification',
            originalJobId: context.originalJobId, previousMailboxTaskId: context.previousMailboxTaskId, completionSourceJobId: context.completionSourceJobId };
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
export async function claimIosJob(db, country, udid, ownerDeviceId, ownerInstanceId, accountId, allowRetry = false) {
    if (country !== 'GB')
        throw new Error('当前真机流程仅验收英国站。');
    if (!/^(?:[a-f\d]{40}|[a-f\d]{8}-[a-f\d]{16})$/i.test(udid))
        throw new Error('iOS 设备编号无效。');
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        const configured = await getNetworkPairs(client, country);
        const pairs = configured.filter(pair => isCompletePair(pair) && isEnabledPair(pair));
        const { rows: used } = await client.query(`SELECT pair_key,resource_keys FROM desktop_network_windows
      UNION ALL SELECT pair_key,resource_keys FROM desktop_ios_jobs WHERE status='running' OR network_state<>'released'`);
        const { rows: devices } = await client.query(`SELECT id FROM desktop_ios_jobs WHERE lower(udid)=lower($1)
      AND (status='running' OR network_state<>'released')`, [udid]);
        if (devices.length)
            throw new IosResourceUnavailable('该手机仍被任务或未完成的网络收尾占用。');
        let requiredKey;
        if (accountId !== undefined) {
            const { rows: [account] } = await client.query(`SELECT fields,registration_route,bitbrowser_window_id,ios_device_udid,registration_network_pair_key
        FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [country, accountId]);
            if (!account)
                throw new Error('所选邮箱账号不存在或已停用。');
            if (account.bitbrowser_window_id || (!allowRetry && account.registration_route === 'bit')) {
                throw new Error('该账号已绑定比特路线。');
            }
            if (account.registration_route === 'review' && !allowRetry)
                throw new Error('账号注册路线待核实。');
            if (account.ios_device_udid && account.ios_device_udid.toLowerCase() !== udid.toLowerCase()) {
                throw new Error('该账号已绑定另一台 iOS 设备。');
            }
            const explicitEligibility = classifyRegistrationRetry(account.fields ?? {});
            const eligibility = allowRetry ? explicitEligibility :
                (canAutomaticallyStartRegistration(account.fields ?? {}) ? 'eligible' : explicitEligibility === 'registered' ? 'registered' : 'review');
            if (eligibility === 'registered')
                throw new Error('该账号已注册，不得再次提交。');
            const { rows: activeAccount } = await client.query(`SELECT id FROM desktop_ios_jobs
        WHERE country_code=$1 AND account_id=$2 AND status='running'`, [country, accountId]);
            if (activeAccount.length)
                throw new IosResourceUnavailable('该账号已有 iOS 任务，等待该任务结束。');
            if (eligibility !== 'eligible')
                throw new Error('该账号提交记录待核实，禁止重新注册。');
            requiredKey = account.registration_network_pair_key ?? undefined;
        }
        if (!configured.some(isCompletePair))
            throw new Error('请先保存完整的刷新链接和 SOCKS5 配置。');
        if (requiredKey && !configured.some(pair => isCompletePair(pair) && networkPairKey(pair) === requiredKey)) {
            throw new Error('账号原注册网络配置已移除，须恢复原配置。');
        }
        if (!pairs.length || requiredKey && !pairs.some(pair => networkPairKey(pair) === requiredKey)) {
            throw new IosResourceUnavailable('所需网络配置未勾选，勾选后才能分配。');
        }
        const pair = pairs.find(candidate => {
            const key = networkPairKey(candidate), resources = networkResourceKeys(candidate);
            return (!requiredKey || key === requiredKey) && !used.some(row => row.pair_key === key ||
                row.resource_keys?.some((resource) => resources.includes(resource)));
        });
        if (!pair)
            throw new IosResourceUnavailable(requiredKey ? '原网络配置仍在使用，等待释放。' : '暂无空闲刷新链接和 SOCKS5，等待释放。');
        if (accountId !== undefined)
            await prepareRegistrationAttempt(client, country, accountId, 'ios', allowRetry);
        const pairKey = networkPairKey(pair);
        const id = randomUUID();
        await client.query(`INSERT INTO desktop_ios_jobs
      (id,country_code,account_id,udid,pair_key,action,status,phase,owner_device_id,owner_instance_id,network_state,network_snapshot,resource_keys,evidence)
      VALUES($1,$2,$3,$4,$5,$6,'running',$9,$7,$8,'held',$10::jsonb,$11,$12::jsonb)`, [id, country, accountId ?? null, udid, pairKey, accountId === undefined ? 'environment.refresh' : 'vinted.google_register',
            ownerDeviceId, ownerInstanceId, accountId === undefined ? 'task-two' : 'task-one',
            JSON.stringify(pair), networkResourceKeys(pair), JSON.stringify({ network_pair_row: configured.indexOf(pair) + 1 })]);
        await client.query('COMMIT');
        return { id, country, accountId, udid, pair, pairKey, pairRow: configured.indexOf(pair) + 1, phase: accountId === undefined ? 'task-two' : 'task-one' };
    }
    catch (error) {
        await client.query('ROLLBACK');
        const failure = error;
        if (failure.code === '23505' ||
            failure.code === 'P0001' && /占用/.test(failure.message ?? ''))
            throw new IosResourceUnavailable('账号、手机或网络配置正由另一任务占用，等待释放。');
        throw error;
    }
    finally {
        client.release();
    }
}
export async function setIosJobPhase(db, job, phase, runId) {
    const changed = await db.query(`UPDATE desktop_ios_jobs SET phase=$2,
    recorder_runs=CASE WHEN $3::text IS NULL THEN recorder_runs
      ELSE recorder_runs || jsonb_build_object($2::text,$3::text) END
    WHERE id=$1 AND (status='running' OR network_state<>'released') RETURNING id`, [job.id, phase, runId ?? null]);
    if (!changed.rowCount)
        throw new Error('iOS 任务已结束，不能继续执行。');
    job.phase = phase;
}
export async function finishIosJob(db, job, status, detail = '') {
    await db.query(`UPDATE desktop_ios_jobs SET status=$2,detail=$3,phase='finished'
    WHERE id=$1 AND status='running'`, [job.id, status, detail.slice(0, 500)]);
}
export async function recoverOwnIosJobs(db, ownerDeviceId, ownerInstanceId) {
    await db.query(`UPDATE desktop_ios_jobs SET status='interrupted',phase='finished',detail='桌面端上次退出时任务未完成'
    WHERE owner_device_id=$1 AND owner_instance_id<>$2 AND status='running'`, [ownerDeviceId, ownerInstanceId]);
}
export async function releaseIosNetwork(db, job, disconnected, detail = '') {
    const state = disconnected ? 'released' : 'blocked';
    await db.query(`UPDATE desktop_ios_jobs SET network_state=$2,
    evidence=evidence || jsonb_build_object('network_cleanup',COALESCE(evidence->'network_cleanup','{}'::jsonb) || $3::jsonb)
    WHERE id=$1 AND status<>'running' AND network_state<>'released'`, [job.id, state, JSON.stringify({ disconnected, detail, checkedAt: new Date().toISOString() })]);
}
