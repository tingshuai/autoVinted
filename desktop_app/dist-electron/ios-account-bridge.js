import { SharedXinlanMailbox, assertMailReceiptValidity } from './shared-mailbox.js';
import { classifyRegistrationRetry } from './registration-retry.js';
import { registrationTaskContext } from './registration-tasks.js';
import { scheduleIosBanReviews } from './ban-review.js';
import { formatRemarkEntry } from './registration-result.js';
import { createHash } from 'node:crypto';
import { generateRegistrationPassword } from './registration-credentials.js';
import { IosAppealBridge } from './ios-appeal-bridge.js';
import { isXinlanQuotaError, saveIosMailboxQuota, completeIosMailboxQuota } from './ios-mailbox-quota.js';
function fieldsOf(row) {
    return Object.fromEntries(Object.entries(row.fields ?? {}).map(([key, value])=>[
            key,
            value?.value ?? ''
        ]));
}
export async function prepareIosMailbox(db, country, accountId) {
    const { rows: [row] } = await db.query(`SELECT email,fields,registration_route,ios_device_udid
    FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled`, [
        country,
        accountId
    ]);
    if (!row) throw new Error('所选邮箱账号不存在或已停用。');
    const fields = fieldsOf(row);
    if (fields.shop_email?.trim().toLowerCase() !== row.email.trim().toLowerCase()) {
        throw new Error('所选账号的邮箱字段与账号地址不一致。');
    }
    if (classifyRegistrationRetry(row.fields) !== 'eligible') throw new Error('账号已注册或注册结果待复核');
}
export class IosAccountBridge {
    db;
    job;
    service;
    recorder;
    mailbox;
    mailboxTasks = new Set();
    preparedTaskId;
    requestRecorded = false;
    replacingRequest = false;
    signupPasswordCandidate;
    async nativeSignupPasswordProven(stage) {
        if (!this.recorder || this.job.kind === 'email-verification') return false;
        try {
            const { rows: [saved] } = await this.db.query(`SELECT recorder_runs,evidence FROM desktop_ios_jobs WHERE id=$1 AND status='running'`, [
                this.job.id
            ]);
            const runId = saved?.recorder_runs?.['task-three'];
            if (!runId || saved?.evidence?.existing_account) return false;
            const run = await this.recorder.request('GET', '/runs/' + runId);
            const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
            if (run.id !== runId || run.status !== 'running' || run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) || !Array.isArray(labels) || !labels.includes('cycle:' + this.job.id)) return false;
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            const evidence = (step)=>typeof step?.evidence_json === 'string' ? JSON.parse(step.evidence_json) : step?.evidence_json;
            const entered = steps.find((step)=>step.run_id === runId && step.status === 'passed' && step.action === 'Fill Vinted email registration credentials and random username' && evidence(step)?.email_verified_in_field === true && evidence(step)?.password_entered_and_verified === true);
            return Boolean(entered && steps.some((step)=>step.run_id === runId && step.status === (stage === 'pre-submit' ? 'running' : 'passed') && step.action === 'Submit Vinted email registration' && step.seq > entered.seq));
        } catch  {
            return false;
        }
    }
    acceptedSignupPassword(fields, proven) {
        return proven && fields.registration_password_attempt && !fields.shop_password && !fields.registration_rejected && fields.registration_password_attempt === this.signupPasswordCandidate ? fields.registration_password_attempt : undefined;
    }
    constructor(db, job, service, recorder){
        this.db = db;
        this.job = job;
        this.service = service;
        this.recorder = recorder;
        if (job.accountId === undefined) throw new Error('任务三缺少所选账号。');
        this.mailbox = this.createMailbox(job.previousMailboxTaskId);
    }
    createMailbox(previousTaskId) {
        return new SharedXinlanMailbox(async (payload)=>{
            await this.checkJob();
            if (!this.service) throw new Error('共享心蓝需要已登录的线上服务。');
            if (payload.operation === 'prepare') {
                const row = await this.account();
                if (payload.email !== row.email.trim().toLowerCase()) throw new Error('共享心蓝邮箱与所选 iOS 账号不一致。');
                const input = {
                    requestId: payload.taskRequestId,
                    accountId: this.job.accountId,
                    countryCode: this.job.country
                };
                let result;
                try {
                    result = await this.service.xinlanRequest('/xinlan/tasks', 'POST', {
                        ...input,
                        ...previousTaskId ? {
                            previousTaskId
                        } : {}
                    });
                } catch (error) {
                    if (this.job.kind !== 'email-verification' || !previousTaskId || !(error instanceof Error) || error.message !== '原取码上下文已过期，请重新开始任务') throw error;
                    result = await this.service.xinlanRequest('/xinlan/tasks', 'POST', input);
                    await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence ||
            jsonb_build_object('mailbox_context_expired',true) WHERE id=$1 AND status='running'`, [
                        this.job.id
                    ]);
                }
                if (result.ready) this.mailboxTasks.add(result.id);
                return result;
            }
            if (payload.operation === 'code' && this.mailboxTasks.has(String(payload.taskId))) {
                return this.service.xinlanRequest(`/xinlan/tasks/${encodeURIComponent(String(payload.taskId))}/code`, 'POST', {
                    requestedAfter: payload.requestedAfter,
                    ...payload.sync === true ? {
                        sync: true
                    } : {}
                });
            }
            throw new Error('取码请求不属于本次 iOS 账号任务。');
        });
    }
    async protectedSettings(payload) {
        if (!this.recorder || !payload.proof || typeof payload.proof !== 'object') throw new Error('缺少可读回的受保护设置 Recorder 证据。');
        const proof = payload.proof;
        const ids = [
            proof.runId,
            proof.identityStepId,
            proof.settingsStepId
        ];
        if (!ids.every((id)=>typeof id === 'string' && /^[a-f\d-]{36}$/i.test(id))) throw new Error('受保护设置证据编号无效。');
        const { rows: [job] } = await this.db.query('SELECT recorder_runs FROM desktop_ios_jobs WHERE id=$1 AND status=\'running\'', [
            this.job.id
        ]);
        const runs = job?.recorder_runs ?? {};
        if (![
            runs['task-three'],
            runs['email-verification']
        ].includes(proof.runId)) throw new Error('设置证据不属于本次账号任务。');
        const run = await this.recorder.request('GET', '/runs/' + proof.runId);
        const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
        const expectedDevice = createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24);
        if (run.id !== proof.runId || ![
            'running',
            'passed'
        ].includes(run.status) || run.device_id !== expectedDevice || !Array.isArray(labels) || !labels.includes('cycle:' + this.job.id)) throw new Error('受保护设置的设备或任务周期不匹配。');
        const steps = await this.recorder.request('GET', '/steps?run_id=' + proof.runId);
        const identity = steps.find((step)=>step.id === proof.identityStepId), settings = steps.find((step)=>step.id === proof.settingsStepId);
        if (!identity || !settings || identity.run_id !== proof.runId || settings.run_id !== proof.runId || identity.status !== 'passed' || settings.status !== 'passed' || identity.action !== "Open Vinted Profile and verify the selected shop identity" || settings.action !== "Read verification notices on the selected account's settings") throw new Error('受保护设置步骤尚未完整通过。');
        const decode = (step)=>typeof step.evidence_json === 'string' ? JSON.parse(step.evidence_json) : step.evidence_json;
        const identityEvidence = decode(identity), evidence = decode(settings);
        if (identityEvidence?.identity_matches_selected_shop !== true || evidence?.account_settings_reached !== true || evidence.bound_email_matches_selected !== true || evidence.selected_email_verified !== true) {
            throw new Error('受保护设置未核实本账号绑定邮箱及已验证标识。');
        }
        return {
            proof,
            evidence
        };
    }
    async phoneCompletion(payload) {
        if (!this.recorder || !payload.proof || typeof payload.proof !== 'object') throw new Error('缺少本账号取码、填写提交及手机号页的 Recorder 证据。');
        const proof = payload.proof;
        if (![
            proof.runId,
            proof.phoneGateStepId
        ].every((id)=>typeof id === 'string' && /^[a-f\d-]{36}$/i.test(id))) throw new Error('邮箱验证完成证据编号无效。');
        const current = (await this.db.query('SELECT id,country_code,account_id,udid,pair_key,recorder_runs,evidence FROM desktop_ios_jobs WHERE id=$1 AND status=\'running\'', [
            this.job.id
        ])).rows[0];
        if (!current || ![
            current.recorder_runs?.['task-three'],
            current.recorder_runs?.['email-verification']
        ].includes(proof.runId)) throw new Error('手机号页证据不属于本次任务。');
        const expectedDevice = createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24);
        const readRun = async (runId, jobId, prior = false)=>{
            const run = await this.recorder.request('GET', '/runs/' + runId);
            const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
            if (run.id !== runId || !(prior ? [
                'running',
                'passed',
                'blocked',
                'failed',
                'interrupted'
            ] : [
                'running',
                'passed'
            ]).includes(run.status) || run.device_id !== expectedDevice || !Array.isArray(labels) || !labels.includes('cycle:' + jobId)) throw new Error('邮箱验证证据的设备或任务周期不匹配。');
            return this.recorder.request('GET', '/steps?run_id=' + runId);
        };
        const decode = (step)=>typeof step?.evidence_json === 'string' ? JSON.parse(step.evidence_json) : step?.evidence_json;
        const phoneSteps = await readRun(proof.runId, this.job.id);
        const phone = phoneSteps.find((step)=>step.id === proof.phoneGateStepId);
        const phoneEvidence = decode(phone);
        if (!phone || phone.run_id !== proof.runId || phone.status !== 'passed' || phone.action !== 'Confirm Vinted phone verification gate after email code submission' || phoneEvidence?.phone_gate_visible !== true || phoneEvidence.phone_number_entered !== false || phoneEvidence.current_device_session !== true) throw new Error('缺少本次同一设备会话的明确手机号验证页证据。');
        let source = current, steps = phoneSteps, sourceRunId = proof.runId;
        if (!source.evidence?.mail) {
            const sourceId = current.evidence?.completion_source_job_id;
            if (typeof sourceId !== 'string' || sourceId !== this.job.completionSourceJobId) throw new Error('当前手机号页缺少可关联的本次有效取码提交链。');
            source = (await this.db.query(`SELECT id,country_code,account_id,udid,pair_key,recorder_runs,evidence,status
        FROM desktop_ios_jobs WHERE id=$1 AND country_code=$2 AND account_id=$3 AND lower(udid)=lower($4)
        AND pair_key=$5 AND status<>'running'`, [
                sourceId,
                this.job.country,
                this.job.accountId,
                this.job.udid,
                this.job.pairKey
            ])).rows[0];
            if (!source?.evidence?.mail) throw new Error('先前任务没有已持久化的有效邮件回执。');
            sourceRunId = source.recorder_runs?.['email-verification'] ?? source.recorder_runs?.['task-three'];
            if (typeof sourceRunId !== 'string') throw new Error('先前任务没有对应的输入 Recorder。');
            steps = await readRun(sourceRunId, source.id, true);
        }
        if (source.country_code !== this.job.country || String(source.account_id) !== String(this.job.accountId) || source.udid?.toLowerCase() !== this.job.udid.toLowerCase() || source.pair_key !== this.job.pairKey) throw new Error('取码提交链不属于当前账号、国家、设备及原网络配置。');
        const row = await this.account(), fields = fieldsOf(row), mail = source.evidence.mail;
        const requested = Date.parse(mail.requestedAfter), received = Date.parse(mail.receivedAt);
        if (mail.email !== row.email.trim().toLowerCase() || mail.recipient !== row.email.trim().toLowerCase() || mail.sender !== 'no-reply@' + (this.job.country === 'GB' ? 'vinted.co.uk' : 'vinted.it') || !Number.isFinite(requested) || !Number.isFinite(received) || received <= requested || Date.parse(fields.email_code_requested_at ?? '') !== requested || fields.registration_confirmed !== 'true') throw new Error('有效验证码回执与本账号本次请求不匹配。');
        const passed = steps.filter((step)=>step.status === 'passed' && step.run_id === sourceRunId).sort((a, b)=>a.seq - b.seq);
        const input = passed.filter((step)=>step.action === 'Enter the mailbox verification code').at(-1), inputEvidence = decode(input);
        const request = passed.filter((step)=>[
                'Request a fresh Vinted email verification code',
                'Submit Vinted email registration'
            ].includes(step.action) && step.seq < input?.seq && Date.parse(step.started_at) <= requested + 2000 && Date.parse(step.ended_at) >= requested - 2000).at(-1);
        const identity = passed.find((step)=>step.action === 'Confirm accepted iOS registration in shared account' && decode(step)?.registration_confirmed === true && decode(step)?.username_checkpoint_matched === true && decode(step)?.email_verification_visible === true && step.seq < input?.seq);
        const acquired = passed.filter((step)=>step.action === 'Verify the current account and retrieve a fresh Vinted email code' && decode(step)?.fresh_code_received === true && decode(step)?.selected_account_matched === true && step.seq > request?.seq && step.seq < input?.seq).at(-1);
        const inputsForRequest = request ? steps.filter((step)=>step.action === 'Enter the mailbox verification code' && step.seq > request.seq) : [];
        if (!input || !request || !identity || !acquired || identity.seq >= acquired.seq || inputsForRequest.length !== 1 || inputEvidence?.mailbox_code_entered !== true || inputEvidence.mailbox_code_length !== 6 || inputEvidence.code_readback_verified !== true || inputEvidence.email_verification_page_advanced !== true || !(inputEvidence.explicit_submit_clicks === 1 || inputEvidence.explicit_submit_clicks === 0 && inputEvidence.page_changed_without_manual_submit === true) || ![
            input.started_at,
            input.ended_at,
            phone.started_at,
            phone.ended_at
        ].every((value)=>Number.isFinite(Date.parse(value))) || Date.parse(input.ended_at) > Date.parse(phone.started_at) || received > Date.parse(input.started_at) + 60000) throw new Error('缺少已通过的本次请求、取码、完整回读及单次验证码提交证据。');
        if (mail.expiresAt) assertMailReceiptValidity(mail, Date.parse(input.ended_at));
        return {
            proof,
            sourceJobId: source.id,
            sourceRunId,
            requestStepId: request.id,
            mailStepId: acquired.id,
            inputStepId: input.id,
            requestedAfter: mail.requestedAfter,
            receivedAt: mail.receivedAt,
            reusedPriorEvidence: source.id !== this.job.id
        };
    }
    async checkJob(client = this.db) {
        const { rowCount } = await client.query(`SELECT 1 FROM desktop_ios_jobs
      WHERE id=$1 AND country_code=$2 AND account_id=$3 AND lower(udid)=lower($4) AND pair_key=$5
        AND status='running' AND network_state<>'released'`, [
            this.job.id,
            this.job.country,
            this.job.accountId,
            this.job.udid,
            this.job.pairKey
        ]);
        if (!rowCount) throw new Error('iOS 任务已结束或账号设备归属变化，停止取码。');
    }
    async prepareCode(newRequest = false) {
        await this.checkJob();
        if (newRequest && this.requestRecorded && !this.replacingRequest) {
            this.mailbox = this.createMailbox(this.preparedTaskId);
            this.replacingRequest = true;
        }
        const row = await this.account();
        const prepared = await this.mailbox.prepare(row.email, ()=>this.checkJob());
        this.preparedTaskId = prepared.taskId;
        await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence ||
      jsonb_build_object('mailbox_prepared', $2::jsonb) WHERE id=$1 AND status='running'`, [
            this.job.id,
            JSON.stringify(prepared)
        ]);
        return prepared;
    }
    async account(client = this.db) {
        const { rows: [row] } = await client.query(`SELECT email,fields,registration_route,ios_device_udid
      FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled`, [
            this.job.country,
            this.job.accountId
        ]);
        if (!row || row.registration_route !== 'ios' || row.ios_device_udid && row.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase()) {
            throw new Error('所选账号的 iOS 路线或设备绑定已变化。');
        }
        return row;
    }
    async write(callback) {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            await this.checkJob(client);
            await registrationTaskContext(client, this.job.country, this.job.accountId, this.job.kind === 'email-verification' ? undefined : this.job.id);
            const { rows: [row] } = await client.query(`SELECT email,fields,registration_route,ios_device_udid
        FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [
                this.job.country,
                this.job.accountId
            ]);
            if (!row || row.registration_route !== 'ios' || row.ios_device_udid && row.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase()) {
                throw new Error('所选账号的 iOS 路线或设备绑定已变化。');
            }
            const result = await callback(client, row);
            await scheduleIosBanReviews(client, this.job.country, this.job.accountId);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally{
            client.release();
        }
    }
    async request(method, payload) {
        try {
            return await this.performRequest(method, payload);
        } catch (error) {
            if (isXinlanQuotaError(error)) await saveIosMailboxQuota(this.db, this.job, error, method);
            throw error;
        }
    }
    async performRequest(method, payload) {
        if (method === 'mailbox-quota-complete') return completeIosMailboxQuota(this.db, this.job, this.recorder, payload);
        if (method.startsWith('appeal-')) return new IosAppealBridge(this.db, this.job, this.recorder).request(method, payload);
        if (this.job.kind === 'email-verification' && [
            'attempt',
            'submission'
        ].includes(method)) throw new Error('继续邮箱验证不得重新注册或提交注册表单。');
        if (method === 'account') {
            await this.checkJob();
            const row = await this.account();
            const fields = fieldsOf(row);
            return {
                email: row.email,
                fields,
                shared_mailbox: true,
                session_context: {
                    jobId: this.job.id,
                    accountId: this.job.accountId,
                    country: this.job.country,
                    udid: this.job.udid,
                    pairKey: this.job.pairKey
                },
                completion_source_available: Boolean(this.job.completionSourceJobId),
                registration_attempt: fields.registration_attempt || null,
                registration_ui_submitted_at: fields.registration_submitted_at ? Date.parse(fields.registration_submitted_at) / 1000 : null,
                email_code_requested_at: fields.email_code_requested_at ? Date.parse(fields.email_code_requested_at) / 1000 : null
            };
        }
        if (method === 'new-registration-password') {
            await this.checkJob();
            if (this.job.kind === 'email-verification') throw new Error('继续邮箱验证不能生成注册密码。');
            const row = await this.account(), fields = fieldsOf(row);
            if (classifyRegistrationRetry(row.fields) !== 'eligible' || fields.registration_attempt || fields.registration_submitted_at) {
                throw new Error('当前账号不能生成新的注册密码。');
            }
            if (!this.signupPasswordCandidate) {
                for(let attempt = 0; attempt < 8; attempt++){
                    const value = generateRegistrationPassword();
                    if (value !== fields.shop_email_password && value !== fields.shop_password) {
                        this.signupPasswordCandidate = value;
                        break;
                    }
                }
            }
            if (!this.signupPasswordCandidate) throw new Error('无法生成独立的注册密码。');
            return {
                password: this.signupPasswordCandidate
            };
        }
        if (method === 'prepare-code') return this.prepareCode();
        if (method === 'existing-account' || method === 'existing-login-verified') {
            await this.checkJob();
            const runId = String(payload.runId), stepId = String(payload.stepId);
            if (this.job.kind === 'email-verification' || !this.recorder || ![
                runId,
                stepId
            ].every((id)=>/^[a-f\d-]{36}$/i.test(id))) throw new Error('缺少本次注册的 Recorder 证据。');
            const { rows: [saved] } = await this.db.query(`SELECT recorder_runs,evidence FROM desktop_ios_jobs WHERE id=$1 AND status='running'`, [
                this.job.id
            ]);
            if (saved?.recorder_runs?.['task-three'] !== runId) throw new Error('已有账号证据不属于当前注册任务。');
            const run = await this.recorder.request('GET', '/runs/' + runId);
            const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
            if (run.id !== runId || run.status !== 'running' || run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) || !Array.isArray(labels) || !labels.includes('cycle:' + this.job.id)) throw new Error('已有账号证据的设备或任务不匹配。');
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            const decode = (s)=>typeof s?.evidence_json === 'string' ? JSON.parse(s.evidence_json) : s?.evidence_json;
            const action = method === 'existing-account' ? 'Record existing Vinted email on registration form' : 'Confirm existing account in protected settings';
            const step = steps.find((s)=>s.id === stepId && s.run_id === runId && s.status === 'passed' && s.action === action);
            const proof = decode(step);
            if (!step) throw new Error('已有账号核查步骤未通过。');
            if (method === 'existing-account') {
                const entered = steps.find((s)=>s.status === 'passed' && s.seq < step.seq && s.action === 'Fill Vinted email registration credentials and random username' && decode(s)?.email_verified_in_field === true);
                const submitted = steps.find((s)=>s.status === 'passed' && s.seq < step.seq && s.action === 'Submit Vinted email registration' && s.seq > entered?.seq);
                if (!entered || !submitted || proof?.existing_email_visible !== true || proof?.matched_entered_email !== true) throw new Error('缺少本账号注册表单提示已注册的关联证据。');
                return this.write(async (client, row)=>{
                    const fields = fieldsOf(row);
                    if (!fields.registration_submitted_at || !fields.registration_attempt) throw new Error('缺少本次注册提交记录。');
                    if (saved.evidence?.existing_account?.stepId === stepId) return {
                        saved: true,
                        already_saved: true
                    };
                    const remark = formatRemarkEntry(`iOS 注册页明确提示邮箱已注册，已停止注册并尝试使用已有凭据登录；Recorder ${runId}/${stepId}`);
                    await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [
                        this.job.country,
                        this.job.accountId,
                        JSON.stringify({
                            registration_confirmed: {
                                value: 'true'
                            },
                            registration_rejected: {
                                value: 'email-already-registered'
                            },
                            shop_status: {
                                label: '店铺状态',
                                value: '未知'
                            },
                            registration_remark: {
                                label: '备注',
                                value: [
                                    fields.registration_remark,
                                    remark
                                ].filter(Boolean).join('\n')
                            }
                        })
                    ]);
                    await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('existing_account',$2::jsonb) WHERE id=$1 AND status='running'`, [
                        this.job.id,
                        JSON.stringify({
                            runId,
                            stepId
                        })
                    ]);
                    return {
                        saved: true
                    };
                });
            }
            const prior = steps.find((s)=>s.id === saved.evidence?.existing_account?.stepId && s.run_id === runId && s.status === 'passed');
            const input = steps.find((s)=>s.run_id === runId && s.status === 'passed' && s.seq > prior?.seq && s.seq < step.seq && s.action === 'Enter and verify existing Vinted login credentials' && decode(s)?.email_readback_verified === true && decode(s)?.password_readback_verified === true);
            const loginSubmit = steps.find((s)=>s.run_id === runId && s.status === 'passed' && s.seq > input?.seq && s.seq < step.seq && s.action === 'Submit existing Vinted login once' && decode(s)?.explicit_submit_clicks === 1);
            if (saved.evidence?.existing_account?.runId !== runId || !prior || !input || !loginSubmit || proof?.bound_email_matches !== true || proof?.account_settings_reached !== true || ![
                '未知',
                '正常',
                '待验证邮箱',
                '待验证手机号',
                '待验证身份ID'
            ].includes(proof?.status)) {
                throw new Error('缺少当前登录账号与受保护设置的邮箱归属证据。');
            }
            if (proof.status === '待验证邮箱' && proof.email_pending !== true || proof.status === '待验证手机号' && (proof.email_verified !== true || proof.phone_pending !== true) || proof.status === '待验证身份ID' && (proof.email_verified !== true || proof.phone_verified !== true || proof.identity_pending !== true) || proof.status === '正常' && (proof.email_verified !== true || proof.phone_verified !== true || proof.identity_pending !== false)) {
                throw new Error('账号验证状态与受保护设置证据不一致。');
            }
            const username = typeof payload.username === 'string' ? payload.username.trim() : '';
            if (username.length > 100 || username && proof?.username_sha256 !== createHash('sha256').update(username).digest('hex') || !username && proof?.username_sha256) throw new Error('店铺名与已核实的页面证据不匹配。');
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row);
                if (fields.registration_confirmed !== 'true' || fields.registration_rejected !== 'email-already-registered') throw new Error('已有账号事实已变化。');
                if ([
                    '已封禁',
                    '已申诉'
                ].includes(fields.shop_status)) throw new Error('账号已记录封禁或申诉，不能覆盖该状态。');
                if (saved.evidence?.existing_login?.stepId === stepId) return {
                    saved: true,
                    already_saved: true,
                    shop_status: fields.shop_status
                };
                if (username && fields.shop_name && fields.shop_name !== username) throw new Error('已保存的店铺名与登录账号不一致。');
                if (username) {
                    const duplicate = await client.query(`SELECT 1 FROM email_accounts WHERE country_code=$1 AND id<>$2
            AND lower(fields->'shop_name'->>'value')=lower($3)`, [
                        this.job.country,
                        this.job.accountId,
                        username
                    ]);
                    if (duplicate.rowCount) throw new Error('店铺名已关联其他账号。');
                }
                const remark = formatRemarkEntry(`iOS 已登录并通过受保护设置核对本账号邮箱；结果 ${proof.status}；Recorder ${runId}/${stepId}`);
                const patch = {
                    shop_status: {
                        label: '店铺状态',
                        value: proof.status
                    },
                    registration_confirmed: {
                        value: 'true'
                    },
                    registration_remark: {
                        label: '备注',
                        value: [
                            fields.registration_remark,
                            remark
                        ].filter(Boolean).join('\n')
                    }
                };
                if (username) patch.shop_name = {
                    label: '店铺名',
                    value: username
                };
                if (proof.email_verified === true) patch.verification_email_completed = {
                    value: 'true'
                };
                if (proof.phone_verified === true) patch.verification_phone_completed = {
                    value: 'true'
                };
                const updated = await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb,ios_device_udid=$4
          WHERE country_code=$1 AND id=$2 AND registration_route='ios'
            AND (ios_device_udid IS NULL OR lower(ios_device_udid)=lower($4)) RETURNING id`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify(patch),
                    this.job.udid
                ]);
                if (!updated.rowCount) throw new Error('已有账号登录结果写回失败。');
                await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('existing_login',$2::jsonb)
          WHERE id=$1 AND status='running'`, [
                    this.job.id,
                    JSON.stringify({
                        runId,
                        stepId,
                        status: proof.status
                    })
                ]);
                return {
                    saved: true,
                    shop_status: proof.status
                };
            });
        }
        if (method === 'account-banned') {
            await this.checkJob();
            const runId = String(payload.runId), stepId = String(payload.stepId);
            if (!this.recorder || ![
                runId,
                stepId
            ].every((id)=>/^[a-f\d-]{36}$/i.test(id))) throw new Error('缺少本账号封禁现场证据。');
            const { rows: [saved] } = await this.db.query('SELECT recorder_runs,evidence FROM desktop_ios_jobs WHERE id=$1 AND status=\'running\'', [
                this.job.id
            ]);
            if (![
                saved?.recorder_runs?.['task-three'],
                saved?.recorder_runs?.['email-verification']
            ].includes(runId) || saved.evidence?.mail_strictly_verified !== true || saved.evidence?.mail_digit_length !== 6) throw new Error('封禁现场缺少本次已核实收码归属。');
            const run = await this.recorder.request('GET', '/runs/' + runId);
            const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
            if (run.id !== runId || ![
                'running',
                'passed'
            ].includes(run.status) || run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) || !Array.isArray(labels) || !labels.includes('cycle:' + this.job.id)) throw new Error('封禁现场设备或会话不匹配。');
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            const notice = steps.find((s)=>s.id === stepId && s.run_id === runId && s.status === 'passed' && s.action === 'Record explicit Vinted account ban during verification');
            const decode = (s)=>typeof s?.evidence_json === 'string' ? JSON.parse(s.evidence_json) : s?.evidence_json;
            const evidence = decode(notice);
            const input = steps.find((s)=>s.run_id === runId && s.status === 'passed' && s.seq < notice?.seq && s.action === 'Enter the mailbox verification code' && decode(s)?.code_readback_verified === true && decode(s)?.mailbox_code_length === 6 && decode(s)?.email_verification_page_advanced === true && (decode(s)?.explicit_submit_clicks === 1 || decode(s)?.explicit_submit_clicks === 0 && decode(s)?.page_changed_without_manual_submit === true));
            if (!notice || !input || evidence?.account_ban_visible !== true || evidence.post_email_transition !== true || evidence.notice !== 'Your account is blocked') throw new Error('缺少本账号填码提交后的明确封禁判据。');
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row);
                if (fields.registration_confirmed !== 'true' || !fields.registration_submitted_at) throw new Error('缺少已确认注册及原提交事实。');
                if (saved.evidence?.account_ban?.runId === runId && saved.evidence?.account_ban?.stepId === stepId) {
                    if (![
                        '已封禁',
                        '已申诉'
                    ].includes(fields.shop_status)) throw new Error('已保存的封禁状态发生变化，停止重复写回。');
                    return {
                        saved: true,
                        already_saved: true,
                        shop_status: fields.shop_status
                    };
                }
                const remark = formatRemarkEntry(`iOS 本账号验证码回读并单次提交后明确显示 Your account is blocked，已停止后续操作，保留注册事实。Recorder ${runId}/${stepId}`);
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify({
                        shop_status: {
                            label: '店铺状态',
                            value: fields.shop_status === '已申诉' ? '已申诉' : '已封禁'
                        },
                        registration_remark: {
                            label: '备注',
                            value: [
                                fields.registration_remark,
                                remark
                            ].filter(Boolean).join('\n')
                        }
                    })
                ]);
                await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('account_ban',$2::jsonb) WHERE id=$1 AND status='running'`, [
                    this.job.id,
                    JSON.stringify({
                        runId,
                        stepId,
                        inputStepId: input.id,
                        accountId: this.job.accountId,
                        udid: this.job.udid
                    })
                ]);
                return {
                    saved: true,
                    shop_status: fields.shop_status === '已申诉' ? '已申诉' : '已封禁'
                };
            });
        }
        if (method === 'challenge-failed') {
            await this.checkJob();
            const runId = String(payload.runId), stepId = String(payload.stepId);
            if (!this.recorder || ![
                runId,
                stepId
            ].every((id)=>/^[a-f\d-]{36}$/i.test(id))) throw new Error('缺少人机验证失败的 Recorder 证据。');
            const { rows: [saved] } = await this.db.query('SELECT recorder_runs,evidence FROM desktop_ios_jobs WHERE id=$1 AND status=\'running\'', [
                this.job.id
            ]);
            if (![
                saved?.recorder_runs?.['task-three'],
                saved?.recorder_runs?.['email-verification']
            ].includes(runId)) throw new Error('验证失败证据不属于本次任务。');
            const run = await this.recorder.request('GET', '/runs/' + runId);
            const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
            if (run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) || ![
                'running',
                'failed'
            ].includes(run.status) || !labels?.includes('cycle:' + this.job.id)) throw new Error('验证失败的设备或周期不匹配。');
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            const step = steps.find((s)=>s.id === stepId && s.run_id === runId && s.status === 'passed' && s.action === 'Resolve Vinted human verification');
            const proof = JSON.parse(step?.evidence_json ?? '{}'), events = proof.attempt_log;
            const attempts = proof.attempts, retries = proof.retries, reason = String(proof.reason ?? '');
            if (proof.cleared !== false || proof.retry_limit !== 5 || !Number.isInteger(attempts) || attempts < 0 || attempts > 6 || retries !== Math.max(0, attempts - 1) || !Array.isArray(events) || events.length !== attempts || events.some((e, i)=>e.attempts !== i + 1 || e.retries !== i || e.cleared !== false) || !reason || attempts < 6 && reason === 'slider_still_visible') throw new Error('验证重试次数或失败原因缺少完整证据。');
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row), status = this.job.kind === 'email-verification' ? '验证邮箱失败' : '注册失败';
                if (saved?.evidence?.challenge_failure?.stepId === stepId) return {
                    saved: true,
                    shop_status: fields.shop_status
                };
                const remark = formatRemarkEntry(`iOS 人机验证未通过：实际尝试 ${attempts} 次、重试 ${retries} 次；原因 ${reason}；Recorder ${runId}/${stepId}。已结束该账号，不转人工；注册事实及提交记录保留。`);
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify({
                        shop_status: {
                            label: '店铺状态',
                            value: status
                        },
                        registration_remark: {
                            label: '备注',
                            value: [
                                fields.registration_remark,
                                remark
                            ].filter(Boolean).join('\n')
                        }
                    })
                ]);
                await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('challenge_failure',$2::jsonb) WHERE id=$1 AND status='running'`, [
                    this.job.id,
                    JSON.stringify({
                        runId,
                        stepId,
                        attempts,
                        retries,
                        reason,
                        recordedAt: new Date().toISOString()
                    })
                ]);
                return {
                    saved: true,
                    shop_status: status
                };
            });
        }
        if (method === 'attempt') {
            if (this.signupPasswordCandidate && !await this.nativeSignupPasswordProven('pre-submit')) {
                throw new Error('缺少本次账号注册密码填写回读证据，未提交注册。');
            }
            await this.prepareCode();
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row);
                if (classifyRegistrationRetry(row.fields) !== 'eligible' || fields.registration_attempt || fields.registration_submitted_at) {
                    throw new Error('账号注册资格已变化或已有提交尝试，不允许再次提交。');
                }
                const requestedAt = new Date();
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
          WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify({
                        registration_attempt: {
                            label: '注册尝试',
                            value: requestedAt.toISOString()
                        },
                        ...this.signupPasswordCandidate ? {
                            registration_password_attempt: {
                                value: this.signupPasswordCandidate
                            }
                        } : {},
                        email_code_requested_at: {
                            label: '邮箱验证码请求时间',
                            value: requestedAt.toISOString()
                        },
                        shop_status: {
                            label: '店铺状态',
                            value: '待复核'
                        }
                    })
                ]);
                this.requestRecorded = true;
                return {
                    saved: true,
                    requested_at: requestedAt.getTime() / 1000
                };
            });
        }
        if (method === 'submission') return this.write(async (client, row)=>{
            const fields = fieldsOf(row);
            if (!fields.registration_attempt || fields.registration_submitted_at) {
                throw new Error('注册提交检查点不一致，不能覆盖既有提交事实。');
            }
            const now = new Date();
            const bound = await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb,registration_network_pair_key=$4
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'
        AND (registration_network_pair_key IS NULL OR registration_network_pair_key=$4) RETURNING id`, [
                this.job.country,
                this.job.accountId,
                JSON.stringify({
                    registration_submitted_at: {
                        label: '注册提交时间',
                        value: now.toISOString()
                    }
                }),
                this.job.pairKey
            ]);
            if (!bound.rowCount) throw new Error('注册提交前无法确认本次账号的原网络配置绑定。');
            return {
                requested_at: Date.parse(fields.email_code_requested_at || fields.registration_attempt) / 1000
            };
        });
        if (method === 'resent') {
            const prepared = await this.prepareCode(true);
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row);
                if (!fields.registration_submitted_at) throw new Error('缺少本次注册提交时间。');
                const now = new Date();
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
          WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify({
                        email_code_requested_at: {
                            label: '邮箱验证码请求时间',
                            value: now.toISOString()
                        }
                    })
                ]);
                this.requestRecorded = true;
                this.replacingRequest = false;
                return {
                    requested_at: now.getTime() / 1000,
                    ...prepared
                };
            });
        }
        if (method === 'code') {
            const row = await this.account();
            if (typeof payload.email !== 'string' || payload.email.trim().toLowerCase() !== row.email.trim().toLowerCase()) {
                throw new Error('验证码邮箱与所选账号不一致。');
            }
            const fields = fieldsOf(row);
            const requested = Math.round(Number(payload.requested_after) * 1000);
            const persisted = Date.parse(fields.email_code_requested_at ?? '');
            if (!fields.registration_submitted_at || fields.registration_confirmed !== 'true' || this.job.kind === 'email-verification' && !this.requestRecorded || !Number.isFinite(requested) || requested !== persisted) {
                throw new Error('验证码请求时间缺少本次实际请求及已接受注册证据。');
            }
            let verifiedReceipt;
            const code = await this.mailbox.codeFor(row.email, {}, {
                platformUrl: this.job.country === 'GB' ? 'https://www.vinted.co.uk/' : 'https://www.vinted.it/',
                requestedAfter: requested,
                checkPage: ()=>this.checkJob(),
                onDiagnostic: async (event)=>{
                    await this.db.query(`UPDATE desktop_ios_jobs SET evidence=jsonb_set(evidence,'{mail_diagnostics}',
            (SELECT COALESCE(jsonb_agg(value ORDER BY ord),'[]'::jsonb) FROM
              (SELECT value,ord FROM jsonb_array_elements(COALESCE(evidence->'mail_diagnostics','[]'::jsonb) || $2::jsonb)
                WITH ORDINALITY AS entries(value,ord) ORDER BY ord DESC LIMIT 100) recent))
            WHERE id=$1 AND status='running'`, [
                        this.job.id,
                        JSON.stringify([
                            event
                        ])
                    ]);
                },
                onReceipt: async ({ code: _code, ...receipt })=>{
                    verifiedReceipt = receipt;
                    await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence ||
            jsonb_build_object('mail', $2::jsonb,'mail_strictly_verified',true,'mail_digit_length',6) WHERE id=$1 AND status='running'`, [
                        this.job.id,
                        JSON.stringify(receipt)
                    ]);
                }
            });
            await this.checkJob();
            return {
                code,
                receipt: verifiedReceipt
            };
        }
        if (method === 'accepted') {
            const candidateProven = await this.nativeSignupPasswordProven('accepted');
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row);
                const username = typeof payload.username === 'string' ? payload.username.trim() : '';
                if (!username || username.length > 100 || !fields.registration_submitted_at || fields.shop_name && fields.shop_name !== username) {
                    throw new Error('邮箱验证页与本次注册用户名检查点不一致。');
                }
                const duplicate = await client.query(`SELECT 1 FROM email_accounts
        WHERE country_code=$1 AND id<>$2 AND lower(fields->'shop_name'->>'value')=lower($3)`, [
                    this.job.country,
                    this.job.accountId,
                    username
                ]);
                if (duplicate.rowCount) throw new Error('店铺名已关联其他账号。');
                const patch = {
                    shop_name: {
                        label: '店铺名',
                        value: username
                    },
                    shop_status: {
                        label: '店铺状态',
                        value: [
                            '验证邮箱失败',
                            '待验证手机号',
                            '待验证身份ID',
                            '已封禁',
                            '已申诉'
                        ].includes(fields.shop_status) ? fields.shop_status : '待验证邮箱'
                    },
                    registration_confirmed: {
                        label: '注册已确认',
                        value: 'true'
                    }
                };
                const confirmedPassword = this.acceptedSignupPassword(fields, candidateProven);
                const savedPassword = Boolean(confirmedPassword);
                if (confirmedPassword) patch.shop_password = {
                    label: '店铺密码',
                    value: confirmedPassword
                };
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify(patch)
                ]);
                return {
                    saved: true,
                    shop_status: patch.shop_status.value,
                    store_password_saved: savedPassword
                };
            });
        }
        if (method === 'email-blocked') return this.write(async (client, row)=>{
            const fields = fieldsOf(row);
            if (fields.registration_confirmed !== 'true') throw new Error('缺少已确认注册事实，不能猜测邮箱验证结果。');
            const remark = formatRemarkEntry('邮箱验证页面明确出现 Your session has been blocked，已停止取码、重发及验证码提交。');
            const status = [
                '已封禁',
                '已申诉'
            ].includes(fields.shop_status) ? fields.shop_status : '验证邮箱失败';
            await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [
                this.job.country,
                this.job.accountId,
                JSON.stringify({
                    shop_status: {
                        label: '店铺状态',
                        value: status
                    },
                    registration_remark: {
                        label: '备注',
                        value: [
                            fields.registration_remark,
                            remark
                        ].filter(Boolean).join('\n')
                    }
                })
            ]);
            return {
                saved: true,
                shop_status: status
            };
        });
        if (method === 'verified-email') {
            await this.checkJob();
            const { proof, evidence } = await this.protectedSettings(payload);
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row), username = typeof payload.username === 'string' ? payload.username.trim() : '';
                if (!username || username !== fields.shop_name || fields.registration_confirmed !== 'true') throw new Error('受保护设置身份与已确认注册的店铺不匹配。');
                const status = [
                    '已封禁',
                    '已申诉'
                ].includes(fields.shop_status) ? fields.shop_status : evidence.phone_pending_in_settings === true ? '待验证手机号' : evidence.phone_verified === true && evidence.explicit_status === '待验证身份ID' ? '待验证身份ID' : null;
                const remark = formatRemarkEntry(status ? '已从本账号受保护设置核实绑定邮箱已验证，并保存明确的后续验证状态。' : '已从受保护设置核实绑定邮箱已验证，后续手机号或身份状态尚未唯一核实，保留原状态。');
                const patch = {
                    registration_confirmed: {
                        label: '注册已确认',
                        value: 'true'
                    },
                    verification_email_completed: {
                        label: '邮箱已验证',
                        value: 'true'
                    },
                    email_verified_at: {
                        label: '邮箱验证时间',
                        value: new Date().toISOString()
                    },
                    ...status ? {
                        shop_status: {
                            label: '店铺状态',
                            value: status
                        }
                    } : {},
                    registration_remark: {
                        label: '备注',
                        value: [
                            fields.registration_remark,
                            remark
                        ].filter(Boolean).join('\n')
                    }
                };
                const updated = await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb,ios_device_udid=$4
          WHERE country_code=$1 AND id=$2 AND registration_route='ios' AND (ios_device_udid IS NULL OR lower(ios_device_udid)=lower($4)) RETURNING id`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify(patch),
                    this.job.udid
                ]);
                if (!updated.rowCount) throw new Error('受保护设置结果写回失败。');
                await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('protected_settings',$2::jsonb)
          WHERE id=$1 AND status='running'`, [
                    this.job.id,
                    JSON.stringify({
                        proof,
                        emailVerified: true,
                        completionVerified: Boolean(status) && ![
                            '已封禁',
                            '已申诉'
                        ].includes(status ?? ''),
                        phonePending: evidence.phone_pending_in_settings === true,
                        phoneVerified: evidence.phone_verified === true
                    })
                ]);
                return {
                    verified: Boolean(status) && ![
                        '已封禁',
                        '已申诉'
                    ].includes(status ?? ''),
                    email_verified: true,
                    verification_review_required: !status,
                    shop_status: status ?? fields.shop_status
                };
            });
        }
        if (method === 'complete' && payload.proof) {
            await this.checkJob();
            const completion = await this.phoneCompletion(payload);
            const candidateProven = await this.nativeSignupPasswordProven('accepted');
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row), username = typeof payload.username === 'string' ? payload.username.trim() : '';
                if (!username || username !== fields.shop_name || fields.registration_confirmed !== 'true') throw new Error('手机号页与已确认注册店铺的用户名不一致。');
                if ([
                    '已封禁',
                    '已申诉'
                ].includes(fields.shop_status)) throw new Error('已有明确封禁或申诉证据，不能用手机号页覆盖。');
                const remark = formatRemarkEntry('本账号本次有效验证码已逐字填写回读并单次提交，同一设备原会话已明确到达手机号验证页；邮箱验证完成，待验证手机号，未实际绑定手机号。');
                const confirmedPassword = this.acceptedSignupPassword(fields, candidateProven);
                const patch = {
                    shop_status: {
                        label: '店铺状态',
                        value: '待验证手机号'
                    },
                    registration_confirmed: {
                        label: '注册已确认',
                        value: 'true'
                    },
                    verification_email_completed: {
                        label: '邮箱已验证',
                        value: 'true'
                    },
                    email_verified_at: {
                        label: '邮箱验证时间',
                        value: new Date().toISOString()
                    },
                    registration_remark: {
                        label: '备注',
                        value: [
                            fields.registration_remark,
                            remark
                        ].filter(Boolean).join('\n')
                    },
                    ...confirmedPassword ? {
                        shop_password: {
                            label: '店铺密码',
                            value: confirmedPassword
                        }
                    } : {}
                };
                const changed = await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb,ios_device_udid=$4
          WHERE country_code=$1 AND id=$2 AND registration_route='ios' AND (ios_device_udid IS NULL OR lower(ios_device_udid)=lower($4)) RETURNING id`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify(patch),
                    this.job.udid
                ]);
                if (!changed.rowCount) throw new Error('邮箱验证手机号关卡结果写回失败。');
                await client.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('email_verification',$2::jsonb)
          WHERE id=$1 AND status='running'`, [
                    this.job.id,
                    JSON.stringify({
                        ...completion,
                        completionVerified: true,
                        emailVerified: true,
                        phonePending: true,
                        phoneBound: false
                    })
                ]);
                return {
                    verified: true,
                    shop_status: '待验证手机号',
                    email_verified: true,
                    phone_number_bound: false
                };
            });
        }
        if (method === 'complete' || method === 'complete_home') {
            const candidateProven = await this.nativeSignupPasswordProven('accepted');
            return this.write(async (client, row)=>{
                const fields = fieldsOf(row);
                const username = typeof payload.username === 'string' ? payload.username.trim() : '';
                if (!username || username.length > 100 || !fields.registration_submitted_at || fields.shop_name && fields.shop_name !== username) {
                    throw new Error('iOS 注册成功页与账号提交检查点不一致。');
                }
                const duplicate = await client.query(`SELECT 1 FROM email_accounts
        WHERE country_code=$1 AND id<>$2 AND lower(fields->'shop_name'->>'value')=lower($3)`, [
                    this.job.country,
                    this.job.accountId,
                    username
                ]);
                if (duplicate.rowCount) throw new Error('店铺名已关联其他账号。');
                const reviewRemark = formatRemarkEntry('已到注册后页面；缺少本账号本次有效取码、填写回读、单次提交与明确手机号页的关联证据，保留注册事实，不认定邮箱验证通过。');
                const confirmedPassword = this.acceptedSignupPassword(fields, candidateProven);
                const patch = {
                    shop_name: {
                        label: '店铺名',
                        value: username
                    },
                    shop_status: {
                        label: '店铺状态',
                        value: !fields.shop_status || [
                            '未注册',
                            '待复核',
                            '未知',
                            '注册失败',
                            '已注册'
                        ].includes(fields.shop_status) ? '待验证邮箱' : fields.shop_status
                    },
                    registration_confirmed: {
                        label: '注册已确认',
                        value: 'true'
                    },
                    registration_remark: {
                        label: '备注',
                        value: [
                            fields.registration_remark,
                            reviewRemark
                        ].filter(Boolean).join('\n')
                    },
                    ...confirmedPassword ? {
                        shop_password: {
                            label: '店铺密码',
                            value: confirmedPassword
                        }
                    } : {}
                };
                const updated = await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'
        AND (ios_device_udid IS NULL OR lower(ios_device_udid)=lower($4)) RETURNING id`, [
                    this.job.country,
                    this.job.accountId,
                    JSON.stringify(patch),
                    this.job.udid
                ]);
                if (!updated.rowCount) throw new Error('iOS 账号写回未完成。');
                return {
                    verified: false,
                    registration_confirmed: true,
                    verification_review_required: true,
                    store_name_cell: `账号 ${this.job.accountId} 店铺名`,
                    shop_status: patch.shop_status.value
                };
            });
        }
        throw new Error('不支持的 iOS 桌面请求。');
    }
}
