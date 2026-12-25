import { pendingVerificationFromSettings } from './verification-status.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { verifyVintedPage } from './registration.js';
export async function acceptPrivacy(page) {
    const button = page.getByRole('button', { name: /^(Accept all|Accetta tutt[oi])$/i }).filter({ visible: true });
    if (await button.count() === 1)
        await button.click();
}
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
            if (/^\/member\/(login|register|signup)/.test(path))
                return null;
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
    if (!options.password)
        return { status: '未知', remark: '当前未登录且缺少已保存的店铺密码；不能据此判定未注册，也不使用邮箱密码代替' };
    await step('选择邮箱登录', async () => {
        await page.goto(new URL('/member/login', options.platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
        verifyVintedPage(page.url(), options.platformUrl);
        await acceptPrivacy(page);
        const emailChoice = page.getByTestId('auth-select-type--login-email').filter({ visible: true });
        if (await emailChoice.count() === 1)
            await emailChoice.click();
    });
    await step('填写并核对当前账号店铺凭据', async () => {
        verifyVintedPage(page.url(), options.platformUrl);
        const login = page.locator('input[name="login"], input[name="email"]').filter({ visible: true });
        const password = page.locator('input[name="password"]').filter({ visible: true });
        await login.waitFor({ timeout: 12000 });
        if (await login.count() !== 1 || await password.count() !== 1)
            throw new Error('无法唯一识别邮箱登录表单');
        await login.fill(options.email);
        await password.fill(options.password);
        const showPassword = page.getByRole('checkbox', { name: /^(Show password|Mostra password)$/i }).filter({ visible: true });
        if (await showPassword.count() === 1)
            await showPassword.check();
        if (await login.inputValue() !== options.email || await password.inputValue() !== options.password)
            throw new Error('登录凭据回读不一致');
    });
    await step('提交登录一次', async () => {
        verifyVintedPage(page.url(), options.platformUrl);
        const submit = page.getByRole('button', { name: /^(Log in|Sign in|Continue|Accedi|Continua)$/i }).filter({ visible: true });
        if (await submit.count() !== 1)
            throw new Error('无法唯一识别登录提交按钮');
        await submit.click();
    });
    return step('复核登录结果及账号归属', async () => {
        for (let attempt = 0; attempt < 8; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 500));
            const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
            if (/^\/main\/banned/.test(path))
                return { status: '已封禁', remark: '登录后确认封禁' };
            if (/^\/users\/verification\/phone/.test(path))
                return { status: '待验证手机号', remark: '登录后要求手机验证' };
            if (await page.locator('[role="alert"]:visible, [aria-invalid="true"]:visible, iframe[title*="captcha" i]:visible').count())
                return { status: '未知', remark: '登录表单错误或需要安全验证；不能据此判断未注册' };
            const verified = await inspectAccountSession(page, options.platformUrl, options.email, step);
            if (verified)
                return verified;
        }
        return { status: '未知', remark: '登录尚未确认，不重复提交，不自动注册' };
    });
}
