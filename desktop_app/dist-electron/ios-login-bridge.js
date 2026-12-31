import { createHash } from 'node:crypto';
import { SharedXinlanMailbox } from './shared-mailbox.js';
import { fieldValue } from './registration-eligibility.js';
import { registrationTaskContext } from './registration-tasks.js';
const uuid = (v) => typeof v === 'string' && /^[a-f\d-]{36}$/i.test(v);
const evidence = (s) => typeof s?.evidence_json === 'string' ? JSON.parse(s.evidence_json) : s?.evidence_json;
/** Existing iOS Vinted login only. No registration, password generation or refresh RPC. */
export class IosLoginBridge {
    db;
    job;
    service;
    recorder;
    mailbox;
    taskId;
    constructor(db, job, service, recorder) {
        this.db = db;
        this.job = job;
        this.service = service;
        this.recorder = recorder;
        this.mailbox = new SharedXinlanMailbox(async (p) => {
            await this.current();
            if (p.operation === 'prepare') {
                const account = await this.account();
                if (p.email !== account.email)
                    throw new Error('登录取码邮箱与所选账号不一致');
                const prepared = await this.service.xinlanRequest('/xinlan/tasks', 'POST', {
                    requestId: p.taskRequestId, accountId: this.job.accountId, countryCode: this.job.country, purpose: 'login-activity'
                });
                if (!prepared.ready)
                    throw new Error('登录活动取码尚未准备好');
                this.taskId = prepared.id;
                await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('login_mailbox',$2::jsonb)
          WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify({ taskId: prepared.id, profileId: prepared.profileId, purpose: 'login-activity' })]);
                return prepared;
            }
            if (p.operation === 'code' && p.taskId === this.taskId)
                return this.service.xinlanRequest(`/xinlan/tasks/${this.taskId}/code`, 'POST', { requestedAfter: p.requestedAfter,
                    ...(p.sync === true ? { sync: true } : {}) });
            throw new Error('取码任务不属于本轮 iOS Vinted 登录');
        }, undefined, 13 * 60000, 2 * 60000, 'login-activity');
    }
    async current() {
        const { rows: [j] } = await this.db.query(`SELECT evidence,recorder_runs FROM desktop_ios_jobs
      WHERE id=$1 AND country_code=$2 AND account_id=$3 AND lower(udid)=lower($4) AND pair_key=$5
        AND action='vinted.login' AND status='running' AND network_state='held'`, [this.job.id, this.job.country, this.job.accountId, this.job.udid, this.job.pairKey]);
        if (!j)
            throw new Error('本轮 iOS 登录的账号、设备或网络占用已失效');
        return j;
    }
    async account() {
        const { rows: [a] } = await this.db.query(`SELECT email,fields,ios_device_udid FROM email_accounts
      WHERE id=$1 AND country_code=$2 AND registration_route='ios' AND enabled`, [this.job.accountId, this.job.country]);
        if (!a || fieldValue(a.fields, 'registration_confirmed') !== 'true' ||
            a.ios_device_udid && a.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase())
            throw new Error('已有 iOS 账号归属不匹配');
        a.email = a.email.trim().toLowerCase();
        return a;
    }
    async proof(p, action, status = 'running') {
        if (!uuid(p.runId) || !uuid(p.stepId))
            throw new Error('缺少 iOS 登录 Recorder 证据');
        const j = await this.current();
        if (j.recorder_runs?.login !== p.runId)
            throw new Error('登录证据不是本次运行');
        const run = await this.recorder.request('GET', '/runs/' + p.runId);
        const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
        if (run.flow_name !== 'iOS 端 Vinted 登录流程' || run.status !== 'running' ||
            run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) ||
            !Array.isArray(labels) || !labels.includes('cycle:' + this.job.id))
            throw new Error('登录运行与本设备或任务不匹配');
        const steps = await this.recorder.request('GET', '/steps?run_id=' + p.runId);
        const step = steps.find(s => s.id === p.stepId && s.run_id === p.runId && s.action === action && s.status === status);
        if (!step)
            throw new Error('登录证据步骤或状态不匹配');
        return { job: j, step, steps };
    }
    async request(method, p) {
        const j = await this.current();
        const a = await this.account();
        if (method === 'account')
            return { email: a.email, fields: Object.fromEntries(['shop_name', 'shop_password', 'shop_status', 'registration_confirmed'].map(k => [k, fieldValue(a.fields, k)])),
                session_context: { jobId: this.job.id, accountId: this.job.accountId, country: this.job.country, udid: this.job.udid, pairKey: this.job.pairKey },
                login_attempt: j.evidence?.login_attempt ?? null };
        if (method === 'login-prepare')
            return this.mailbox.prepare(a.email, () => this.current().then(() => { }));
        if (method === 'login-attempt') {
            const { steps, step } = await this.proof(p, 'Submit iOS Vinted existing login once');
            const typed = steps.find(s => s.status === 'passed' && s.seq < step.seq && s.action === 'Type and verify the saved iOS Vinted login credentials');
            if (evidence(typed)?.email_readback_verified !== true || evidence(typed)?.password_readback_verified !== true || !this.taskId)
                throw new Error('登录提交前缺少凭据回读或已准备的心蓝任务');
            const requestedAt = Date.now();
            const r = await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('login_attempt',$2::jsonb)
        WHERE id=$1 AND status='running' AND NOT(evidence?'login_attempt') RETURNING id`, [this.job.id,
                JSON.stringify({ requestedAt: new Date(requestedAt).toISOString(), mailboxTaskId: this.taskId, runId: p.runId, stepId: p.stepId })]);
            if (!r.rowCount)
                throw new Error('本轮已有登录提交尝试，停止重复登录');
            return { requestedAt, taskId: this.taskId };
        }
        if (method === 'login-code') {
            const requested = Date.parse(j.evidence?.login_attempt?.requestedAt ?? '');
            if (!Number.isFinite(requested) || j.evidence?.login_attempt?.mailboxTaskId !== this.taskId ||
                p.email !== a.email || Number(p.requestedAfter) !== requested)
                throw new Error('登录验证码缺少本次登录及邮箱归属证据');
            let receipt;
            const code = await this.mailbox.codeFor(a.email, {}, { requestedAfter: requested,
                platformUrl: this.job.country === 'GB' ? 'https://www.vinted.co.uk/' : 'https://www.vinted.it/',
                checkPage: () => this.current().then(() => { }), onReceipt: async ({ code: _code, ...value }) => {
                    receipt = value;
                    await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('login_mail_receipt',$2::jsonb)
            WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify(value)]);
                } });
            await this.current();
            return { code, receipt };
        }
        if (method === 'login-code-entry') {
            await this.proof(p, 'Record the single iOS Vinted login code entry attempt');
            const mail = j.evidence?.login_mail_receipt;
            if (!mail || mail.email !== a.email || mail.purpose !== 'login-activity' ||
                !Number.isFinite(Date.parse(mail.expiresAt)) || Date.parse(mail.expiresAt) <= Date.now() + 10000)
                throw new Error('登录码归属或有效期未核实，停止输入');
            const r = await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('login_code_entry_attempt',$2::jsonb)
        WHERE id=$1 AND status='running' AND NOT(evidence?'login_code_entry_attempt') AND NOT(evidence?'login_code_submission') RETURNING id`, [this.job.id, JSON.stringify({ attemptedAt: new Date().toISOString(), runId: p.runId, stepId: p.stepId })]);
            if (!r.rowCount)
                throw new Error('本轮已有登录码输入尝试，停止重复输入');
            return { saved: true };
        }
        if (method === 'login-code-submit') {
            const { steps, step } = await this.proof(p, 'Submit iOS Vinted login activity code once');
            const typed = steps.find(s => s.status === 'passed' && s.seq < step.seq && s.action === 'Type and verify the four-digit iOS Vinted login code');
            const mail = j.evidence?.login_mail_receipt;
            if (!j.evidence?.login_code_entry_attempt || !['verify-button', 'automatic-advance'].includes(String(p.mechanism)) ||
                evidence(typed)?.code_readback_verified !== true || !mail || mail.email !== a.email || mail.purpose !== 'login-activity' ||
                Date.parse(mail.expiresAt) <= Date.now() + 5000 || !Number.isFinite(Date.parse(mail.expiresAt)))
                throw new Error('登录码回读或当前有效期未核实，停止提交');
            const r = await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('login_code_submission',$2::jsonb)
        WHERE id=$1 AND status='running' AND NOT(evidence?'login_code_submission') RETURNING id`, [this.job.id,
                JSON.stringify({ attemptedAt: new Date().toISOString(), runId: p.runId, stepId: p.stepId, codeLength: 4, mechanism: p.mechanism,
                    entryAttemptAt: j.evidence.login_code_entry_attempt.attemptedAt })]);
            if (!r.rowCount)
                throw new Error('本轮已有登录验证码提交尝试，停止重复提交');
            return { saved: true };
        }
        if (method === 'login-result') {
            const { step, steps } = await this.proof(p, 'Record iOS Vinted login outcome', 'passed');
            const seen = evidence(step);
            const outcome = seen?.outcome;
            if (!['logged-in', 'email-verification', 'phone-verification', 'account-blocked'].includes(outcome))
                throw new Error('登录终态尚未识别');
            if (outcome === 'logged-in' && seen.protected_email_matched !== true)
                throw new Error('缺少登录后受保护邮箱归属证据');
            if (outcome !== 'logged-in' && !j.evidence?.login_attempt)
                throw new Error('受限页面不属于本轮已有账号登录');
            if (j.evidence?.login_code_submission && !steps.some(s => s.status === 'passed' && s.action === 'Submit iOS Vinted login activity code once'))
                throw new Error('登录验证码提交结果尚未与 Recorder 核实');
            const result = { outcome, loginCompleted: outcome === 'logged-in', activityVerificationAccepted: seen.activity_verification_accepted === true,
                protectedEmailMatched: seen.protected_email_matched === true, recordedAt: new Date().toISOString(), runId: p.runId, stepId: p.stepId };
            const patch = { ios_login_result: { label: 'iOS Vinted 登录结果', value: outcome },
                ios_login_at: { label: 'iOS Vinted 登录时间', value: result.recordedAt } };
            if (outcome === 'account-blocked')
                patch.shop_status = { label: '店铺状态', value: fieldValue(a.fields, 'shop_status') === '已申诉' ? '已申诉' : '已封禁' };
            if (outcome === 'logged-in')
                patch.ios_login_verified_at = { label: 'iOS Vinted 登录核实时间', value: result.recordedAt };
            const client = await this.db.connect();
            try {
                await client.query('BEGIN');
                await client.query('SELECT pg_advisory_xact_lock(631292702)');
                await registrationTaskContext(client, this.job.country, this.job.accountId);
                const active = await client.query(`SELECT id FROM desktop_ios_jobs WHERE id=$1 AND status='running'
          AND action='vinted.login' AND network_state='held' AND lower(udid)=lower($2) AND pair_key=$3 FOR UPDATE`, [this.job.id, this.job.udid, this.job.pairKey]);
                if (!active.rowCount)
                    throw new Error('本轮登录已失效，旧结果不能写回账号');
                const saved = await client.query(`UPDATE email_accounts SET fields=fields||$3::jsonb,ios_device_udid=$4 WHERE id=$1 AND country_code=$2
          AND registration_route='ios' AND lower(email)=$5 AND (ios_device_udid IS NULL OR lower(ios_device_udid)=lower($4)) RETURNING id`, [this.job.accountId, this.job.country, JSON.stringify(patch), this.job.udid, a.email]);
                if (saved.rowCount !== 1)
                    throw new Error('登录账号归属已变更，停止写回');
                await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence||jsonb_build_object('login_result',$2::jsonb)
          WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify(result)]);
                const { rows: [readback] } = await client.query(`SELECT fields->'ios_login_result'->>'value' AS result,ios_device_udid
          FROM email_accounts WHERE id=$1 AND country_code=$2`, [this.job.accountId, this.job.country]);
                if (readback?.result !== outcome || readback.ios_device_udid?.toLowerCase() !== this.job.udid.toLowerCase())
                    throw new Error('线上登录结果读回不一致');
                await client.query('COMMIT');
            }
            catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
            finally {
                client.release();
            }
            return { saved: true, ...result };
        }
        throw new Error('iOS Vinted 登录不支持此操作：' + method);
    }
}
