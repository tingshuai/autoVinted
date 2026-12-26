import { pendingVerificationFromSettings } from './verification-status.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { verifyVintedPage } from './registration.js';
import { acceptVintedPrivacy, withVintedPrivacy } from './privacy-consent.js';
import { enrichWalletProvider } from './wallet-enrichment.js';
import { collectWalletPaymentProvider } from './wallet-provider.js';
const authenticationPath = /^\/member\/(?:login|register|signup)(?:\/|$)/;
const loginEntry = (page) => page.getByTestId('header--login-button').filter({ visible: true });
async function visiblyBanned(page, platformUrl) {
    if (page.isClosed())
        return false;
    let path;
    try {
        path = verifyVintedPage(page.url(), platformUrl).pathname;
    }
    catch {
        return false;
    }
    return /^\/main\/banned(?:\/|$)/.test(path) || await page.getByRole('heading', {
        name: /^(Your account is blocked|Il tuo account è (?:stato )?bloccato)$/i,
    }).filter({ visible: true }).first().isVisible().catch(() => false);
}
async function rememberAccountStatus(result, page, step) {
    if (step)
        await step('记录受保护页面的账号状态证据', async () => { }, {
            outcome: result.status, ...await scenarioScreenshot(page, { action: 'protected-account-status', outcome: result.status }),
        });
    return result;
}
async function inspectBoundWindowBan(page, platformUrl, step) {
    // One CDP context is the bound BitBrowser profile. A wallet tab may still
    // load even when another tab in that same profile shows the ban.
    for (const candidate of page.context().pages()) {
        if (await visiblyBanned(candidate, platformUrl)) {
            return rememberAccountStatus({ status: '已封禁', remark: '绑定窗口显示明确封禁证据' }, candidate, step);
        }
    }
    return null;
}
async function inspectOpenAccountSession(page, platformUrl, email, step) {
    const settings = await inspectAccountSession(page, platformUrl, email, step);
    if (!settings || settings.status === '已封禁')
        return settings;
    // A blocked account can retain access to settings and the inbox. Check the
    // live homepage before treating a setting such as unconfirmed email as current.
    return step('访问官网首页复核当前封禁状态', async () => {
        const probe = await page.context().newPage();
        try {
            await probe.goto(new URL('/', platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 15000 });
            const deadline = Date.now() + 4500;
            do {
                verifyVintedPage(probe.url(), platformUrl);
                const ban = await inspectBoundWindowBan(page, platformUrl, step);
                if (ban)
                    return ban;
                await new Promise(resolve => setTimeout(resolve, 250));
            } while (Date.now() < deadline);
            return settings;
        }
        finally {
            await probe.close().catch(() => { });
            await page.bringToFront().catch(() => { });
        }
    });
}
export async function enrichBoundLoginWallet(page, platformUrl, result, step, save) {
    const observed = {};
    const enriched = await enrichWalletProvider(page, platformUrl, result, step, save, async () => {
        const probe = await page.context().newPage();
        try {
            return await collectWalletPaymentProvider(probe, platformUrl, step);
        }
        finally {
            try {
                if (result.status !== '已封禁' && result.status !== '已申诉') {
                    observed.ban = await inspectBoundWindowBan(page, platformUrl, step);
                }
            }
            finally {
                await probe.close().catch(() => { });
                await page.bringToFront().catch(() => { });
            }
        }
    });
    return observed.ban ? { ...enriched, ...observed.ban } : enriched;
}
// A public homepage or avatar alone cannot prove authentication or ownership.
export async function inspectAccountSession(page, platformUrl, email, step) {
    const remember = (result, candidate) => rememberAccountStatus(result, candidate, step);
    // Restricted accounts can still expose their settings. Preserve the stronger
    // evidence in the bound window before opening a separate settings probe.
    const existingBan = await inspectBoundWindowBan(page, platformUrl, step);
    if (existingBan)
        return existingBan;
    const probe = await page.context().newPage();
    try {
        try {
            await probe.goto(new URL('/settings/account', platformUrl).href, { waitUntil: 'commit', timeout: 120000 });
        }
        catch (error) {
            if (step)
                await step('记录账号设置导航失败现场', async () => { }, await scenarioScreenshot(probe, { action: 'account-settings-navigation-failed' }));
            throw new Error(`受保护账号设置导航未成功，保留原状态：${error instanceof Error ? error.message : String(error)}`);
        }
        await probe.locator('body').waitFor();
        const deadline = Date.now() + 120000;
        let redirectedToVerification = '';
        while (Date.now() < deadline) {
            const path = verifyVintedPage(probe.url(), platformUrl).pathname;
            await acceptVintedPrivacy(probe, step, 'login');
            const ban = await inspectBoundWindowBan(page, platformUrl, step);
            if (ban)
                return ban;
            if (/^\/users\/verification\//.test(path)) {
                redirectedToVerification = path;
                break;
            }
            if (authenticationPath.test(path) || (path === '/' && await loginEntry(probe).count() === 1)) {
                if (step)
                    await step('记录设置页跳转至未登录入口', async () => { }, await scenarioScreenshot(probe, { action: 'signed-out-settings' }));
                return null;
            }
            const text = await probe.locator('body').innerText();
            const emails = text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
            if (path === '/settings/account' && emails.length && /account settings|impostazioni account|账号设置/i.test(text)) {
                if (!emails.some(value => value.toLowerCase() === email.trim().toLowerCase()))
                    throw new Error('当前窗口登录邮箱与绑定账号不一致，停止操作');
                if (/haven.t confirmed your email|confirm email\.|email.*non.*confermat/i.test(text)
                    || await probe.getByRole('link', { name: /^(Confirm email|Conferma email)$/i }).filter({ visible: true }).count())
                    return await remember({ status: '待验证邮箱', remark: '已注册且已登录，账号邮箱已核对；等待完成邮箱验证' }, probe);
                if (!/phone number|numero di telefono|手机号/i.test(text)) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                    continue;
                }
                const pending = pendingVerificationFromSettings(text);
                if (pending)
                    return await remember(pending, probe);
                return await remember({ status: '正常', remark: '已通过账号设置核对登录邮箱及验证提示' }, probe);
            }
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (authenticationPath.test(verifyVintedPage(page.url(), platformUrl).pathname) && await loginEntry(page).count() === 1) {
            if (step)
                await step('记录绑定窗口显示未登录入口', async () => { }, await scenarioScreenshot(page, { action: 'signed-out-bound-window' }));
            return null;
        }
        if (step)
            await step('记录未能核实账号的设置页面', async () => { }, await scenarioScreenshot(probe, { action: 'unconfirmed-account-settings' }));
        throw new Error(redirectedToVerification
            ? `受保护设置跳转至 ${redirectedToVerification}，未能核实绑定邮箱已验证，保留原状态`
            : '受保护账号设置未明确加载成功，邮箱验证结果未核实，保留原状态');
    }
    finally {
        await probe.close();
        await page.bringToFront();
    }
}
export function loginBoundAccount(page, options, step) {
    return withVintedPrivacy(page, options.platformUrl, step, 'login', () => runLogin(page, options, step));
}
async function runLogin(page, options, step) {
    verifyVintedPage(page.url(), options.platformUrl);
    const consent = () => acceptVintedPrivacy(page, step, 'login');
    await consent();
    const inspect = async () => {
        try {
            const observed = await inspectOpenAccountSession(page, options.platformUrl, options.email, step);
            if (options.previousStatus === '验证邮箱失败' && observed?.status === '待验证邮箱') {
                return { status: '验证邮箱失败', preserveStatus: true, emailPendingObserved: true,
                    remark: '受保护设置仍提示邮箱未验证，保留已记录的验证邮箱失败状态；须完成邮箱验证后再更新' };
            }
            return observed;
        }
        catch (error) {
            return { status: options.previousStatus ?? '未知',
                preserveStatus: true, remark: `账号设置核查未完成，保留原状态：${error instanceof Error ? error.message : String(error)}` };
        }
    };
    const unconfirmed = (remark) => ({ status: options.previousStatus ?? '未知', preserveStatus: true, remark });
    const existing = await step('核查受保护页面和账号邮箱', inspect);
    if (existing)
        return existing;
    const email = options.email.trim();
    const passwordValue = options.password;
    if (!email || !passwordValue)
        return unconfirmed('当前未登录，且缺少已保存的店铺邮箱或店铺密码，保留原状态');
    const emailChoice = page.getByTestId('auth-select-type--login-email').filter({ visible: true });
    const form = page.locator('form').filter({ has: page.locator('input[name="password"]:visible') }).filter({ visible: true });
    const submit = form.getByRole('button', { name: /^(Log in|Sign in|Continue|Accedi|Continua)$/i }).filter({ visible: true });
    if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email') {
        await step('从官网入口切换到登录', async () => {
            await page.goto(new URL('/', options.platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 25000 });
            verifyVintedPage(page.url(), options.platformUrl);
            await consent();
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
            await consent();
            if (await page.locator('iframe[title*="captcha" i]:visible, iframe[title*="Verification system" i]:visible').count())
                return unconfirmed('Vinted 登录需要安全验证，保留原状态');
            if (await form.locator('[role="alert"]:visible, [aria-invalid="true"]:visible').count())
                return unconfirmed('Vinted 登录表单报告错误，保留原状态并检查店铺凭据');
            if (!authenticationPath.test(path) || await form.count() === 0) {
                const verified = await inspect();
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
        return unconfirmed('已提交店铺登录，Vinted 未返回可核实的登录结果，保留原状态');
    });
}
