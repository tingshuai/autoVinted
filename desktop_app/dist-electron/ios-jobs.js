import { randomUUID, createHash } from 'node:crypto';
import { fieldValue, registrationEligibility } from './registration-eligibility.js';
import { getNetworkPairs, isCompletePair, networkPairKey } from './network-config.js';
export async function claimIosJob(db, country, udid, ownerDeviceId, ownerInstanceId, accountId) {
    if (country !== 'GB')
        throw new Error('当前真机流程仅验收英国站。');
    if (!/^(?:[a-f\d]{40}|[a-f\d]{8}-[a-f\d]{16})$/i.test(udid))
        throw new Error('iOS 设备编号无效。');
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        const pairs = await getNetworkPairs(client, country);
        const { rows: [configuration] } = await client.query('SELECT ios_fixed_pair_key FROM country_config WHERE country_code=$1', [country]);
        const pairKey = configuration?.ios_fixed_pair_key ?? null;
        if (!pairKey)
            throw new Error('当前国家尚未指定 iOS 首轮固定刷新链接。');
        const pair = pairs.find(candidate => candidate.refreshUrl &&
            (isCompletePair(candidate) ? networkPairKey(candidate) :
                createHash('sha256').update('ios-fixed:' + candidate.refreshUrl).digest('hex')) === pairKey);
        if (!pair)
            throw new Error('iOS 首轮固定刷新链接已从系统配置中移除。');
        if (accountId !== undefined) {
            const { rows: [account] } = await client.query(`SELECT fields,registration_route,bitbrowser_window_id,ios_device_udid
        FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [country, accountId]);
            if (!account)
                throw new Error('所选邮箱账号不存在或已停用。');
            if (account.bitbrowser_window_id || account.registration_route === 'bit') {
                throw new Error('该账号已绑定比特路线。');
            }
            if (account.registration_route === 'review')
                throw new Error('账号注册路线待核实。');
            if (account.ios_device_udid && account.ios_device_udid.toLowerCase() !== udid.toLowerCase()) {
                throw new Error('该账号已绑定另一台 iOS 设备。');
            }
            const eligibility = registrationEligibility(account.fields ?? {});
            if (eligibility === 'registered')
                throw new Error('该账号已注册，不得再次提交。');
            if (eligibility === 'review' && account.registration_route !== 'ios') {
                throw new Error('该账号提交记录待核实，不能选择 iOS 路线。');
            }
            if (account.registration_route === null) {
                if (eligibility !== 'eligible')
                    throw new Error('该账号没有明确的未注册证据。');
                const changed = await client.query(`UPDATE email_accounts SET registration_route='ios'
          WHERE country_code=$1 AND id=$2 AND registration_route IS NULL`, [country, accountId]);
                if (!changed.rowCount)
                    throw new Error('账号注册路线被其他任务占用。');
            }
            if (eligibility === 'review' && !fieldValue(account.fields ?? {}, 'registration_attempt')) {
                throw new Error('该账号缺少本次 iOS 注册尝试的检查点。');
            }
        }
        const id = randomUUID();
        await client.query(`INSERT INTO desktop_ios_jobs
      (id,country_code,account_id,udid,pair_key,action,status,phase,owner_device_id,owner_instance_id)
      VALUES($1,$2,$3,$4,$5,$6,'running',$9,$7,$8)`, [id, country, accountId ?? null, udid, pairKey, accountId === undefined ? 'environment.refresh' : 'vinted.google_register',
            ownerDeviceId, ownerInstanceId, accountId === undefined ? 'task-two' : 'task-one']);
        await client.query('COMMIT');
        return { id, country, accountId, udid, pair, pairKey, phase: accountId === undefined ? 'task-two' : 'task-one' };
    }
    catch (error) {
        await client.query('ROLLBACK');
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
    WHERE id=$1 AND status='running' RETURNING id`, [job.id, phase, runId ?? null]);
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
