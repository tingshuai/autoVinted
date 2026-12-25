import { XinlanMailbox, parseMailboxOAuth } from './adapters.js';
import { createHmac } from 'node:crypto';
import { acceptPrivacy } from './login.js';
import { pendingVerificationFromSettings } from './verification-status.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { clickRegistrationControl, enterRegistrationText, pauseBeforeRegistrationClick } from './human-input.js';
export function authenticatorCode(secret, now = Date.now()) {
    const normalized = secret.replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z2-7]{16,}=*$/.test(normalized))
        throw new Error('邮箱验证器密钥格式无效');
    const bits = [...normalized.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
    const key = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
    const digest = createHmac('sha1', key).update(counter).digest();
    return ((digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
}
/** A redirect alone is not proof: read the bound email from protected settings. */
export async function confirmVerifiedEmail(page, email, platformUrl) {
    const origin = new URL(platformUrl).origin;
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
        throw new Error('邮箱提交后发现封禁或站点变化');
    const probe = await page.context().newPage();
    try {
        await probe.goto(new URL('/settings/account', origin).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await probe.getByText(email, { exact: false }).first().waitFor({ timeout: 15000 });
        if (new URL(probe.url()).origin !== origin || new URL(probe.url()).pathname !== '/settings/account'
            || new URL(page.url()).pathname.startsWith('/main/banned'))
            throw new Error('无法从受保护账号设置确认邮箱验证');
        const text = await probe.locator('body').innerText();
        const emails = text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
        if (!emails.some(value => value.toLowerCase() === email.toLowerCase()))
            throw new Error('验证后的账号设置邮箱不匹配');
        const pending = pendingVerificationFromSettings(text);
        if (pending?.status === '待验证邮箱' || await probe.getByRole('button', { name: /^(Confirm email|Conferma email)$/i }).filter({ visible: true }).count())
            throw new Error('账号设置仍要求邮箱验证');
        return { email, status: pending?.status ?? '正常', evidence: text, ...await scenarioScreenshot(probe, { email, action: 'email-verification-complete' }, 'email-verified-settings') };
    }
    finally {
        await probe.close();
        await page.bringToFront();
    }
}
/** Request a numeric code once through Vinted's visible resend flow. Never registers or submits a code. */
export async function requestVintedEmailCode(page, email, platformUrl) {
    const origin = new URL(platformUrl).origin;
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
        throw new Error('账号站点不匹配或已封禁，停止请求验证码');
    await page.goto(new URL('/users/verification/email', origin).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.locator('input[name="code"]').waitFor({ timeout: 15000 });
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/users/verification/email'
        || !(await page.locator('body').innerText()).toLowerCase().includes(email.toLowerCase()))
        throw new Error('验证码页账号不匹配');
    await clickRegistrationControl(page.getByText(/Didn.t receive our email\?/, { exact: true }));
    const input = page.locator('input[type="email"], input[name="email"]').filter({ visible: true });
    await input.waitFor({ timeout: 15000 });
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/users/verification/email_code'
        || await input.count() !== 1 || (await input.inputValue()).toLowerCase() !== email.toLowerCase())
        throw new Error('重发验证码邮箱不匹配');
    const resend = page.getByRole('button', { name: /^Resend verification code$/i });
    await resend.click({ trial: true, timeout: 5000 });
    await pauseBeforeRegistrationClick();
    const requestedAfter = Date.now();
    await resend.click({ timeout: 5000 });
    await page.waitForURL(url => url.origin === origin && (url.pathname === '/users/verification/email'
        || (url.pathname === '/users/verification/email_code' && url.searchParams.get('view') === 'enterCode')), { timeout: 15000, waitUntil: 'domcontentloaded' });
    await page.locator('input[name="code"]').waitFor({ timeout: 15000 });
    return requestedAfter;
}
/** Fetch the Vinted mailbox code from BHMailer and submit it on the current verification page. */
export async function verifyRegistrationEmail(page, options, step) {
    const origin = new URL(options.platformUrl).origin;
    let requestedAfter = options.requestedAfter;
    if (options.openFromConfirmedSettings) {
        await step('打开已核实账号的邮箱确认入口', async () => {
            if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
                throw new Error('账号站点不匹配或已封禁，停止邮箱确认');
            await page.goto(new URL('/settings/account', origin).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
            await acceptPrivacy(page);
            await page.getByText(options.email, { exact: false }).first().waitFor({ timeout: 15000 });
            const text = await page.locator('body').innerText();
            if (!text.toLowerCase().includes(options.email.toLowerCase()))
                throw new Error('账号设置邮箱不匹配，停止邮箱确认');
            const confirm = page.getByRole('button', { name: /^(Confirm email|Conferma email)$/i }).filter({ visible: true });
            if (await confirm.count() !== 1)
                throw new Error('邮箱确认入口无法唯一识别');
            // Confirm email sends a link, not a numeric code. Use the verified resend flow.
            requestedAfter = await requestVintedEmailCode(page, options.email, options.platformUrl);
        });
    }
    if (new URL(page.url()).origin !== origin || !new URL(page.url()).pathname.startsWith('/users/verification/email')) {
        throw new Error('当前不是账号所属站点的邮箱验证页');
    }
    await page.locator('input[name="code"], input[autocomplete="one-time-code"], main input, input').filter({ visible: true }).first().waitFor({ timeout: 15000 });
    if (!(await page.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase())) {
        throw new Error('邮箱验证页面账号不匹配');
    }
    const mailbox = options.mailbox ?? XinlanMailbox.fromEnv();
    if (!mailbox)
        throw new Error('心蓝 HTTP API 未配置，无法自动取码');
    const explicitInput = page.locator('input[autocomplete="one-time-code"], input[name="code"], input[inputmode="numeric"]').filter({ visible: true });
    const scopedInput = page.locator('main input:visible, [role="dialog"] input:visible');
    const input = await explicitInput.count() ? explicitInput : await scopedInput.count() ? scopedInput : page.locator('input:visible');
    if (await input.count() !== 1)
        throw new Error('邮箱验证码输入框不唯一');
    await step('保存邮箱验证码页场景截图', async () => { }, await scenarioScreenshot(page, { email: options.email, action: 'email-code-entry' }, 'email-code-entry'));
    // A recovered page has no reliable request time. Request one fresh code instead
    // of accepting an unrelated code from the default mailbox lookback window.
    if (!Number.isFinite(requestedAfter))
        requestedAfter = await step('请求当前邮箱的新验证码', () => requestVintedEmailCode(page, options.email, options.platformUrl));
    const oauth = parseMailboxOAuth(options.loginCredentials);
    const code = await step('从心蓝读取当前账号 Vinted 验证码', async () => {
        const deadline = Date.now() + (options.timeoutMs ?? 180000);
        const configuredRequests = Number(options.maxMailRequests ?? process.env.XINLAN_BHMAILER_MAX_ATTEMPTS ?? 3);
        const maxRequests = Number.isFinite(configuredRequests) ? Math.max(1, Math.min(10, Math.floor(configuredRequests))) : 3;
        let requests = 0;
        let lastError;
        while (Date.now() < deadline && requests < maxRequests) {
            if (new URL(page.url()).origin !== origin || !new URL(page.url()).pathname.startsWith('/users/verification/email')) {
                throw new Error('取码期间页面已离开邮箱验证');
            }
            try {
                requests++;
                return await mailbox.codeFor(options.email, {
                    pass: options.mailPassword,
                    tfakey: options.twoFactorAuth,
                    proofemail: options.recoveryEmail,
                    ...oauth,
                }, { platformUrl: options.platformUrl, requestedAfter, onReceipt: async (receipt) => {
                        const { code: _code, ...evidence } = receipt;
                        await step('核对验证码邮件邮箱、发件人、收件人和本次请求时间', async () => { }, evidence);
                    } });
            }
            catch (error) {
                lastError = error instanceof Error ? error : new Error(String(error));
                if (requests < maxRequests)
                    await page.waitForTimeout(3000);
            }
        }
        throw lastError ?? new Error('未收到当前邮箱可唯一核验的有效验证码');
    });
    await step('填写并提交当前账号邮箱验证码', async () => {
        if (new URL(page.url()).origin !== origin
            || !new URL(page.url()).pathname.startsWith('/users/verification/email')
            || !(await page.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase())) {
            throw new Error('提交前邮箱账号或站点发生变化');
        }
        if (await input.count() !== 1)
            throw new Error('邮箱验证码输入框不唯一');
        await enterRegistrationText(input, code);
        if (await input.inputValue() !== code)
            throw new Error('邮箱验证码回读不一致');
        await clickRegistrationControl(page.getByRole('button', { name: /^(Verify|Confirm|Verify email|Confirm email)$/i }), { timeout: 5000 });
        await page.waitForURL(url => url.origin === origin && !url.pathname.startsWith('/users/verification/email'), { timeout: 25000, waitUntil: 'domcontentloaded' });
    });
    const confirmed = await step('从受保护设置核实邮箱验证结果', () => confirmVerifiedEmail(page, options.email, options.platformUrl));
    await step('记录邮箱验证完成及后续待验证状态', async () => { }, confirmed);
}
