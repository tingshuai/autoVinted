/** Persistence for the iOS post-email-ban branch. Never dispatches a bit task. */
import { createHash } from 'node:crypto';
import { registrationTaskContext } from './registration-tasks.js';
const digest = (value) => createHash('sha256').update(value.normalize('NFC').replace(/\s+/g, ' ').trim()).digest('hex');
const uuid = (value) => typeof value === 'string' && /^[a-f\d-]{36}$/i.test(value);
const decode = (step) => typeof step?.evidence_json === 'string' ? JSON.parse(step.evidence_json) : step?.evidence_json;
const remark = (text) => `[${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC] ${text}`;
export class IosAppealBridge {
    db;
    job;
    recorder;
    constructor(db, job, recorder) {
        this.db = db;
        this.job = job;
        this.recorder = recorder;
    }
    async saveVisibleBan(payload) {
        if (!this.recorder || this.job.country !== 'GB' || !this.job.accountId || !uuid(payload.runId) || !uuid(payload.stepId)) {
            throw new Error('缺少本账号邮箱验证未完成时的封禁证据。');
        }
        const { rows: [current] } = await this.db.query(`SELECT id,country_code,account_id,udid,pair_key,status,network_state,recorder_runs,evidence
      FROM desktop_ios_jobs WHERE id=$1 AND status='running'`, [this.job.id]);
        if (!current || current.country_code !== this.job.country || String(current.account_id) !== String(this.job.accountId)
            || current.udid?.toLowerCase() !== this.job.udid.toLowerCase() || current.pair_key !== this.job.pairKey
            || current.network_state !== 'held' || ![current.recorder_runs?.['task-three'], current.recorder_runs?.['email-verification']].includes(payload.runId)) {
            throw new Error('封禁现场的当前账号、设备、网络或运行归属不一致。');
        }
        const device = createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24);
        const read = async (runId, cycle, active = false) => {
            const run = await this.recorder.request('GET', '/runs/' + runId);
            const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
            if (run.id !== runId || run.device_id !== device || !Array.isArray(labels) || !labels.includes('cycle:' + cycle)
                || !(active ? ['running'] : ['running', 'passed', 'blocked', 'failed', 'interrupted']).includes(run.status)) {
                throw new Error('封禁或原已接受注册的 Recorder 归属不匹配。');
            }
            return this.recorder.request('GET', '/steps?run_id=' + runId);
        };
        const steps = await read(payload.runId, this.job.id, true);
        const notice = steps.find(s => s.id === payload.stepId && s.run_id === payload.runId && s.status === 'passed'
            && s.action === 'Record explicit iOS account ban without confirmed email completion');
        const seen = decode(notice);
        if (!notice || seen?.account_ban_visible !== true || seen.notice !== 'Your account is blocked'
            || seen.email_completion_confirmed !== false)
            throw new Error('未核实邮箱验证未完成时的明确账号封禁标题。');
        let source = current, acceptedSteps = steps, acceptedRun = String(payload.runId);
        if (this.job.kind === 'email-verification') {
            const sourceId = current.evidence?.original_job_id;
            if (!uuid(sourceId) || sourceId !== this.job.originalJobId)
                throw new Error('缺少原注册任务关联。');
            const { rows: [original] } = await this.db.query(`SELECT id,country_code,account_id,udid,pair_key,recorder_runs,created_at
        FROM desktop_ios_jobs WHERE id=$1 AND country_code=$2 AND account_id=$3 AND lower(udid)=lower($4)
          AND pair_key=$5 AND status<>'running'`, [sourceId, this.job.country, this.job.accountId, this.job.udid, this.job.pairKey]);
            const { rowCount: intervening } = await this.db.query(`SELECT 1 FROM desktop_ios_jobs WHERE lower(udid)=lower($1)
        AND created_at>(SELECT created_at FROM desktop_ios_jobs WHERE id=$2) AND id<>$3
        AND (country_code<>$4 OR account_id IS DISTINCT FROM $5::bigint) LIMIT 1`, [this.job.udid, sourceId, this.job.id, this.job.country, this.job.accountId]);
            if (!original || intervening || !uuid(original.recorder_runs?.['task-three']))
                throw new Error('原设备会话已被其他账号使用或缺少原注册证据。');
            const resume = steps.find(s => s.status === 'passed' && s.seq < notice.seq
                && s.action === 'Confirm accepted registration before continuing the original iOS email session'
                && decode(s)?.registration_confirmed === true && decode(s)?.registration_submit_attempted === false
                && decode(s)?.automatic_login_attempted === false);
            if (!resume)
                throw new Error('当前恢复任务未核实原账号且未重新登录或注册。');
            source = original;
            acceptedRun = original.recorder_runs['task-three'];
            acceptedSteps = await read(acceptedRun, source.id);
        }
        const accepted = acceptedSteps.find(s => s.status === 'passed' && s.run_id === acceptedRun
            && s.action === 'Confirm accepted iOS registration in shared account'
            && decode(s)?.registration_confirmed === true && decode(s)?.username_checkpoint_matched === true
            && decode(s)?.email_verification_visible === true && (source.id !== this.job.id || s.seq < notice.seq));
        if (!accepted)
            throw new Error('缺少本账号已接受注册、实际店铺名和邮箱页的原始证据。');
        const db = await this.db.connect();
        try {
            await db.query('BEGIN');
            const { rows: [live] } = await db.query(`SELECT status,network_state FROM desktop_ios_jobs WHERE id=$1 FOR UPDATE`, [this.job.id]);
            const { rows: [row] } = await db.query(`SELECT fields,registration_route,ios_device_udid,registration_network_pair_key
        FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [this.job.country, this.job.accountId]);
            const fields = row?.fields ?? {};
            if (live?.status !== 'running' || live.network_state !== 'held' || row?.registration_route !== 'ios'
                || row.ios_device_udid && row.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase()
                || row.registration_network_pair_key !== this.job.pairKey || fields.registration_confirmed?.value !== 'true'
                || !fields.registration_submitted_at?.value || !fields.shop_name?.value)
                throw new Error('写回封禁前原账号或占用已变化。');
            await registrationTaskContext(db, this.job.country, this.job.accountId, this.job.kind === 'email-verification' ? undefined : this.job.id);
            const proof = { runId: payload.runId, stepId: payload.stepId, accountId: this.job.accountId, udid: this.job.udid,
                stage: 'email-completion-unconfirmed', sourceJobId: source.id, acceptedRunId: acceptedRun, acceptedStepId: accepted.id };
            const status = fields.shop_status?.value === '已申诉' ? '已申诉' : '已封禁';
            if (current.evidence?.account_ban?.stepId === payload.stepId && !['已封禁', '已申诉'].includes(fields.shop_status?.value)) {
                throw new Error('原封禁已保存但账号状态已变化，停止重复写回。');
            }
            if (current.evidence?.account_ban?.stepId !== payload.stepId) {
                const entry = remark(`iOS 已确认注册后、邮箱验证尚未核实完成时明确显示 Your account is blocked；保存封禁并接续官方申诉，保留邮箱未验证事实。Recorder ${payload.runId}/${payload.stepId}`);
                await db.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2`, [this.job.country, this.job.accountId, JSON.stringify({ shop_status: { label: '店铺状态', value: status },
                        registration_remark: { label: '备注', value: [fields.registration_remark?.value, entry].filter(Boolean).join('\n') } })]);
                await db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('account_ban',$2::jsonb) WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify(proof)]);
            }
            const { rows: [saved] } = await db.query(`SELECT fields,ios_device_udid FROM email_accounts WHERE country_code=$1 AND id=$2`, [this.job.country, this.job.accountId]);
            if (saved?.fields?.shop_status?.value !== status || saved.fields.registration_confirmed?.value !== 'true'
                || saved.fields.registration_submitted_at?.value !== fields.registration_submitted_at.value)
                throw new Error('封禁结果线上读回未通过。');
            await db.query('COMMIT');
            return { saved: true, shop_status: status };
        }
        catch (error) {
            await db.query('ROLLBACK');
            throw error;
        }
        finally {
            db.release();
        }
    }
    async context(db = this.db, lock = false) {
        if (this.job.country !== 'GB' || !this.job.accountId)
            throw new Error('iOS 申诉只支持本次英国站账号。');
        const { rows: [job] } = await db.query(`SELECT id,country_code,account_id,udid,pair_key,status,network_state,recorder_runs,evidence
      FROM desktop_ios_jobs WHERE id=$1 AND status='running'${lock ? ' FOR UPDATE' : ''}`, [this.job.id]);
        if (!job || job.country_code !== this.job.country || String(job.account_id) !== String(this.job.accountId)
            || job.udid?.toLowerCase() !== this.job.udid.toLowerCase() || job.pair_key !== this.job.pairKey
            || !['held', 'active'].includes(job.network_state))
            throw new Error('申诉的账号、手机或原网络占用已变化。');
        const { rows: [row] } = await db.query(`SELECT email,fields,registration_route,ios_device_udid
      FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled${lock ? ' FOR UPDATE' : ''}`, [this.job.country, this.job.accountId]);
        const fields = row?.fields ?? {};
        const ban = job.evidence?.account_ban;
        if (!row || row.registration_route !== 'ios' || row.ios_device_udid && row.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase()
            || fields.registration_confirmed?.value !== 'true' || !fields.registration_submitted_at?.value
            || !['已封禁', '已申诉'].includes(fields.shop_status?.value) || !fields.shop_name?.value
            || !uuid(ban?.runId) || !uuid(ban?.stepId)
            || ![job.recorder_runs?.['task-three'], job.recorder_runs?.['email-verification']].includes(ban.runId)
            || !(ban.stage === 'email-completion-unconfirmed' ? uuid(ban.acceptedRunId) && uuid(ban.acceptedStepId) && uuid(ban.sourceJobId) :
                uuid(ban.inputStepId) && job.evidence?.mail_strictly_verified === true && job.evidence?.mail_digit_length === 6)
            || String(ban.accountId) !== String(this.job.accountId) || ban.udid?.toLowerCase() !== this.job.udid.toLowerCase()) {
            throw new Error('缺少同一账号本次验证码提交后已保存的明确封禁证据。');
        }
        return { job, row, fields, decisionKey: `ios-account-ban:${ban.runId}:${ban.stepId}`,
            attempt: fields.ios_appeal_attempt ?? null };
    }
    async proof(payload, context, action) {
        if (!this.recorder || !uuid(payload.runId) || !uuid(payload.stepId)
            || context.job.recorder_runs?.appeal !== payload.runId)
            throw new Error('缺少本次 iOS 申诉 Recorder。');
        const run = await this.recorder.request('GET', '/runs/' + payload.runId);
        const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
        if (run.id !== payload.runId || !['running', 'passed'].includes(run.status)
            || run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24)
            || !Array.isArray(labels) || !labels.includes('cycle:' + this.job.id))
            throw new Error('申诉证据的手机或任务周期不匹配。');
        const steps = await this.recorder.request('GET', '/steps?run_id=' + payload.runId);
        const step = steps.find(s => s.id === payload.stepId && s.run_id === payload.runId && s.status === 'passed' && s.action === action);
        const evidence = decode(step);
        if (!step || evidence?.decision_key !== context.decisionKey || evidence?.current_account_continuity !== true) {
            throw new Error('申诉现场尚未核实同一封禁决定与当前账号。');
        }
        return { step, evidence, steps };
    }
    async transaction(fn) {
        const db = await this.db.connect();
        try {
            await db.query('BEGIN');
            const c = await this.context(db, true);
            await registrationTaskContext(db, this.job.country, this.job.accountId, this.job.kind === 'email-verification' ? undefined : this.job.id);
            const result = await fn(db, c);
            await db.query('COMMIT');
            return result;
        }
        catch (error) {
            await db.query('ROLLBACK');
            throw error;
        }
        finally {
            db.release();
        }
    }
    async request(method, payload) {
        if (method === 'appeal-save-visible-ban')
            return this.saveVisibleBan(payload);
        const c = await this.context();
        if (method === 'appeal-context')
            return { accountId: this.job.accountId, country: this.job.country, udid: this.job.udid,
                email: c.row.email, shopName: c.fields.shop_name.value, decisionKey: c.decisionKey, attempt: c.attempt,
                alreadyConfirmed: c.attempt?.confirmed === true && c.fields.shop_status.value === '已申诉' };
        if (method === 'appeal-attempt') {
            const body = typeof payload.body === 'string' ? payload.body.trim() : '';
            if (body.length < 100 || body.length > 1900 || /[\[\]{}]/.test(body))
                throw new Error('申诉正文无效。');
            const proof = await this.proof(payload, c, 'Verify iOS appeal form and complete body before single submission');
            const bodyDigest = digest(body), noticeDigest = String(payload.noticeDigest);
            if (!/^[a-f\d]{64}$/.test(noticeDigest) || proof.evidence.notice_digest !== noticeDigest
                || proof.evidence.body_digest !== bodyDigest || proof.evidence.body_readback_verified !== true
                || proof.evidence.official_notice_verified !== true || proof.evidence.submit_enabled !== true) {
                throw new Error('缺少官方通知、正文回读及可用提交按钮的完整证据。');
            }
            return this.transaction(async (db, now) => {
                if (now.attempt) {
                    if (now.attempt.decisionKey !== now.decisionKey || now.attempt.bodyDigest !== bodyDigest || now.attempt.noticeDigest !== noticeDigest) {
                        throw new Error('已有另一申诉尝试，禁止覆盖或重复提交。');
                    }
                    return { created: false, attempt: now.attempt };
                }
                if (now.fields.shop_status.value === '已申诉')
                    throw new Error('已申诉账号不得再次提交。');
                const attempt = { decisionKey: now.decisionKey, noticeDigest, body, bodyDigest, jobId: this.job.id,
                    udid: this.job.udid, country: this.job.country, accountId: this.job.accountId,
                    attemptedAt: new Date().toISOString(), proof: { runId: payload.runId, stepId: payload.stepId }, confirmed: false };
                const entry = remark(`iOS 官方申诉已保存单次提交检查点；回执核实前保留已封禁。Recorder ${payload.runId}/${payload.stepId}`);
                await db.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2`, [this.job.country, this.job.accountId, JSON.stringify({ ios_appeal_attempt: attempt,
                        registration_remark: { label: '备注', value: [now.fields.registration_remark?.value, entry].filter(Boolean).join('\n') } })]);
                return { created: true, attempt };
            });
        }
        if (method === 'appeal-complete') {
            const attempt = c.attempt;
            if (!attempt || attempt.decisionKey !== c.decisionKey || attempt.country !== this.job.country
                || String(attempt.accountId) !== String(this.job.accountId) || attempt.udid?.toLowerCase() !== this.job.udid.toLowerCase()) {
                throw new Error('缺少本账号本决定的原申诉尝试。');
            }
            const proof = await this.proof(payload, c, 'Verify the matching iOS official support receipt');
            if (proof.evidence.body_digest !== attempt.bodyDigest || proof.evidence.notice_digest !== attempt.noticeDigest
                || proof.evidence.outgoing_body_matches !== true || proof.evidence.official_support_sender !== true
                || proof.evidence.support_acknowledgement !== true)
                throw new Error('客服回执与原通知或完整申诉正文不匹配。');
            const submits = proof.steps.filter(s => s.status === 'passed' && s.seq < proof.step.seq
                && s.action === 'Submit the saved iOS appeal exactly once' && decode(s)?.explicit_submit_clicks === 1
                && decode(s)?.decision_key === c.decisionKey && decode(s)?.body_digest === attempt.bodyDigest);
            if (submits.length !== 1 && !(submits.length === 0 && proof.evidence.restoring_saved_attempt === true
                && attempt.proof.runId !== payload.runId))
                throw new Error('缺少本次单次提交或原有提交的恢复核查证据。');
            return this.transaction(async (db, now) => {
                if (now.attempt?.bodyDigest !== attempt.bodyDigest || now.attempt?.decisionKey !== c.decisionKey)
                    throw new Error('原申诉尝试已变化。');
                if (!now.attempt.confirmed) {
                    const updated = { ...now.attempt, confirmed: true, confirmedAt: new Date().toISOString(), receipt: { runId: payload.runId, stepId: payload.stepId } };
                    const entry = remark(`iOS 封禁分支已完成官方申诉；完整正文及对应客服回执已核实，保留原邮箱验证事实，未认定解封或手机号验证。Recorder ${payload.runId}/${payload.stepId}`);
                    await db.query(`UPDATE email_accounts SET fields=fields || $3::jsonb,ios_device_udid=$4 WHERE country_code=$1 AND id=$2`, [this.job.country, this.job.accountId, JSON.stringify({ ios_appeal_attempt: updated,
                            shop_status: { label: '店铺状态', value: '已申诉' }, ad_phone_number: { label: '窗口编号', value: this.job.udid },
                            registration_remark: { label: '备注', value: [now.fields.registration_remark?.value, entry].filter(Boolean).join('\n') } }), this.job.udid]);
                    await db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('ios_appeal',$2::jsonb) WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify({ decisionKey: c.decisionKey, bodyDigest: attempt.bodyDigest, noticeDigest: attempt.noticeDigest,
                            receipt: { runId: payload.runId, stepId: payload.stepId }, confirmed: true, phoneGateReached: false })]);
                }
                const { rows: [saved] } = await db.query(`SELECT fields,ios_device_udid FROM email_accounts WHERE country_code=$1 AND id=$2`, [this.job.country, this.job.accountId]);
                if (saved?.fields?.shop_status?.value !== '已申诉' || saved.fields.ios_appeal_attempt?.confirmed !== true
                    || saved.fields.registration_confirmed?.value !== 'true' || saved.ios_device_udid?.toLowerCase() !== this.job.udid.toLowerCase()) {
                    throw new Error('iOS 申诉结果线上读回未通过。');
                }
                return { saved: true, verified: true, shop_status: '已申诉' };
            });
        }
        if (method === 'appeal-failure') {
            if (!uuid(payload.runId) || c.job.recorder_runs?.appeal !== payload.runId)
                throw new Error('申诉失败记录不属于本次任务。');
            const reason = String(payload.reason ?? '申诉未完成').slice(0, 400);
            return this.transaction(async (db, now) => {
                if (now.job.evidence?.ios_appeal_failure?.runId !== payload.runId) {
                    const entry = remark(`iOS 封禁申诉未完成：${reason}；保留注册事实、封禁及原尝试，不重复提交。Recorder ${payload.runId}`);
                    await db.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2`, [this.job.country, this.job.accountId, JSON.stringify({ registration_remark: { label: '备注', value: [now.fields.registration_remark?.value, entry].filter(Boolean).join('\n') } })]);
                    await db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('ios_appeal_failure',$2::jsonb) WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify({ runId: payload.runId, reason })]);
                }
                return { saved: true };
            });
        }
        throw new Error('不支持的 iOS 申诉请求。');
    }
}
