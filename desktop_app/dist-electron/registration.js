import { inspectAccountSession } from './login.js';
import { registrationFormRejection } from './registration-result.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { clickRegistrationControl, enterRegistrationText } from './human-input.js';
import { acceptVintedPrivacy, hasSecurityChallenge, isHandlingVintedPrivacy, withVintedPrivacy } from './privacy-consent.js';
import { vintedPageLoad, waitForVintedContent, waitForVintedPage } from './vinted-page-wait.js';
import { SessionBlockedError, sessionBlocked, sessionBlockedResult } from './session-blocked.js';
import { classifyRegistrationRejection } from './registration-rejection.js';
export function verifyVintedPage(value, platformUrl) {
    const url = new URL(value);
    const expected = new URL(platformUrl);
    if (url.protocol !== expected.protocol || url.port !== expected.port ||
        url.hostname.replace(/^www\./, '') !== expected.hostname.replace(/^www\./, '')) {
        throw new Error('当前窗口未停在所属国家的 Vinted 页面');
    }
    return url;
}
export async function prepareEmailRegistration(page, email, platformUrl, recordStep) {
    if (!email.trim())
        throw new Error('当前账号缺少店铺邮箱');
    const step = recordStep ?? (async (_name, operation) => operation());
    const registrationHost = () => verifyVintedPage(page.url(), platformUrl);
    let url = registrationHost();
    if (url.pathname === '/' || url.pathname.startsWith('/catalog')) {
        await step('Open the Vinted sign-up entry', async () => {
            const entry = page.getByRole('link', { name: /^Sign up \| Log in$/i });
            if (await entry.count() !== 1 || !await entry.isVisible())
                throw new Error('Vinted 注册入口不唯一或不可见');
            await clickRegistrationControl(entry);
            if (!/\/member\/(?:register|signup)\/select_type/.test(registrationHost().pathname)) {
                await waitForVintedPage(page, platformUrl, async () => /\/member\/(?:register|signup)\/select_type/.test(registrationHost().pathname) ? true : undefined, { step });
            }
        });
        url = registrationHost();
    }
    if (/\/member\/(?:register|signup)\/select_type/.test(url.pathname)) {
        await step('Choose email registration', async () => {
            const choice = page.getByTestId('auth-select-type--register-email');
            if (await choice.count() !== 1 || !await choice.isVisible())
                throw new Error('邮箱注册选项不唯一或不可见');
            await clickRegistrationControl(choice);
            if (!/\/member\/register\/email/.test(registrationHost().pathname)) {
                await waitForVintedPage(page, platformUrl, async () => /\/member\/register\/email/.test(registrationHost().pathname) ? true : undefined, { step });
            }
        });
        url = registrationHost();
    }
    if (url.pathname !== '/member/register/email')
        throw new Error(`未知 Vinted 注册页面：${url.pathname}`);
    await step('Fill and verify the first mailbox email', async () => {
        const emailInput = page.locator('input[name="email"]');
        if (await emailInput.count() !== 1 || !await emailInput.isVisible())
            throw new Error('邮箱输入框不唯一或不可见');
        await enterRegistrationText(emailInput, email.trim());
        if (await emailInput.inputValue() !== email.trim())
            throw new Error('邮箱输入回读不一致');
    });
    const required = await step('Inspect remaining required registration fields', () => page.locator('input[name="realName"],input[name="login"],input[name="password"],input[name="zipCode"]')
        .evaluateAll((items) => items.filter(item => !item.disabled && !item.value.trim()).map(item => item.name)));
    return { stage: 'waiting-user-input', emailEntered: true, missingFields: [...new Set(required)] };
}
import { randomBytes } from 'node:crypto';
import { generateRegistrationPassword } from './registration-credentials.js';
import { EmailVerificationBlockedError, emailVerificationBlockError } from './slider-challenge.js';
const commonPaths = {
    choice: /^\/member\/(?:register|signup)\/select_type\/?$/,
    form: /^\/member\/register\/email\/?$/,
    blocked: /^\/main\/banned\/?$/,
    verification: /^\/(?:member\/(?:verify|verification|confirm_email)|users\/verification)(?:\/|$)/,
};
const countryPages = { GB: commonPaths, IT: commonPaths };
const languages = {
    en: { entry: /^Sign up\s*\|\s*Log in$/i, email: /^email$/i, submit: /^Continue$/i, blocked: /^Your account is blocked$/i, verify: /^(?:Verify|Confirm) your (?:email|phone)|^Check your (?:email|inbox)/i },
    it: { entry: /^(?:Iscriviti|Registrati)\s*\|\s*Accedi$/i, email: /^e-?mail$/i, submit: /^Continua$/i, blocked: /^Il tuo account è (?:stato )?bloccato$/i, verify: /^(?:Verifica|Conferma) (?:la tua email|il tuo numero)|^Controlla la tua email/i },
};
async function uniqueVisible(locator) {
    const candidates = locator.filter({ visible: true });
    const count = await candidates.count();
    if (count > 1)
        throw new Error('注册页面匹配到多个可见控件，停止操作');
    return count === 1 ? candidates : null;
}
export function registerEmail(page, options, step, save) {
    const load = vintedPageLoad(page);
    let response;
    const observedOptions = { ...options, onSubmissionResponse: async (value) => {
            response = { status: value.status, path: new URL(value.url).pathname, at: new Date().toISOString() };
            await options.onSubmissionResponse?.(value);
        } };
    return withVintedPrivacy(page, options.platformUrl, step, 'registration', () => runRegistration(page, observedOptions, step, save, load))
        // A failed main-document request can leave Chromium on chrome-error://.
        // Keep the recorded network failure; an error document cannot establish
        // the registration-page evidence required for rejected-submit cleanup.
        .then(result => {
        const currentPath = page.url().startsWith('chrome-error:') ? '' : verifyVintedPage(page.url(), options.platformUrl).pathname;
        const classified = classifyRegistrationRejection(result, response, currentPath);
        if (classified.status === '注册失败' && classified.registrationRejected === 'form-error'
            && !classified.submitted && !classified.registrationConfirmed
            && /^\/member\/register\/email\/?$/.test(currentPath)
            && response?.path === '/web/api/auth/email-register' && [400, 422].includes(response.status)) {
            return { ...classified, registrationFailureKind: 'form-rejected' };
        }
        if (classified.status === '注册失败' && classified.attemptedUsername && !classified.registrationFailureKind) {
            return { ...classified, status: '未知',
                remark: [classified.remark, '本次提交结果未能明确确认，需人工核实'].filter(Boolean).join('；') };
        }
        return classified;
    })
        .finally(() => load.dispose());
}
async function runRegistration(page, options, step, save, load) {
    const paths = countryPages[options.country];
    const location = () => verifyVintedPage(page.url(), options.platformUrl).pathname;
    const pause = () => new Promise(resolve => setTimeout(resolve, 150));
    let attemptedUsername = options.attemptedUsername;
    let registrationPassword = options.registrationPassword;
    let verificationTried = false;
    let registrationSubmittedAt = options.registrationSubmittedAt;
    let submissionRequest;
    let responseWait;
    const accepted = (result) => result.status === 'session blocked'
        ? { ...result, attemptedUsername, registrationSubmittedAt } : ({
        ...result, submitted: true, registrationSubmittedAt,
        attemptedUsername, username: attemptedUsername,
        ...(registrationPassword ? { shopPassword: registrationPassword } : {}),
    });
    // Independent post-submit observation; never reused for page loading.
    const observationMs = 30000;
    const observedCases = new Set();
    const observeScenario = async (name, key) => {
        if (observedCases.has(key))
            return;
        observedCases.add(key);
        await step(name, async () => { }, await scenarioScreenshot(page, { email: options.email, action: name }, key));
    };
    const blockedEmailResult = async (error) => {
        const capture = await scenarioScreenshot(page, { email: options.email, action: 'email-verification-session-blocked' }, 'email-verification-session-blocked');
        await step('记录邮箱验证会话被站点阻断', async () => { }, capture);
        return accepted({ status: '验证邮箱失败',
            remark: `${error.message}${capture.screenshot ? `；现场 ${capture.screenshot}` : ''}` });
    };
    const securityChallenge = () => hasSecurityChallenge(page);
    const inspect = async () => {
        let end = Date.now() + observationMs;
        let current = '';
        let signedInSince = 0;
        let rechecked = false;
        while (Date.now() < end) {
            current = location();
            const language = await labels();
            if (paths.blocked.test(current) || await uniqueVisible(page.getByRole('heading', { name: language.blocked }))) {
                return accepted({ status: '已封禁', remark: '' });
            }
            if (current.startsWith('/users/verification/email')) {
                const blocked = await emailVerificationBlockError(page);
                if (blocked)
                    return blockedEmailResult(blocked);
            }
            if (await sessionBlocked(page))
                return { ...await sessionBlockedResult(page, step), attemptedUsername, registrationSubmittedAt };
            // A service challenge can cover a late consent popup after submission.
            // Wait passively within the existing observation window; never click
            // through it or retry the registration submission.
            if (await securityChallenge()) {
                await observeScenario('记录安全验证层，等待其自行结束', 'security-overlay');
                await pause();
                continue;
            }
            await consent();
            if (/^\/users\/verification\/(?:identity|id|kyc)(?:\/|$)/.test(current))
                return accepted({ status: '待验证身份ID', remark: '账号要求身份ID验证' });
            if (paths.verification.test(current) || await uniqueVisible(page.getByRole('heading', { name: language.verify }))) {
                if (current.startsWith('/users/verification/phone')) {
                    await save(accepted({ status: '未知', remark: '注册提交已接受，手机验证页出现；正在核实绑定邮箱' }));
                    try {
                        const verified = await inspectAccountSession(page, options.platformUrl, options.email, step);
                        if (verified?.status === '待验证邮箱' && options.verifyEmail && !verificationTried) {
                            verificationTried = true;
                            await step('验证已核实账号的待验证邮箱', () => options.verifyEmail(true));
                            const afterVerification = await inspectAccountSession(page, options.platformUrl, options.email, step);
                            return afterVerification ? accepted(afterVerification) : accepted({ status: '未知', remark: '邮箱验证后未能核实账号设置' });
                        }
                        return verified ? accepted(verified) : accepted({ status: '未知', remark: '手机验证页出现，但未能核实绑定邮箱已验证' });
                    }
                    catch (error) {
                        if (error instanceof EmailVerificationBlockedError)
                            return blockedEmailResult(error);
                        return accepted({ status: '未知', remark: `手机验证页出现，绑定邮箱验证结果未核实：${error instanceof Error ? error.message : String(error)}` });
                    }
                }
                if (current.startsWith('/users/verification/email') && options.verifyEmail && !verificationTried) {
                    verificationTried = true;
                    // Persist the accepted registration password before mailbox retrieval can
                    // block or fail. The form submission itself must never be repeated.
                    await save(accepted({ status: '未知', remark: '注册提交已接受，正在通过心蓝验证邮箱' }));
                    try {
                        await step('执行当前账号邮箱验证', () => options.verifyEmail());
                    }
                    catch (error) {
                        if (error instanceof EmailVerificationBlockedError)
                            return blockedEmailResult(error);
                        // The service can ban or finish verification between detection and
                        // mailbox setup. Reclassify the live page before declaring failure.
                        if (!location().startsWith('/users/verification/email')) {
                            end = Date.now() + observationMs;
                            continue;
                        }
                        return accepted({ status: '待验证邮箱', remark: '注册提交已接受，邮箱验证尚未完成，详情见执行记录' });
                    }
                    end = Date.now() + observationMs;
                    continue;
                }
                const remark = current.startsWith('/users/verification/email') ? '提交后进入邮箱验证页面' : '提交后进入邮箱或手机验证页面';
                return accepted({ status: current.startsWith('/users/verification/email') ? '待验证邮箱' : '未知', remark });
            }
            if (await uniqueVisible(page.locator('[data-testid="captcha"], iframe[title*="captcha" i]'))) {
                return { status: '注册失败', remark: '提交后需要完成安全验证', attemptedUsername };
            }
            if (paths.form.test(current) && await page.locator('form [aria-invalid="true"]:visible, form [role="alert"]:visible').count()) {
                const alerts = await page.locator('form [role="alert"]:visible').allTextContents();
                let detail = alerts.length === 1 ? alerts[0].replace(/\s+/g, ' ').trim().slice(0, 180) : '';
                for (const secret of [options.email, registrationPassword])
                    if (secret)
                        detail = detail.split(secret).join('[已隐藏]');
                detail = detail.replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[邮箱]');
                return { ...registrationFormRejection(await page.locator('body').innerText(), detail), attemptedUsername };
            }
            const profile = await uniqueVisible(page.locator('header [data-testid="user-menu-button"]'));
            // The public homepage can keep its skeleton while the account is already
            // authenticated. Use the same timed recheck, then protected settings;
            // never infer registration or email completion from the homepage alone.
            const submittedHome = !!attemptedUsername && /^\/(?:catalog(?:\/.*)?)?$/.test(current);
            if (submittedHome && !profile)
                await observeScenario('记录注册后首页仍在加载', 'homepage-loading');
            if (!paths.form.test(current) && (profile || submittedHome)) {
                signedInSince ||= Date.now();
                const elapsed = Date.now() - signedInSince;
                if (!rechecked && elapsed >= 8000) {
                    // Request the public home page with GET to recheck the session after registration.
                    // This is a post-submit observation, not a new public-startup gate.
                    // A skeleton must still reach the protected-settings ownership check.
                    await waitForVintedPage(page, options.platformUrl, async () => true, { navigate: options.platformUrl, step });
                    end = Math.max(end, Date.now() + 15000);
                    rechecked = true;
                    signedInSince = 0;
                    continue;
                }
                if (rechecked && elapsed >= 3000) {
                    const verified = await inspectAccountSession(page, options.platformUrl, options.email, step);
                    if (verified?.status === '待验证邮箱' && options.verifyEmail && !verificationTried) {
                        verificationTried = true;
                        await save(accepted(verified));
                        try {
                            await step('验证已核实账号的待验证邮箱', () => options.verifyEmail(true));
                        }
                        catch (error) {
                            if (error instanceof EmailVerificationBlockedError)
                                return blockedEmailResult(error);
                            if (paths.blocked.test(location()) || await uniqueVisible(page.getByRole('heading', { name: (await labels()).blocked }))) {
                                return accepted({ status: '已封禁', remark: '邮箱确认期间检测到封禁' });
                            }
                            return accepted({ status: '待验证邮箱', remark: '注册已确认，邮箱验证尚未完成，详情见执行记录' });
                        }
                        const afterVerification = await inspectAccountSession(page, options.platformUrl, options.email, step);
                        return afterVerification ? accepted(afterVerification) : accepted(verified);
                    }
                    return verified ? accepted(verified) : { status: '未知', remark: '首页出现头像，但未核实登录账号', attemptedUsername };
                }
            }
            else {
                signedInSince = 0;
            }
            await pause();
        }
        const finalPath = location();
        if (await sessionBlocked(page))
            return { ...await sessionBlockedResult(page, step), attemptedUsername, registrationSubmittedAt };
        if (paths.blocked.test(finalPath) || await uniqueVisible(page.getByRole('heading', { name: (await labels()).blocked }))) {
            return accepted({ status: '已封禁', remark: '观察期结束时确认封禁' });
        }
        await observeScenario('记录未识别的注册提交后页面', 'post-submit-unknown');
        let verificationError = '';
        try {
            // An unfamiliar route can still belong to the accepted account. Verify
            // ownership through protected settings instead of treating route names
            // as an exhaustive list of successful outcomes.
            const verified = await inspectAccountSession(page, options.platformUrl, options.email, step);
            if (verified)
                return accepted(verified);
        }
        catch (error) {
            verificationError = error instanceof Error ? error.message : String(error);
        }
        const reason = await securityChallenge() ? '提交后仍显示安全验证，结果待复核；不重复提交注册' : `提交后未识别注册结果，页面路径：${finalPath}`;
        return { status: '未知', remark: [reason, verificationError].filter(Boolean).join('；'), attemptedUsername };
    };
    async function labels() {
        const lang = await page.evaluate(() => document.documentElement?.lang);
        return lang?.toLowerCase().startsWith('it') || (!lang && options.country === 'IT') ? languages.it : languages.en;
    }
    async function consent() {
        location();
        return acceptVintedPrivacy(page, step, 'registration');
    }
    async function locate(action, pointerAction = true) {
        return waitForVintedContent(load, async () => {
            const path = location();
            if (!/^\/(?:catalog(?:\/.*)?)?$/.test(path) && !paths.choice.test(path) && !paths.form.test(path)) {
                throw new Error(`注册控件等待期间跳转到非预期路径：${path}`);
            }
            if (await page.getByRole('heading', { name: (await labels()).blocked }).filter({ visible: true }).count()) {
                throw new Error('注册前页面显示账号封禁，停止操作');
            }
            await consent();
            if (await securityChallenge())
                throw new Error('注册前页面要求安全验证，停止操作');
            const target = await action();
            if (target && await target.evaluateAll(elements => elements.length === 1 && !elements[0].matches(':disabled'))
                && (!pointerAction || await target.click({ trial: true, timeout: 450 }).then(() => true, () => false)))
                return target;
        });
    }
    async function navigate(target, reached) {
        // Only entry/email-choice navigation belongs in this retry loop. A page
        // replacement can invalidate any pre-click observation, not just the
        // click itself. Recheck the destination before every navigation attempt;
        // never replay the form-fill or single-submit stages here.
        return waitForVintedContent(load, async () => {
            const path = location();
            if (reached())
                return true;
            if (!/^\/(?:catalog(?:\/.*)?)?$/.test(path) && !paths.choice.test(path) && !paths.form.test(path)) {
                throw new Error(`注册页面跳转到非预期路径：${path}`);
            }
            await consent();
            if (await securityChallenge())
                throw new Error('注册前页面要求安全验证，停止导航');
            if (reached())
                return true;
            try {
                await clickRegistrationControl(target, { timeout: 2000 });
                return true;
            }
            catch (error) {
                if (!(error instanceof Error) || error.name !== 'TimeoutError')
                    throw error;
                // Consent can appear between the actionability trial and real click.
                // Retry navigation only; registration submission is never repeated here.
                if (reached())
                    return true;
            }
        });
    }
    const waitForRoute = (reached) => waitForVintedContent(load, async () => {
        const path = location();
        await consent();
        if (await securityChallenge())
            throw new Error('注册前页面要求安全验证，停止等待');
        if (reached())
            return true;
        if (!/^\/(?:catalog(?:\/.*)?)?$/.test(path) && !paths.choice.test(path) && !paths.form.test(path)) {
            throw new Error(`注册页面跳转到非预期路径：${path}`);
        }
    });
    if (attemptedUsername)
        return step('核查上一次提交结果', inspect);
    if (!options.email.trim())
        return { status: '注册失败', remark: '缺少店铺邮箱', registrationFailureKind: 'pre-submission' };
    let stage = '识别注册页面';
    try {
        if (await sessionBlocked(page))
            return sessionBlockedResult(page, step);
        if (await uniqueVisible(page.getByTestId('user-menu-button')))
            return { status: '未知', remark: '窗口已有登录会话，需核对账号归属' };
        if (/^\/(?:catalog(?:\/.*)?)?$/.test(location())) {
            stage = '打开注册入口';
            await step(stage, async () => {
                // "Sell now" also links to select_type on the real homepage.
                // Prefer the identified login control; never combine all route links.
                const entry = await locate(async () => await uniqueVisible(page.locator('header [data-testid="header--login-button"], header [data-testid="header--login-button-fallback"]'))
                    ?? await uniqueVisible(page.getByRole('link', { name: (await labels()).entry })));
                await navigate(entry, () => paths.choice.test(location()) || paths.form.test(location()));
                await waitForRoute(() => paths.choice.test(location()) || paths.form.test(location()));
            });
        }
        if (paths.choice.test(location())) {
            stage = '选择邮箱注册';
            await step(stage, async () => {
                const choice = await locate(async () => await uniqueVisible(page.getByTestId('auth-select-type--register-email'))
                    ?? await uniqueVisible(page.locator('main a[href*="/register/email"]'))
                    ?? await uniqueVisible(page.getByRole('link', { name: (await labels()).email })));
                await navigate(choice, () => paths.form.test(location()));
                await waitForRoute(() => paths.form.test(location()));
            });
        }
        if (!paths.form.test(location()))
            return { status: '未知', remark: `无法识别当前注册页面：${location()}` };
        const form = page.locator('form').filter({ has: page.locator('input[type="email"], input[name="email"]') });
        const username = `vt${randomBytes(5).toString('hex')}`;
        const fields = () => [
            ['input[name="login"], input[name="username"], input[autocomplete="username"]', username],
            ['input[type="email"], input[name="email"]', options.email.trim()],
            ['input[type="password"]', registrationPassword],
        ];
        stage = '填写邮箱注册表单';
        await step(stage, async () => {
            const passwordInput = await locate(() => uniqueVisible(form.locator('input[type="password"]')), false);
            const rules = await passwordInput.evaluate((input) => ({ minLength: input.minLength, maxLength: input.maxLength, pattern: input.getAttribute('pattern') }));
            registrationPassword ??= generateRegistrationPassword(rules);
            for (const [selector, value] of fields()) {
                const input = await locate(() => uniqueVisible(form.locator(selector)), false);
                await enterRegistrationText(input, value, consent);
                await consent();
                if (await input.inputValue() !== value)
                    throw new Error('注册输入回读不一致');
                if (!await input.evaluate((element) => element.validity.valid))
                    throw new Error('注册输入未通过页面规则');
            }
            // A late popup can interrupt a previous field or reset part of the form.
            for (const [selector, value] of fields()) {
                await consent();
                const input = await locate(() => uniqueVisible(form.locator(selector)), false);
                if (await input.inputValue() !== value) {
                    await enterRegistrationText(input, value, consent);
                    await consent();
                    if (await input.inputValue() !== value)
                        throw new Error('注册输入回读不一致');
                }
            }
            const checkboxes = form.getByRole('checkbox').filter({ visible: true });
            const count = await checkboxes.count();
            if (!count)
                throw new Error('未识别注册表单复选框');
            for (let index = 0; index < count; index++) {
                const checkbox = checkboxes.nth(index);
                await consent();
                if (await checkbox.isChecked())
                    continue;
                if (!await checkbox.isEnabled())
                    throw new Error('注册复选框不可用');
                // Vinted paints the checkbox square in a span inside its label. The
                // input remains visible in the accessibility tree, but the span takes
                // pointer events at the input's coordinates. Click the associated
                // label's square instead of the covered input.
                const checkboxId = await checkbox.getAttribute('id');
                if (!checkboxId)
                    throw new Error('注册复选框缺少标签关联');
                const wrapped = checkbox.locator('xpath=ancestor::label[1]');
                const label = await wrapped.count() === 1 ? wrapped : checkbox.locator('xpath=following::label[1]');
                if (await label.count() !== 1 || !await label.evaluate((element, id) => element.control?.id === id, checkboxId)) {
                    throw new Error('注册复选框标签关联不一致');
                }
                await clickRegistrationControl(label, { position: { x: 12, y: 12 }, timeout: 8000 });
                if (!await checkbox.isChecked())
                    throw new Error('注册复选框未选中');
            }
        });
        stage = '提交注册表单';
        await step(stage, async () => {
            const submit = await locate(async () => await uniqueVisible(form.locator('button[type="submit"], input[type="submit"]'))
                ?? await uniqueVisible(form.getByRole('button', { name: (await labels()).submit })));
            await consent();
            for (const [selector, value] of fields()) {
                const input = await locate(() => uniqueVisible(form.locator(selector)), false);
                if (await input.inputValue() !== value || !await input.evaluate((element) => element.validity.valid)) {
                    throw new Error('提交前注册输入回读或页面规则不一致');
                }
            }
            for (const checkbox of await form.getByRole('checkbox').filter({ visible: true }).all()) {
                if (!await checkbox.isChecked())
                    throw new Error('提交前注册复选框未选中');
            }
            registrationSubmittedAt = new Date().toISOString();
            await save({ status: '未知', remark: '提交前已保存核查记录，等待确认结果', attemptedUsername: username, passwordCandidate: registrationPassword, registrationSubmittedAt }, true);
            attemptedUsername = username;
            // Late consent may appear after the preflight and persistence round trip.
            // Retry only when the same button proves zero pointer/click dispatch and
            // no same-site POST was observed. Any uncertain dispatch stops retries.
            const button = await submit.elementHandle();
            if (!button)
                throw new Error('提交按钮已变化，停止提交');
            await button.evaluate(element => {
                const state = { pointer: 0, click: 0 };
                element.__autoVintedSubmit = state;
                element.addEventListener('pointerdown', () => state.pointer++, { capture: true });
                element.addEventListener('click', () => state.click++, { capture: true });
            });
            let posts = 0;
            let clickingSubmit = false;
            const onRequest = (request) => {
                if (clickingSubmit && !isHandlingVintedPrivacy(page) && request.method() === 'POST' && new URL(request.url()).origin === new URL(options.platformUrl).origin) {
                    posts++;
                    if (!submissionRequest || new URL(request.url()).pathname === '/web/api/auth/email-register')
                        submissionRequest = request;
                }
            };
            page.on('request', onRequest);
            try {
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        await consent();
                        if (await securityChallenge())
                            throw new Error('提交前显示安全验证，停止提交');
                        clickingSubmit = true;
                        await clickRegistrationControl(submit, { timeout: 8000, noWaitAfter: true });
                        const untouched = await button.evaluate(element => {
                            const state = element.__autoVintedSubmit;
                            return element.isConnected && !!state && state.pointer === 0 && state.click === 0;
                        }).catch(() => false);
                        if (untouched && !posts)
                            throw new Error('提交点击未派发，重新核对迟到弹窗');
                        break;
                    }
                    catch (error) {
                        clickingSubmit = false;
                        const untouched = await button.evaluate(element => {
                            const state = element.__autoVintedSubmit;
                            return element.isConnected && !!state && state.pointer === 0 && state.click === 0;
                        }).catch(() => false);
                        if (attempt === 2 || !untouched || posts || !paths.form.test(location()) || await securityChallenge())
                            throw error;
                        await step('提交点击未发出，处理迟到弹窗后重试等待', async () => { }, { attempt: attempt + 1, pointerDispatches: 0, clickDispatches: 0, postRequests: 0, ...await scenarioScreenshot(page, { email: options.email, action: 'submit-obstructed-before-dispatch' }) });
                    }
                }
                const requestDeadline = Date.now() + 5000;
                while (!submissionRequest && Date.now() < requestDeadline)
                    await pause();
            }
            finally {
                page.off('request', onRequest);
                await button.dispose();
            }
        });
        // The submitted request, rather than a fixed set of resulting page routes,
        // determines when the first wallet visit may begin. A response is not by
        // itself proof that registration was accepted.
        if (submissionRequest && options.onSubmissionResponse) {
            responseWait = (async () => {
                let timer;
                try {
                    const response = await Promise.race([
                        (async () => {
                            const response = await submissionRequest.response();
                            if (response)
                                await response.finished().catch(() => null);
                            return response;
                        })(),
                        new Promise(resolve => { timer = setTimeout(() => resolve(null), 20000); }),
                    ]);
                    if (!response)
                        return;
                    await options.onSubmissionResponse?.({ status: response.status(), url: response.url() });
                }
                finally {
                    if (timer)
                        clearTimeout(timer);
                }
            })().catch(() => { });
        }
        const result = await step('识别提交后的页面状态', inspect);
        if (responseWait)
            await responseWait;
        return result;
    }
    catch (error) {
        if (responseWait)
            await responseWait;
        if (error instanceof SessionBlockedError || await sessionBlocked(page)) {
            return { ...await sessionBlockedResult(page, step), attemptedUsername, registrationSubmittedAt };
        }
        if (attemptedUsername)
            return step('核查提交结果', inspect).catch(() => ({
                status: '未知', remark: `${stage}后无法核查结果`, attemptedUsername,
            }));
        return { status: '注册失败', remark: `${stage}失败：${error instanceof Error ? error.message : String(error)}`,
            registrationFailureKind: 'pre-submission' };
    }
}
