import { XinlanMailbox } from './adapters.js';
import { BhMailerApi, parseMailboxOAuth } from './bhmailer-api.js';
import { syncXinlanInventory } from './xinlan-inventory.js';
import { registrationEligibility } from './registration-eligibility.js';
import { pollVintedCodeMail } from './vinted-mail.js';
function fieldsOf(row) {
    return Object.fromEntries(Object.entries(row.fields ?? {}).map(([key, value]) => [key, value?.value ?? '']));
}
export async function prepareIosMailbox(db, country, accountId) {
    const { rows: [row] } = await db.query(`SELECT email,fields,registration_route,ios_device_udid
    FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled`, [country, accountId]);
    if (!row)
        throw new Error('所选邮箱账号不存在或已停用。');
    const fields = fieldsOf(row);
    if (fields.shop_email?.trim().toLowerCase() !== row.email.trim().toLowerCase()) {
        throw new Error('所选账号的邮箱字段与账号地址不一致。');
    }
    if (row.registration_route === 'bit' || row.registration_route === 'review' ||
        registrationEligibility(row.fields) === 'registered') {
        throw new Error('所选账号已绑定其他路线或已完成注册。');
    }
    let api = BhMailerApi.fromEnv();
    if (!api)
        throw new Error('心蓝连接未就绪，请先连接心蓝。');
    let inventory = await api.accountEmails();
    if (!inventory.has(row.email.trim().toLowerCase())) {
        const { prepareXinlanImport } = await import('./xinlan-client.js');
        await prepareXinlanImport(undefined);
        const receipt = await syncXinlanInventory([row.fields]);
        if (!receipt.confirmed.includes(row.email.trim().toLowerCase())) {
            throw new Error(receipt.error || '所选邮箱未能写入并读回心蓝账号清单。');
        }
        await db.query(`UPDATE email_accounts SET xinlan_inventory_confirmed=true
      WHERE country_code=$1 AND id=$2`, [country, accountId]);
        api = BhMailerApi.fromEnv();
        if (!api)
            throw new Error('心蓝连接未就绪。');
        inventory = await api.accountEmails();
        if (!inventory.has(row.email.trim().toLowerCase()))
            throw new Error('所选邮箱未能从心蓝账号清单读回。');
    }
    const response = await api.checkMail(row.email, {
        pass: fields.shop_email_password, tfakey: fields.two_factor_auth,
        proofemail: fields.recovery_email, ...parseMailboxOAuth(fields.login_credentials),
        sent: String(Date.now() - 60000), from: 'no-reply@vinted.co.uk', title: '',
        fields: '$EMAIL$||$FROMEMAIL$||$TO$||$RECEIVED$||$TITLE$||$BODYTEXT$',
    });
    if (response.code !== 0 && response.code !== 7) {
        throw new Error(`所选邮箱无法通过心蓝查收（业务码 ${response.code}），请检查邮箱授权。`);
    }
}
export class IosAccountBridge {
    db;
    job;
    constructor(db, job) {
        this.db = db;
        this.job = job;
        if (job.accountId === undefined)
            throw new Error('任务三缺少所选账号。');
    }
    async account(client = this.db) {
        const { rows: [row] } = await client.query(`SELECT email,fields,registration_route,ios_device_udid
      FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled`, [this.job.country, this.job.accountId]);
        if (!row || row.registration_route !== 'ios' || row.ios_device_udid && row.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase()) {
            throw new Error('所选账号的 iOS 路线或设备绑定已变化。');
        }
        return row;
    }
    async write(callback) {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const { rows: [row] } = await client.query(`SELECT email,fields,registration_route,ios_device_udid
        FROM email_accounts WHERE country_code=$1 AND id=$2 AND enabled FOR UPDATE`, [this.job.country, this.job.accountId]);
            if (!row || row.registration_route !== 'ios' || row.ios_device_udid &&
                row.ios_device_udid.toLowerCase() !== this.job.udid.toLowerCase()) {
                throw new Error('所选账号的 iOS 路线或设备绑定已变化。');
            }
            const result = await callback(client, row);
            await client.query('COMMIT');
            return result;
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
            client.release();
        }
    }
    async request(method, payload) {
        if (method === 'account') {
            const row = await this.account();
            const fields = fieldsOf(row);
            return { email: row.email, fields,
                registration_attempt: fields.registration_attempt || null,
                registration_ui_submitted_at: fields.registration_submitted_at ? Date.parse(fields.registration_submitted_at) / 1000 : null,
                email_code_requested_at: fields.email_code_requested_at ? Date.parse(fields.email_code_requested_at) / 1000 : null };
        }
        if (method === 'attempt')
            return this.write(async (client, row) => {
                const fields = fieldsOf(row);
                if (fields.registration_attempt || fields.registration_submitted_at) {
                    throw new Error('该账号已有注册提交尝试，不允许再次提交。');
                }
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [this.job.country, this.job.accountId, JSON.stringify({
                        registration_attempt: { label: '注册尝试', value: new Date().toISOString() },
                        shop_status: { label: '店铺状态', value: '待复核' },
                    })]);
                return { saved: true };
            });
        if (method === 'submission')
            return this.write(async (client, row) => {
                const fields = fieldsOf(row);
                if (!fields.registration_attempt || fields.registration_submitted_at) {
                    throw new Error('注册提交检查点不一致，不能覆盖既有提交事实。');
                }
                const now = new Date();
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [this.job.country, this.job.accountId, JSON.stringify({
                        registration_submitted_at: { label: '注册提交时间', value: now.toISOString() },
                    })]);
                return { requested_at: now.getTime() / 1000 };
            });
        if (method === 'resent')
            return this.write(async (client, row) => {
                const fields = fieldsOf(row);
                if (!fields.registration_submitted_at)
                    throw new Error('缺少本次注册提交时间。');
                const now = new Date();
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [this.job.country, this.job.accountId, JSON.stringify({
                        email_code_requested_at: { label: '邮箱验证码请求时间', value: now.toISOString() },
                    })]);
                return { requested_at: now.getTime() / 1000 };
            });
        if (method === 'code') {
            const row = await this.account();
            if (typeof payload.email !== 'string' || payload.email.trim().toLowerCase() !== row.email.trim().toLowerCase()) {
                throw new Error('验证码邮箱与所选账号不一致。');
            }
            const fields = fieldsOf(row);
            const submitted = Date.parse(fields.registration_submitted_at ?? '');
            const requested = Number(payload.requested_after) * 1000;
            if (!Number.isFinite(submitted) || !Number.isFinite(requested) || requested < submitted - 1000) {
                throw new Error('验证码请求时间缺少本次提交证据。');
            }
            const mailbox = XinlanMailbox.fromEnv();
            if (!mailbox)
                throw new Error('心蓝连接未就绪，请先连接心蓝。');
            const oauth = parseMailboxOAuth(fields.login_credentials);
            const code = await pollVintedCodeMail({
                read: () => mailbox.codeFor(row.email, {
                    pass: fields.shop_email_password, tfakey: fields.two_factor_auth,
                    proofemail: fields.recovery_email, ...oauth,
                }, { platformUrl: 'https://www.vinted.co.uk/', requestedAfter: requested,
                    onReceipt: async ({ code: _code, ...receipt }) => {
                        await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence ||
              jsonb_build_object('mail', $2::jsonb) WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify(receipt)]);
                    } }),
                checkPage: async () => {
                    const { rowCount } = await this.db.query(`SELECT 1 FROM desktop_ios_jobs WHERE id=$1 AND status='running'`, [this.job.id]);
                    if (!rowCount)
                        throw new Error('iOS 任务已结束，停止取码。');
                },
                wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
            });
            return { code };
        }
        if (method === 'accepted')
            return this.write(async (client, row) => {
                const fields = fieldsOf(row);
                const username = typeof payload.username === 'string' ? payload.username.trim() : '';
                if (!username || username.length > 100 || !fields.registration_submitted_at ||
                    fields.shop_name && fields.shop_name !== username) {
                    throw new Error('邮箱验证页与本次注册用户名检查点不一致。');
                }
                const duplicate = await client.query(`SELECT 1 FROM email_accounts
        WHERE country_code=$1 AND id<>$2 AND lower(fields->'shop_name'->>'value')=lower($3)`, [this.job.country, this.job.accountId, username]);
                if (duplicate.rowCount)
                    throw new Error('店铺名已关联其他账号。');
                const patch = {
                    shop_name: { label: '店铺名', value: username },
                    shop_status: { label: '店铺状态', value: fields.shop_status === '待验证手机号' ?
                            '待验证手机号' : '待验证邮箱' },
                    registration_confirmed: { label: '注册已确认', value: 'true' },
                };
                await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb
        WHERE country_code=$1 AND id=$2 AND registration_route='ios'`, [this.job.country, this.job.accountId, JSON.stringify(patch)]);
                return { saved: true, shop_status: patch.shop_status.value };
            });
        if (method === 'complete' || method === 'complete_home')
            return this.write(async (client, row) => {
                const fields = fieldsOf(row);
                const username = typeof payload.username === 'string' ? payload.username.trim() : '';
                if (!username || username.length > 100 || !fields.registration_submitted_at ||
                    fields.shop_name && fields.shop_name !== username) {
                    throw new Error('iOS 注册成功页与账号提交检查点不一致。');
                }
                const duplicate = await client.query(`SELECT 1 FROM email_accounts
        WHERE country_code=$1 AND id<>$2 AND lower(fields->'shop_name'->>'value')=lower($3)`, [this.job.country, this.job.accountId, username]);
                if (duplicate.rowCount)
                    throw new Error('店铺名已关联其他账号。');
                const phoneGate = method === 'complete';
                const patch = {
                    shop_name: { label: '店铺名', value: username },
                    shop_status: { label: '店铺状态', value: phoneGate ? '待验证手机号' : '已注册' },
                    registration_confirmed: { label: '注册已确认', value: 'true' },
                    ...(phoneGate ? { verification_email_completed: { label: '邮箱已验证', value: 'true' },
                        email_verified_at: { label: '邮箱验证时间', value: new Date().toISOString() } } : {}),
                };
                const updated = await client.query(`UPDATE email_accounts SET fields=fields || $3::jsonb,
        ios_device_udid=$4 WHERE country_code=$1 AND id=$2 AND registration_route='ios'
        AND (ios_device_udid IS NULL OR lower(ios_device_udid)=lower($4)) RETURNING id`, [this.job.country, this.job.accountId, JSON.stringify(patch), this.job.udid]);
                if (!updated.rowCount)
                    throw new Error('iOS 账号写回未完成。');
                return { verified: true, store_name_cell: `账号 ${this.job.accountId} 店铺名`,
                    shop_status: patch.shop_status.value };
            });
        throw new Error('不支持的 iOS 桌面请求。');
    }
}
