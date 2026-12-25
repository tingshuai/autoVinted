import { pendingVerificationFromSettings } from './verification-status.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { verifyVintedPage } from './registration.js';
import { clickRegistrationControl } from './human-input.js';
export async function acceptPrivacy(page) {
    const button = page.getByRole('button', { name: /^(Accept all|Accetta tutt[oi])$/i }).filter({ visible: true });
    if (await button.count() === 1)
        await clickRegistrationControl(button);
}
const authenticationPath = /^\/member\/(?:login|register|signup)(?:\/|$)/;
const loginEntry = (page) => page.getByTestId('header--login-button').filter({ visible: true });
// A public homepage or avatar alone cannot prove authentication or ownership.
export async function inspectAccountSession(page, platformUrl, email, step) {
    const remember = async (result, candidate) => {
        if (step)
            await step('记录受保护页面的账号状态证据', async () => { }, { outcome: result.status, ...await scenarioScreenshot(candidate, { email, action: 'protected-account-status', outcome: result.status }) });
        return result;
    };
    const visiblyBanned = async (candidate) => {
        const path = verifyVintedPage(candidate.url(), platformUrl).pathname;
        return /^\/main\/banned(?:\/|$)/.test(path) || await candidate.getByRole('heading', {
            name: /^(Your account is blocked|Il tuo account è (?:stato )?bloccato)$/i,
        }).filter({ visible: true }).count() > 0;
    };
    // Restricted accounts can still expose their settings. Preserve the stronger
    // evidence in the bound window before opening a separate settings probe.
    if (await visiblyBanned(page))
        return await remember({ status: '已封禁', remark: '绑定窗口显示明确封禁证据' }, page);
    const probe = await page.context().newPage();
    try {
        await probe.goto(new URL('/settings/account', platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await probe.locator('body').waitFor();
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
            const path = verifyVintedPage(probe.url(), platformUrl).pathname;
            if (await visiblyBanned(page))
                return await remember({ status: '已封禁', remark: '复核绑定窗口确认账号封禁' }, page);
            if (await visiblyBanned(probe))
                return await remember({ status: '已封禁', remark: '复核绑定窗口确认账号封禁' }, probe);
            if (/^\/users\/verification\/phone/.test(path))
                return await remember({ status: '待验证手机号', remark: '登录后要求手机验证' }, probe);
            if (/^\/users\/verification\/email/.test(path))
                return await remember({ status: '待验证邮箱', remark: '账号已注册，邮箱验证尚未完成' }, probe);
            if (/^\/users\/verification\/(?:identity|id|kyc)(?:\/|$)/.test(path))
                return await remember({ status: '待验证身份ID', remark: '账号要求身份ID验证' }, probe);
            if (authenticationPath.test(path) || (path === '/' && await loginEntry(probe).count() === 1)) {
                if (step)
                    await step('记录设置页跳转至未登录入口', async () => { }, await scenarioScreenshot(probe, { action: 'signed-out-settings' }));
                return null;
            }
            const text = await probe.locator('body').innerText();
            const emails = text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
            if (path === '/settings/account' && emails.length) {
                if (!emails.some(value => value.toLowerCase() === email.trim().toLowerCase()))
                    throw new Error('当前窗口登录邮箱与绑定账号不一致，停止操作');
                if (/haven.t confirmed your email|confirm email\.|email.*non.*confermat/i.test(text))
                    return await remember({ status: '待验证邮箱', remark: '已注册且已登录，账号邮箱已核对；等待完成邮箱验证' }, probe);
                const pending = pendingVerificationFromSettings(text);
                if (pending)
                    return await remember(pending, probe);
                return await remember({ status: '正常', remark: '已通过账号设置核对登录邮箱及验证提示' }, probe);
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (authenticationPath.test(verifyVintedPage(page.url(), platformUrl).pathname) && await loginEntry(page).count() === 1) {
            if (step)
                await step('记录绑定窗口显示未登录入口', async () => { }, await scenarioScreenshot(page, { action: 'signed-out-bound-window' }));
            return null;
        }
        if (step)
            await step('记录未能核实账号的设置页面', async () => { }, await scenarioScreenshot(probe, { action: 'unconfirmed-account-settings' }));
        throw new Error('未能从受保护的账号设置核实登录状态');
    }
    finally {
        await probe.close();
        await page.bringToFront();
    }
}
export async function loginBoundAccount(page, options, step) {
    verifyVintedPage(page.url(), options.platformUrl);
    await step('接受隐私弹窗', () => acceptPrivacy(page));
    const existing = await step('核查受保护页面和账号邮箱', () => inspectAccountSession(page, options.platformUrl, options.email, step));
    if (existing)
        return existing;
    const email = options.email.trim();
    const passwordValue = options.password;
    if (!email || !passwordValue)
        return { status: '未知', remark: '当前未登录，且缺少已保存的店铺邮箱或店铺密码' };
    const emailChoice = page.getByTestId('auth-select-type--login-email').filter({ visible: true });
    const form = page.locator('form').filter({ has: page.locator('input[name="password"]:visible') }).filter({ visible: true });
    const submit = form.getByRole('button', { name: /^(Log in|Sign in|Continue|Accedi|Continua)$/i }).filter({ visible: true });
    if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email') {
        await step('从官网入口切换到登录', async () => {
            await page.goto(new URL('/', options.platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
            verifyVintedPage(page.url(), options.platformUrl);
            await acceptPrivacy(page);
            await loginEntry(page).click({ timeout: 15000 });
            const switchToLogin = page.getByTestId('auth-select-type--register-switch').filter({ visible: true });
            await switchToLogin.waitFor({ timeout: 15000 });
            verifyVintedPage(page.url(), options.platformUrl);
            await switchToLogin.click();
            await page.waitForURL(url => url.pathname === '/member/login/select_type', { waitUntil: 'domcontentloaded', timeout: 12000 });
        });
        await step('选择邮箱登录', async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
                if (path === '/member/login/email')
                    return;
                if (path !== '/member/login/select_type')
                    throw new Error('当前页面已离开登录方式选择页');
                await emailChoice.click({ timeout: 12000 });
                try {
                    await page.waitForURL(url => url.pathname === '/member/login/email', { waitUntil: 'domcontentloaded', timeout: 6000 });
                    return;
                }
                catch (error) {
                    if (!(error instanceof Error) || error.name !== 'TimeoutError' || attempt === 1)
                        throw error;
                }
                await step('登录方式页未切换，复核后重试选择邮箱', async () => { }, await scenarioScreenshot(page, { action: 'login-email-choice-retry' }));
            }
        });
    }
    await step('填写并核对当前账号店铺凭据', async () => {
        if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email')
            throw new Error('当前页面不在邮箱登录表单');
        const login = form.locator('input[name="username"], input[name="login"], input[name="email"]').filter({ visible: true });
        const password = form.locator('input[name="password"]').filter({ visible: true });
        await login.waitFor({ timeout: 12000 });
        if (await login.count() !== 1 || await password.count() !== 1)
            throw new Error('无法唯一识别邮箱登录表单');
        await login.fill(email);
        await password.fill(passwordValue);
        const showPassword = form.getByRole('checkbox', { name: /^(Show password|Mostra password)$/i }).filter({ visible: true });
        if (await showPassword.count() === 1)
            await showPassword.check();
        if (await login.inputValue() !== email || await password.inputValue() !== passwordValue)
            throw new Error('登录凭据回读不一致');
    });
    await step('提交登录一次', async () => {
        if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email')
            throw new Error('当前页面已离开邮箱登录表单');
        if (await submit.count() !== 1)
            throw new Error('无法唯一识别登录提交按钮');
        await submit.click();
    });
    return step('复核登录结果及账号归属', async () => {
        const started = Date.now();
        const standardWait = started + 15000;
        const pendingWait = started + 60000;
        while (Date.now() < pendingWait) {
            const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
            if (await page.locator('iframe[title*="captcha" i]:visible, iframe[title*="Verification system" i]:visible').count())
                return { status: '未知', remark: 'Vinted 登录需要安全验证' };
            if (await form.locator('[role="alert"]:visible, [aria-invalid="true"]:visible').count())
                return { status: '未知', remark: 'Vinted 登录表单报告错误，请检查店铺凭据' };
            if (!authenticationPath.test(path) || await form.count() === 0) {
                const verified = await inspectAccountSession(page, options.platformUrl, email, step);
                if (verified)
                    return verified;
            }
            if (Date.now() >= standardWait) {
                // The login button is replaced with a spinner while the service responds.
                const ready = await submit.and(page.locator(':enabled')).count() === 1;
                if (ready || path !== '/member/login/email')
                    break;
            }
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        return { status: '未知', remark: '已提交店铺登录，Vinted 未返回可核实的登录结果' };
    });
}
