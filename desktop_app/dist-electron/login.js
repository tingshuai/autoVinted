import { pendingVerificationFromSettings } from './verification-status.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { verifyVintedPage } from './registration.js';
import { acceptVintedPrivacy, hasSecurityChallenge, withVintedPrivacy } from './privacy-consent.js';
import { enrichWalletProvider } from './wallet-enrichment.js';
import { collectWalletPaymentProvider } from './wallet-provider.js';
import { waitForVintedPage } from './vinted-page-wait.js';
import { SessionBlockedError, sessionBlocked, sessionBlockedResult } from './session-blocked.js';
import { clickRegistrationControl } from './human-input.js';
const authenticationPath = /^\/member\/(?:login|register|signup)(?:\/|$)/;
const loginEntry = (page) => page.getByTestId('header--login-button').filter({ visible: true });
class LoginChallengeError extends Error {
}
async function checkLoginChallenge(page) {
    if (await sessionBlocked(page))
        throw new SessionBlockedError(page);
    if (await hasSecurityChallenge(page))
        throw new LoginChallengeError('Vinted 登录页面要求安全验证，停止操作并保留原状态');
}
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
    if (!settings || settings.status === '已封禁' || settings.status === 'session blocked')
        return settings;
    // A blocked account can retain access to settings and the inbox. Check the
    // live homepage before treating a setting such as unconfirmed email as current.
    return step('访问官网首页复核当前封禁状态', async () => {
        const probe = await page.context().newPage();
        try {
            const homepage = await waitForVintedPage(probe, platformUrl, async () => {
                const ban = await inspectBoundWindowBan(page, platformUrl, step);
                if (ban)
                    return ban;
                await checkLoginChallenge(probe);
                const path = verifyVintedPage(probe.url(), platformUrl).pathname;
                if (!/^\/(?:catalog(?:\/.*)?)?$/.test(path))
                    throw new Error('首页复核跳转到非预期页面，保留账号状态');
                if (!/vinted/i.test(await probe.title()))
                    return;
                const entry = probe.locator('header [data-testid="header--login-button-fallback"], header [data-testid="header--login-button"], header a[href*="/select_type"]');
                if (await entry.first().isVisible() || await probe.getByTestId('user-menu-button').isVisible())
                    return null;
            }, { navigate: new URL('/', platformUrl).href, step, phase: 'login' });
            if (homepage)
                return homepage;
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
    if (await sessionBlocked(page))
        return sessionBlockedResult(page, step);
    const probe = await page.context().newPage();
    try {
        return await waitForVintedPage(probe, platformUrl, async () => {
            const path = verifyVintedPage(probe.url(), platformUrl).pathname;
            const ban = await inspectBoundWindowBan(page, platformUrl, step);
            if (ban)
                return ban;
            await checkLoginChallenge(probe);
            if (/^\/users\/verification\//.test(path)) {
                throw new Error(`受保护设置跳转至 ${path}，未能核实绑定邮箱已验证，保留原状态`);
            }
            if (authenticationPath.test(path) || (path === '/' && await loginEntry(probe).count() === 1)) {
                if (step)
                    await step('记录设置页跳转至未登录入口', async () => { }, await scenarioScreenshot(probe, { action: 'signed-out-settings' }));
                return null;
            }
            if (path !== '/settings/account' && path !== '/')
                throw new Error(`受保护设置跳转到非预期页面：${path}，保留原状态`);
            const text = await probe.evaluate(() => document.body?.innerText ?? '');
            const emails = text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
            if (path === '/settings/account' && emails.length && /account settings|impostazioni account|账号设置/i.test(text)) {
                if (!emails.some(value => value.toLowerCase() === email.trim().toLowerCase()))
                    throw new Error('当前窗口登录邮箱与绑定账号不一致，停止操作');
                const usernames = await probe.locator('input[name="username"], input[name="login"], [data-testid="account-username"]').evaluateAll(elements => [...new Set(elements.filter(element => element.getClientRects().length > 0).map(element => (element instanceof HTMLInputElement ? element.value : element.textContent ?? '').trim())
                        .filter(value => value.length > 0 && value.length <= 100 && !value.includes('@')))]);
                const username = usernames.length === 1 ? usernames[0] : undefined;
                if (/haven.t confirmed your email|confirm email\.|email.*non.*confermat/i.test(text)
                    || await probe.getByRole('link', { name: /^(Confirm email|Conferma email)$/i }).filter({ visible: true }).count())
                    return await remember({ status: '待验证邮箱', username, remark: '已注册且已登录，账号邮箱已核对；等待完成邮箱验证' }, probe);
                if (!/phone number|numero di telefono|手机号/i.test(text))
                    return;
                const pending = pendingVerificationFromSettings(text);
                if (pending)
                    return await remember({ ...pending, username }, probe);
                return await remember({ status: '正常', username, remark: '已通过账号设置核对登录邮箱及验证提示' }, probe);
            }
        }, { navigate: new URL('/settings/account', platformUrl).href, step, phase: 'login', guard: async () => {
                if (await sessionBlocked(page))
                    throw new SessionBlockedError(page);
            } });
    }
    catch (error) {
        if (error instanceof SessionBlockedError || await sessionBlocked(probe)) {
            // Read the block notice before the settings tab closes in finally.
            return await sessionBlockedResult(error instanceof SessionBlockedError ? error.sourcePage ?? probe : probe, step);
        }
        if (step)
            await step('记录未能核实账号的设置页面', async () => { }, await scenarioScreenshot(probe, { action: 'unconfirmed-account-settings' }));
        throw new Error(`受保护账号设置核查未成功，保留原状态：${error instanceof Error ? error.message : String(error)}`);
    }
    finally {
        await probe.close();
        await page.bringToFront();
    }
}
export function loginBoundAccount(page, options, step) {
    return withVintedPrivacy(page, options.platformUrl, step, 'login', () => runLogin(page, options, step))
        .catch(error => {
        if (error instanceof SessionBlockedError)
            return sessionBlockedResult(error.sourcePage ?? page, step);
        if (!(error instanceof LoginChallengeError))
            throw error;
        return { status: options.previousStatus ?? '未知', preserveStatus: true, remark: error.message };
    });
}
async function runLogin(page, options, step) {
    verifyVintedPage(page.url(), options.platformUrl);
    await checkLoginChallenge(page);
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
            if (error instanceof SessionBlockedError)
                return sessionBlockedResult(error.sourcePage ?? page, step);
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
    const ready = (locator, description) => waitForVintedPage(page, options.platformUrl, async () => {
        await checkLoginChallenge(page);
        const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
        if (path !== '/' && !authenticationPath.test(path))
            throw new Error(`${description}等待期间跳转到非预期页面：${path}`);
        const state = await locator.evaluateAll(elements => ({
            count: elements.length,
            enabled: elements.length === 1 && !elements[0].matches(':disabled,[aria-disabled="true"]'),
        }));
        if (state.count > 1)
            throw new Error(`${description}无法唯一识别`);
        return state.count === 1 && state.enabled && await locator.isVisible() ? locator : undefined;
    }, { step, phase: 'login' });
    const navigateLoginChoice = async (control, source, destination) => {
        await ready(control, '登录导航控件');
        for (let attempt = 1; attempt <= 3; attempt++) {
            await checkLoginChallenge(page);
            await consent();
            if (!source.test(verifyVintedPage(page.url(), options.platformUrl).pathname))
                throw new Error('登录导航控件所属页面已变化');
            if (await control.count() !== 1 || !await control.isEnabled())
                throw new Error('登录导航控件无法唯一操作');
            await clickRegistrationControl(control, { timeout: 8000, noWaitAfter: true });
            const clickedAt = Date.now();
            const reached = await waitForVintedPage(page, options.platformUrl, async () => {
                await checkLoginChallenge(page);
                const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
                if (path === destination)
                    return true;
                if (!source.test(path))
                    throw new Error(`登录导航跳转到非预期页面：${path}`);
                if (Date.now() - clickedAt >= 2500)
                    return false;
            }, { step, phase: 'login' });
            if (reached)
                return;
            await step('记录登录导航点击后页面未切换', async () => { }, {
                attempt, destination, ...await scenarioScreenshot(page, { action: 'login-navigation-no-transition', attempt }),
            });
        }
        throw new Error('登录导航点击后页面仍未切换，已停止；未提交登录或注册');
    };
    if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email') {
        await step('从官网入口切换到登录', async () => {
            await waitForVintedPage(page, options.platformUrl, async () => {
                await checkLoginChallenge(page);
                const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
                if (path !== '/' && !path.startsWith('/catalog'))
                    throw new Error('登录首页跳转到非预期页面');
                return await loginEntry(page).count() === 1 && await loginEntry(page).isVisible() ? true : undefined;
            }, { navigate: new URL('/', options.platformUrl).href, step, phase: 'login' });
            await consent();
            await loginEntry(page).click({ timeout: 8000, noWaitAfter: true });
            const switchToLogin = page.getByTestId('auth-select-type--register-switch').filter({ visible: true });
            await navigateLoginChoice(switchToLogin, /^\/member\/(?:register|signup)\/select_type\/?$/, '/member/login/select_type');
        });
        await step('选择邮箱登录', async () => {
            if (verifyVintedPage(page.url(), options.platformUrl).pathname === '/member/login/email')
                return;
            await navigateLoginChoice(emailChoice, /^\/member\/login\/select_type\/?$/, '/member/login/email');
        });
    }
    await step('填写并核对当前账号店铺凭据', async () => {
        if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email')
            throw new Error('当前页面不在邮箱登录表单');
        const login = form.locator('input[name="username"], input[name="login"], input[name="email"]').filter({ visible: true });
        const password = form.locator('input[name="password"]').filter({ visible: true });
        await ready(login, '邮箱登录输入框');
        await ready(password, '登录密码输入框');
        if (await login.count() !== 1 || await password.count() !== 1)
            throw new Error('无法唯一识别邮箱登录表单');
        await login.fill(email);
        await password.fill(passwordValue);
        const showPassword = form.getByRole('checkbox', { name: /^(Show password|Mostra password)$/i }).filter({ visible: true });
        if (await showPassword.count() === 1)
            await showPassword.check();
        const readValue = (locator) => locator.evaluateAll(elements => elements.length === 1 ? elements[0].value : undefined);
        if (await readValue(login) !== email || await readValue(password) !== passwordValue)
            throw new Error('登录凭据回读不一致');
    });
    await step('提交登录一次', async () => {
        await checkLoginChallenge(page);
        if (verifyVintedPage(page.url(), options.platformUrl).pathname !== '/member/login/email')
            throw new Error('当前页面已离开邮箱登录表单');
        if (await submit.count() !== 1)
            throw new Error('无法唯一识别登录提交按钮');
        await submit.click({ timeout: 8000, noWaitAfter: true });
    });
    return step('复核登录结果及账号归属', async () => {
        const started = Date.now();
        const standardWait = started + 15000;
        const pendingWait = started + 60000;
        while (Date.now() < pendingWait) {
            const path = verifyVintedPage(page.url(), options.platformUrl).pathname;
            if (await sessionBlocked(page))
                return sessionBlockedResult(page, step);
            await consent();
            if (await page.getByText(/^Incorrect username or password\s*[–—-]\s*please try again\.?$/i).filter({ visible: true }).count() === 1) {
                const evidence = await scenarioScreenshot(page, { action: 'login-incorrect-credentials' }, 'login-incorrect-credentials');
                await step('记录当前账号登录凭据被明确拒绝', async () => { }, evidence);
                return { ...unconfirmed('站点明确提示 Incorrect username or password；本次登录失败，不据此推断邮箱从未注册，不重试登录或注册'), loginFailure: 'incorrect-credentials' };
            }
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
