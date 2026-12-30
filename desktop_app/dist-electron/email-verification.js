import { parseMailboxOAuth } from './adapters.js';
import { createHmac } from 'node:crypto';
import { acceptVintedPrivacy, withVintedPrivacy } from './privacy-consent.js';
import { inspectAccountSession } from './login.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { clickRegistrationControl, enterRegistrationText, pauseBeforeRegistrationClick } from './human-input.js';
import { EmailVerificationBlockedError, emailVerificationBlockError, resolveVisibleSlider, throwIfSessionBlocked } from './slider-challenge.js';
import { pollVintedCodeMail } from './vinted-mail.js';
import { vintedPageLoad, waitForVintedPage } from './vinted-page-wait.js';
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
    const wait = (read, navigate) => waitForVintedPage(page, platformUrl, async () => {
        await throwIfSessionBlocked(page, step);
        const current = new URL(page.url());
        if (!['/users/verification/email', '/users/verification/email_code'].includes(current.pathname))
            throw new Error('验证码页发生非预期跳转，停止请求验证码');
        if (!skipSlider)
            await resolveVisibleSlider(page, step);
        return read();
    }, { navigate, step, phase: 'registration' });
    await wait(async () => await page.locator('body').count() ? true : undefined, new URL(page.url()).pathname.startsWith('/users/verification/email') ? undefined : new URL('/users/verification/email', origin).href);
    const current = new URL(page.url());
    if (current.origin !== origin || !['/users/verification/email', '/users/verification/email_code'].includes(current.pathname))
        throw new Error('验证码页站点不匹配');
    if (current.searchParams.get('view') !== 'notReceiveEmail') {
        const link = await wait(async () => {
            const code = page.locator('input[name="code"]').filter({ visible: true });
            const link = page.getByText(/Didn.t receive our email\?/, { exact: true }).filter({ visible: true });
            if (await code.count() > 1 || await link.count() > 1)
                throw new Error('验证码输入框或重发入口无法唯一识别');
            return await code.count() === 1 && await link.count() === 1 ? link : undefined;
        });
        if (!(await page.locator('body').innerText()).toLowerCase().includes(email.toLowerCase()))
            throw new Error('验证码页账号不匹配');
        let returnedToCode = false;
        const observedNavigation = (frame) => {
            if (frame !== page.mainFrame())
                return;
            const url = new URL(frame.url());
            returnedToCode ||= url.origin === origin && url.pathname === '/users/verification/email_code' && url.searchParams.get('view') === 'enterCode';
        };
        page.on('framenavigated', observedNavigation);
        let recovery;
        try {
            await clickRegistrationControl(link, { timeout: 5000, noWaitAfter: true });
            recovery = await wait(async () => {
                const target = new URL(page.url());
                if (target.pathname === '/users/verification/email_code' && target.searchParams.get('view') === 'notReceiveEmail')
                    return false;
                if (returnedToCode && await page.locator('input[name="code"]').isVisible())
                    return true;
            });
        }
        finally {
            page.off('framenavigated', observedNavigation);
        }
        if (recovery) {
            // The known recovery is triggered by an actual post-click navigation back
            // to enterCode, never by elapsed loading time or a second resend click.
            await step('记录重发入口实际返回验证码页，恢复已核实重发路径', async () => { }, await scenarioScreenshot(page, { email, action: 'resend-link-returned-to-code' }, 'resend-link-stayed-on-code'));
            await wait(async () => new URL(page.url()).searchParams.get('view') === 'notReceiveEmail' ? true : undefined, new URL('/users/verification/email_code?view=notReceiveEmail', origin).href);
        }
    }
    const input = page.locator('input[type="email"], input[name="email"]').filter({ visible: true });
    await wait(async () => {
        if (await input.count() > 1)
            throw new Error('重发验证码邮箱输入框不唯一');
        return await input.count() === 1 ? true : undefined;
    });
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/users/verification/email_code'
        || await input.count() !== 1 || (await input.inputValue()).toLowerCase() !== email.toLowerCase())
        throw new Error('重发验证码邮箱不匹配');
    const resend = page.getByRole('button', { name: /^Resend verification code$/i });
    await wait(async () => {
        const visible = resend.filter({ visible: true });
        if (await visible.count() > 1)
            throw new Error('重发验证码按钮不唯一');
        return await visible.count() === 1 && await visible.isEnabled() ? true : undefined;
    });
    await resend.click({ trial: true, timeout: 5000 });
    await pauseBeforeRegistrationClick();
    await acceptVintedPrivacy(page, step, 'registration');
    await throwIfSessionBlocked(page, step);
    const requestedAfter = Date.now();
    await resend.click({ timeout: 5000, noWaitAfter: true });
    if (skipSlider)
        await throwIfSessionBlocked(page, step);
    else
        await resolveVisibleSlider(page, step);
    await wait(async () => {
        const url = new URL(page.url());
        if (!(url.pathname === '/users/verification/email' || (url.pathname === '/users/verification/email_code' && url.searchParams.get('view') === 'enterCode')))
            return;
        const code = page.locator('input[name="code"]').filter({ visible: true });
        if (await code.count() > 1)
            throw new Error('邮箱验证码输入框不唯一');
        return await code.count() === 1 ? true : undefined;
    });
    await step('记录本次验证码请求时间', async () => { }, { requestedAfter: new Date(requestedAfter).toISOString() });
    return requestedAfter;
}
/** Fetch the Vinted mailbox code from BHMailer and submit it on the current verification page. */
export function verifyRegistrationEmail(page, options, step) {
    return withVintedPrivacy(page, options.platformUrl, step, 'registration', () => verifyEmail(page, options, step));
}
async function verifyEmail(page, options, step) {
    const origin = new URL(options.platformUrl).origin;
    const mailbox = options.mailbox;
    if (!mailbox)
        throw new Error('共享心蓝未连接，无法自动取码');
    const prepared = await step('取码前核对并准备共享心蓝邮箱', () => mailbox.prepare?.(options.email, () => throwIfSessionBlocked(page, step)) ?? Promise.resolve());
    if (prepared)
        await step('关联共享心蓝配置与本次取码任务', async () => { }, prepared);
    let requestedAfter = options.requestedAfter;
    if (options.openFromConfirmedSettings) {
        await step('打开已核实账号的邮箱确认入口', async () => {
            if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname.startsWith('/main/banned'))
                throw new Error('账号站点不匹配或已封禁，停止邮箱确认');
            const confirm = page.getByRole('button', { name: /^(Confirm email|Conferma email)$/i })
                .or(page.getByRole('link', { name: /^(Confirm email|Conferma email)$/i })).filter({ visible: true });
            await waitForVintedPage(page, options.platformUrl, async () => {
                await throwIfSessionBlocked(page, step);
                if (new URL(page.url()).pathname !== '/settings/account')
                    throw new Error('账号设置发生非预期跳转，停止邮箱确认');
                const text = await page.evaluate(() => document.body?.innerText ?? '');
                const emails = text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
                if (emails.length && !emails.some(value => value.toLowerCase() === options.email.trim().toLowerCase()))
                    throw new Error('账号设置邮箱不匹配，停止邮箱确认');
                if (await confirm.count() > 1)
                    throw new Error('邮箱确认入口无法唯一识别');
                return emails.length && await confirm.count() === 1 ? true : undefined;
            }, { navigate: new URL('/settings/account', origin).href, step, phase: 'registration' });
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
    // Shared delivery always starts after mailbox preparation, including newly registered accounts.
    if ((mailbox.prepare && !options.openFromConfirmedSettings) || !Number.isFinite(requestedAfter))
        requestedAfter = await step('请求当前邮箱的新验证码', () => requestVintedEmailCode(page, options.email, options.platformUrl, step, options.skipSlider));
    const input = await waitForVintedPage(page, options.platformUrl, async () => {
        await throwIfSessionBlocked(page, step);
        if (!new URL(page.url()).pathname.startsWith('/users/verification/email'))
            throw new Error('等待验证码输入时页面已离开邮箱验证');
        const text = await page.evaluate(() => document.body?.innerText ?? '');
        const addresses = text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
        if (addresses.length && !addresses.some(value => value.toLowerCase() === options.email.trim().toLowerCase()))
            throw new Error('邮箱验证页面账号不匹配');
        if (!addresses.length)
            return;
        const explicitInput = page.locator('input[autocomplete="one-time-code"], input[name="code"], input[inputmode="numeric"]').filter({ visible: true });
        const scopedInput = page.locator('main input:visible, [role="dialog"] input:visible');
        const candidate = await explicitInput.count() ? explicitInput : await scopedInput.count() ? scopedInput : page.locator('input:visible');
        if (await candidate.count() > 1)
            throw new Error('邮箱验证码输入框不唯一');
        return await candidate.evaluateAll(elements => elements.length === 1 && !elements[0].matches(':disabled')) ? candidate : undefined;
    }, { step, phase: 'registration' });
    await step('保存邮箱验证码页场景截图', async () => { }, await scenarioScreenshot(page, { email: options.email, action: 'email-code-entry' }, 'email-code-entry'));
    const oauth = parseMailboxOAuth(options.loginCredentials);
    const checkVerificationPage = async () => {
        await throwIfSessionBlocked(page, step);
        if (new URL(page.url()).origin !== origin || !new URL(page.url()).pathname.startsWith('/users/verification/email')) {
            throw new Error('取码期间页面已离开邮箱验证');
        }
        await acceptVintedPrivacy(page, step, 'registration');
    };
    const code = await step('从心蓝读取当前账号 Vinted 验证码', () => pollVintedCodeMail({
        timeoutMs: options.timeoutMs,
        maxRequests: options.maxMailRequests,
        wait: milliseconds => page.waitForTimeout(milliseconds),
        checkPage: checkVerificationPage,
        read: () => mailbox.codeFor(options.email, {
            pass: options.mailPassword,
            tfakey: options.twoFactorAuth,
            proofemail: options.recoveryEmail,
            ...oauth,
        }, { platformUrl: options.platformUrl, requestedAfter, checkPage: checkVerificationPage, onReceipt: async (receipt) => {
                const { code: _code, ...evidence } = receipt;
                await step('核对验证码邮件邮箱、发件人、收件人和本次请求时间', async () => { }, evidence);
            } }),
    }));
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
            const submit = page.getByRole('button', { name: /^(Verify|Confirm|Verify email|Confirm email)$/i }).filter({ visible: true });
            await page.waitForTimeout(800);
            // The live form can start a submission while the last digit is typed.
            // Never click again when a request or busy state already appeared.
            await waitForVintedPage(page, options.platformUrl, async () => {
                await throwIfSessionBlocked(page, step);
                if (submitRequests.length || !new URL(page.url()).pathname.startsWith('/users/verification/email'))
                    return true;
                if (await submit.count() > 1)
                    throw new Error('邮箱验证码提交按钮不唯一');
                return await submit.count() === 1 && (await submit.isEnabled() || await submit.getAttribute('aria-busy') === 'true') ? true : undefined;
            }, { step, phase: 'registration' });
            const busy = await submit.count() === 1 && await submit.getAttribute('aria-busy') === 'true';
            let clicked = false;
            if (!submitRequests.length && !busy && new URL(page.url()).pathname.startsWith('/users/verification/email')) {
                await submit.click({ trial: true, timeout: 5000 });
                await pauseBeforeRegistrationClick();
                await acceptVintedPrivacy(page, step, 'registration');
                await throwIfSessionBlocked(page, step);
                if (!submitRequests.length && await submit.getAttribute('aria-busy') !== 'true') {
                    await submit.click({ timeout: 5000, noWaitAfter: true });
                    clicked = true;
                }
            }
            // Submission has one bounded observation budget. A slow redirect must not
            // prevent the protected-settings check below, and never causes a repeat click.
            const resultLoad = vintedPageLoad(page);
            let redirectObserved = false;
            try {
                const deadline = Date.now() + 25000;
                do {
                    await throwIfSessionBlocked(page, step);
                    await resultLoad.check();
                    await acceptVintedPrivacy(page, step, 'registration');
                    const url = new URL(page.url());
                    if (url.origin !== origin)
                        throw new Error('验证码提交后站点发生变化');
                    if (!url.pathname.startsWith('/users/verification/email')) {
                        redirectObserved = true;
                        break;
                    }
                    if (await page.locator('form [role="alert"]:visible, form [aria-invalid="true"]:visible').count())
                        throw new Error('验证码提交后页面报告明确错误，停止再次提交');
                    await page.waitForTimeout(250);
                } while (Date.now() < deadline);
            }
            finally {
                resultLoad.dispose();
            }
            await step('记录验证码提交后的页面跳转', async () => { }, { clicked, busyBeforeClick: busy, requests: submitRequests, redirectObserved, resultPath: new URL(page.url()).pathname,
                ...(!redirectObserved ? { reason: '提交结果观察期内未跳转；不重复提交，继续核查受保护设置' } : {}) });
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
        const blocked = error instanceof EmailVerificationBlockedError ? error : await emailVerificationBlockError(page);
        if (blocked) {
            const capture = await scenarioScreenshot(page, { email: options.email, action: 'email-verification-session-blocked' }, 'email-verification-session-blocked');
            result = { status: '验证邮箱失败', registrationConfirmed: true,
                remark: `${blocked.message}${capture.screenshot ? `；现场 ${capture.screenshot}` : ''}` };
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
