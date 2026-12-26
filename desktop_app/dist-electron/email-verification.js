import { XinlanMailbox, parseMailboxOAuth } from './adapters.js';
import { createHmac } from 'node:crypto';
import { acceptVintedPrivacy, withVintedPrivacy } from './privacy-consent.js';
import { inspectAccountSession } from './login.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { clickRegistrationControl, enterRegistrationText, pauseBeforeRegistrationClick } from './human-input.js';
import { EmailVerificationBlockedError, emailVerificationSessionBlocked, resolveVisibleSlider, throwIfSessionBlocked } from './slider-challenge.js';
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
export async function confirmVerifiedEmail(page, email, platformUrl, step) {
    const origin = new URL(platformUrl).origin;
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
        throw new Error('邮箱提交后发现封禁或站点变化');
    const result = await inspectAccountSession(page, platformUrl, email, step);
    if (!result || result.status === '待验证邮箱' || result.status === '已封禁')
        throw new Error('受保护账号设置未确认邮箱验证完成');
    return { email, status: result.status, evidence: result.remark };
}
/** Request a numeric code once through Vinted's visible resend flow. Never registers or submits a code. */
export function requestVintedEmailCode(page, email, platformUrl, step = async (_name, operation) => operation(), skipSlider = false) {
    return withVintedPrivacy(page, platformUrl, step, 'registration', () => requestEmailCode(page, email, platformUrl, step, skipSlider));
}
async function requestEmailCode(page, email, platformUrl, step, skipSlider) {
    const origin = new URL(platformUrl).origin;
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
        throw new Error('账号站点不匹配或已封禁，停止请求验证码');
    if (!new URL(page.url()).pathname.startsWith('/users/verification/email')) {
        await page.goto(new URL('/users/verification/email', origin).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
    }
    if (skipSlider)
        await throwIfSessionBlocked(page, step);
    else
        await resolveVisibleSlider(page, step);
    const current = new URL(page.url());
    if (current.origin !== origin || !['/users/verification/email', '/users/verification/email_code'].includes(current.pathname))
        throw new Error('验证码页站点不匹配');
    if (current.searchParams.get('view') !== 'notReceiveEmail') {
        await page.locator('input[name="code"]').waitFor({ timeout: 15000 });
        if (!(await page.locator('body').innerText()).toLowerCase().includes(email.toLowerCase()))
            throw new Error('验证码页账号不匹配');
        await clickRegistrationControl(page.getByText(/Didn.t receive our email\?/, { exact: true }));
        try {
            await page.waitForURL(url => url.origin === origin && url.pathname === '/users/verification/email_code'
                && url.searchParams.get('view') === 'notReceiveEmail', { timeout: 3500, waitUntil: 'domcontentloaded' });
        }
        catch {
            // The bound window has sometimes reloaded enterCode after this click.
            // Open the same observed recovery route, then validate its mailbox.
            if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/users/verification/email_code')
                throw new Error('重发入口未打开且页面已变化');
            await step('记录重发入口未切换现场', async () => { }, await scenarioScreenshot(page, { email, action: 'resend-link-stayed-on-code' }, 'resend-link-stayed-on-code'));
            await page.goto(new URL('/users/verification/email_code?view=notReceiveEmail', origin).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
        }
    }
    const input = page.locator('input[type="email"], input[name="email"]').filter({ visible: true });
    await input.waitFor({ timeout: 15000 });
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/users/verification/email_code'
        || await input.count() !== 1 || (await input.inputValue()).toLowerCase() !== email.toLowerCase())
        throw new Error('重发验证码邮箱不匹配');
    const resend = page.getByRole('button', { name: /^Resend verification code$/i });
    await resend.click({ trial: true, timeout: 5000 });
    await pauseBeforeRegistrationClick();
    await acceptVintedPrivacy(page, step, 'registration');
    await throwIfSessionBlocked(page, step);
    const requestedAfter = Date.now();
    await resend.click({ timeout: 5000 });
    if (skipSlider)
        await throwIfSessionBlocked(page, step);
    else
        await resolveVisibleSlider(page, step);
    await page.waitForURL(url => url.origin === origin && (url.pathname === '/users/verification/email'
        || (url.pathname === '/users/verification/email_code' && url.searchParams.get('view') === 'enterCode')), { timeout: 15000, waitUntil: 'domcontentloaded' });
    await page.locator('input[name="code"]').waitFor({ timeout: 15000 });
    await step('记录本次验证码请求时间', async () => { }, { requestedAfter: new Date(requestedAfter).toISOString() });
    return requestedAfter;
}
/** Fetch the Vinted mailbox code from BHMailer and submit it on the current verification page. */
export function verifyRegistrationEmail(page, options, step) {
    return withVintedPrivacy(page, options.platformUrl, step, 'registration', () => verifyEmail(page, options, step));
}
async function verifyEmail(page, options, step) {
    const origin = new URL(options.platformUrl).origin;
    const mailbox = options.mailbox ?? XinlanMailbox.fromEnv();
    if (!mailbox)
        throw new Error('心蓝 HTTP API 未配置，无法自动取码');
    let requestedAfter = options.requestedAfter;
    if (options.openFromConfirmedSettings) {
        await step('打开已核实账号的邮箱确认入口', async () => {
            if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
                throw new Error('账号站点不匹配或已封禁，停止邮箱确认');
            await page.goto(new URL('/settings/account', origin).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
            await acceptVintedPrivacy(page, step, 'registration');
            await page.getByText(options.email, { exact: false }).first().waitFor({ timeout: 15000 });
            const text = await page.locator('body').innerText();
            if (!text.toLowerCase().includes(options.email.toLowerCase()))
                throw new Error('账号设置邮箱不匹配，停止邮箱确认');
            const confirm = page.getByRole('button', { name: /^(Confirm email|Conferma email)$/i })
                .or(page.getByRole('link', { name: /^(Confirm email|Conferma email)$/i })).filter({ visible: true });
            if (await confirm.count() !== 1)
                throw new Error('邮箱确认入口无法唯一识别');
            // Confirm email sends a link, not a numeric code. Use the verified resend flow.
            requestedAfter = await requestVintedEmailCode(page, options.email, options.platformUrl, step, options.skipSlider);
        });
    }
    if (new URL(page.url()).origin !== origin || !new URL(page.url()).pathname.startsWith('/users/verification/email')) {
        throw new Error('当前不是账号所属站点的邮箱验证页');
    }
    if (options.skipSlider)
        await throwIfSessionBlocked(page, step);
    else
        await resolveVisibleSlider(page, step);
    // A restored window may already show the resend form. Ask for a fresh code
    // before choosing the code input; the form contains an email input instead.
    if (!Number.isFinite(requestedAfter))
        requestedAfter = await step('请求当前邮箱的新验证码', () => requestVintedEmailCode(page, options.email, options.platformUrl, step, options.skipSlider));
    await page.locator('input:visible').first().waitFor({ timeout: 15000 });
    if (!(await page.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase()))
        throw new Error('邮箱验证页面账号不匹配');
    const explicitInput = page.locator('input[autocomplete="one-time-code"], input[name="code"], input[inputmode="numeric"]').filter({ visible: true });
    const scopedInput = page.locator('main input:visible, [role="dialog"] input:visible');
    const input = await explicitInput.count() ? explicitInput : await scopedInput.count() ? scopedInput : page.locator('input:visible');
    if (await input.count() !== 1)
        throw new Error('邮箱验证码输入框不唯一');
    await step('保存邮箱验证码页场景截图', async () => { }, await scenarioScreenshot(page, { email: options.email, action: 'email-code-entry' }, 'email-code-entry'));
    const oauth = parseMailboxOAuth(options.loginCredentials);
    const code = await step('从心蓝读取当前账号 Vinted 验证码', async () => {
        const deadline = Date.now() + (options.timeoutMs ?? 180000);
        const configuredRequests = Number(options.maxMailRequests ?? process.env.XINLAN_BHMAILER_MAX_ATTEMPTS ?? 3);
        const maxRequests = Number.isFinite(configuredRequests) ? Math.max(1, Math.min(30, Math.floor(configuredRequests))) : 3;
        let requests = 0;
        let lastError;
        while (Date.now() < deadline && requests < maxRequests) {
            await throwIfSessionBlocked(page, step);
            if (new URL(page.url()).origin !== origin || !new URL(page.url()).pathname.startsWith('/users/verification/email')) {
                throw new Error('取码期间页面已离开邮箱验证');
            }
            await acceptVintedPrivacy(page, step, 'registration');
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
                    await page.waitForTimeout(20000);
            }
        }
        throw lastError ?? new Error('未收到当前邮箱可唯一核验的有效验证码');
    });
    await step('填写并提交当前账号邮箱验证码', async () => {
        await throwIfSessionBlocked(page, step);
        if (new URL(page.url()).origin !== origin
            || !new URL(page.url()).pathname.startsWith('/users/verification/email')
            || !(await page.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase())) {
            throw new Error('提交前邮箱账号或站点发生变化');
        }
        if (await input.count() !== 1)
            throw new Error('邮箱验证码输入框不唯一');
        const submitRequests = [];
        const isVerificationPost = (url, method) => {
            const target = new URL(url);
            return method === 'POST' && target.origin === origin && /verification|email_code/i.test(target.pathname);
        };
        const onRequest = (request) => {
            if (isVerificationPost(request.url(), request.method()))
                submitRequests.push({ path: new URL(request.url()).pathname });
        };
        const onResponse = (response) => {
            const request = response.request();
            if (!isVerificationPost(request.url(), request.method()))
                return;
            const pending = submitRequests.find(item => item.path === new URL(request.url()).pathname && item.status === undefined);
            if (pending)
                pending.status = response.status();
        };
        page.on('request', onRequest);
        page.on('response', onResponse);
        try {
            await enterRegistrationText(input, code, () => acceptVintedPrivacy(page, step, 'registration'));
            if (await input.inputValue() !== code)
                throw new Error('邮箱验证码回读不一致');
            const submit = page.getByRole('button', { name: /^(Verify|Confirm|Verify email|Confirm email)$/i });
            await page.waitForTimeout(800);
            // The live form can start a submission while the last digit is typed.
            // Never click again when a request or busy state already appeared.
            const busy = await submit.getAttribute('aria-busy') === 'true';
            let clicked = false;
            if (!submitRequests.length && !busy) {
                await submit.click({ trial: true, timeout: 5000 });
                await pauseBeforeRegistrationClick();
                await acceptVintedPrivacy(page, step, 'registration');
                await throwIfSessionBlocked(page, step);
                if (!submitRequests.length && await submit.getAttribute('aria-busy') !== 'true') {
                    await submit.click({ timeout: 5000 });
                    clicked = true;
                }
            }
            await page.waitForURL(url => url.origin === origin && !url.pathname.startsWith('/users/verification/email'), { timeout: 25000, waitUntil: 'domcontentloaded' }).catch(() => { throw new Error('验证码已填写，但页面未确认提交成功；停止再次提交并核查受保护设置'); });
            await step('记录验证码提交后的页面跳转', async () => { }, { clicked, busyBeforeClick: busy, requests: submitRequests, resultPath: new URL(page.url()).pathname });
        }
        finally {
            page.off('request', onRequest);
            page.off('response', onResponse);
        }
    });
    const confirmed = await step('从受保护设置核实邮箱验证结果', () => confirmVerifiedEmail(page, options.email, options.platformUrl, step));
    await step('记录邮箱验证完成及后续待验证状态', async () => { }, confirmed);
}
/** Continue an already registered account from Open without submitting registration again. */
export async function continueBoundEmailVerification(page, previous, options, step, save) {
    const current = new URL(page.url());
    const codePage = current.origin === new URL(options.platformUrl).origin
        && current.pathname.startsWith('/users/verification/email');
    const pending = previous.status === '待验证邮箱' || previous.emailPendingObserved
        || (codePage && previous.preserveStatus && ['验证邮箱失败', '未知'].includes(previous.status));
    if (!pending || previous.status === '已封禁')
        return previous;
    let verified;
    try {
        await step('继续绑定账号的邮箱验证码验证', () => verifyRegistrationEmail(page, {
            ...options, openFromConfirmedSettings: !codePage,
        }, step));
        const observed = await step('复核绑定邮箱已验证及下一待验证项', () => inspectAccountSession(page, options.platformUrl, options.email, step));
        if (!observed || ['待验证邮箱', '验证邮箱失败', '未知'].includes(observed.status))
            throw new Error('受保护设置未确认邮箱验证完成');
        verified = observed;
    }
    catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        let result;
        if (error instanceof EmailVerificationBlockedError || await emailVerificationSessionBlocked(page)) {
            const capture = await scenarioScreenshot(page, { email: options.email, action: 'email-verification-session-blocked' }, 'email-verification-session-blocked');
            result = { status: '验证邮箱失败', registrationConfirmed: true,
                remark: `${new EmailVerificationBlockedError().message}${capture.screenshot ? `；现场 ${capture.screenshot}` : ''}` };
        }
        else if (current.origin === new URL(options.platformUrl).origin
            && (new URL(page.url()).pathname.startsWith('/main/banned')
                || await page.getByRole('heading', { name: /^Your account is blocked$/i }).isVisible().catch(() => false))) {
            result = { status: '已封禁', registrationConfirmed: true, remark: '邮箱验证期间出现明确封禁页面' };
        }
        else {
            result = { status: previous.status, preserveStatus: true, remark: `邮箱验证码验证未完成，保留原状态：${reason}` };
        }
        await step('保存邮箱验证分支结果', () => save(result));
        return result;
    }
    await step('保存邮箱已验证及下一待验证项', () => save(verified));
    return verified;
}
