import { createHmac } from 'node:crypto';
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
export async function verifyRegistrationEmail(page, options, step) {
    const record = step;
    step = (name, operation) => record(name, async () => {
        try {
            return await operation();
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(detail.replace(/(https?:\/\/[^\s?"'<>]+)\?[^\s"'<>]*/gi, '$1?[query redacted]'));
        }
    });
    const origin = new URL(options.platformUrl).origin;
    if (new URL(page.url()).origin !== origin || !new URL(page.url()).pathname.startsWith('/users/verification/email'))
        throw new Error('当前不是账号所属站点的邮箱验证页');
    if (!(await page.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase()))
        throw new Error('邮箱验证页面账号不匹配');
    const started = Date.now(), deadline = started + (options.timeoutMs ?? 180000);
    const context = page.context();
    let selected;
    for (const tab of context.pages())
        if (tab.url().startsWith('https://outlook.live.com/mail/') && (await tab.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase())) {
            selected = tab;
            break;
        }
    const reused = !!selected;
    const mail = selected ?? await context.newPage();
    const next = () => mail.locator('input[type="submit"]:visible').or(mail.getByRole('button', { name: /^(Next|Sign in)$/i }).filter({ visible: true }));
    const clickNext = async () => { const button = next(); if (await button.count() !== 1)
        throw new Error('邮箱登录提交控件不唯一'); await button.click({ timeout: 5000, noWaitAfter: true }).catch(error => { if (error.name !== 'TimeoutError')
        throw error; }); };
    let passwordSent = false, emailSent = false, totpSent = false, navigationRetries = 0;
    try {
        await step('登录当前账号 Outlook 邮箱', async () => {
            if (!reused)
                await mail.goto('https://outlook.live.com/mail/0/', { waitUntil: 'domcontentloaded', timeout: 45000 });
            while (Date.now() < deadline) {
                const url = new URL(mail.url());
                const text = await mail.locator('body').innerText().catch(() => '');
                if (url.hostname === 'outlook.live.com' && text.toLowerCase().includes(options.email.toLowerCase()))
                    return;
                if (mail.url().startsWith('chrome-error:') && navigationRetries++ < 2) {
                    await mail.goto('https://outlook.live.com/mail/0/', { waitUntil: 'domcontentloaded', timeout: 30000 });
                    continue;
                }
                if (!['outlook.live.com', 'www.microsoft.com', 'login.live.com', 'login.microsoftonline.com'].includes(url.hostname))
                    throw new Error('邮箱登录跳转到未授权站点');
                if (/incorrect password|password is incorrect|密码不正确|wrong code|incorrect code/i.test(text))
                    throw new Error('邮箱凭据或验证器验证码被拒绝');
                if (url.hostname === 'www.microsoft.com') {
                    const entry = mail.getByRole('link', { name: /^Sign in$/i }).first();
                    if (await entry.count()) {
                        const href = await entry.getAttribute('href');
                        const target = new URL(href ?? '', mail.url());
                        if (!['outlook.live.com', 'login.live.com', 'login.microsoftonline.com'].includes(target.hostname))
                            throw new Error('邮箱登录链接不是官方登录域名');
                        await mail.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
                    }
                }
                const email = mail.locator('input[name="loginfmt"]:visible');
                if (!emailSent && await email.count() === 1) {
                    await email.fill(options.email);
                    emailSent = true;
                    await clickNext();
                }
                const password = mail.locator('input[type="password"]:visible');
                if (!passwordSent && await password.count() === 1) {
                    await password.fill(options.mailPassword);
                    if (await password.inputValue() !== options.mailPassword)
                        throw new Error('邮箱密码回读不一致');
                    passwordSent = true;
                    await clickNext();
                }
                if (!totpSent && /Enter the code generated by your authenticator app/i.test(text)) {
                    if (!options.twoFactorAuth)
                        throw new Error('邮箱要求验证器验证码，但账号未配置 2FA');
                    if (Date.now() % 30000 > 25000)
                        await mail.waitForTimeout(30000 - Date.now() % 30000 + 500);
                    const input = mail.getByRole('textbox', { name: /^Code$/i });
                    if (await input.count() !== 1)
                        throw new Error('邮箱验证器输入框不唯一');
                    await input.fill(authenticatorCode(options.twoFactorAuth));
                    totpSent = true;
                    await clickNext();
                }
                if (/Stay signed in\?|保持登录/i.test(text)) {
                    const no = mail.getByRole('button', { name: /^(No|否)$/i });
                    if (await no.count() === 1)
                        await no.click();
                }
                await mail.waitForTimeout(500);
            }
            throw new Error('Outlook 登录超时或需要账号持有人完成验证');
        });
        const code = await step('读取当前邮箱最新 Vinted 验证邮件', async () => {
            while (Date.now() < deadline) {
                const subjects = mail.getByText('Verify your email', { exact: true }).filter({ visible: true });
                if (await subjects.count() >= 1) {
                    // Outlook lists newest first. Only inspect the selected message body.
                    await subjects.first().click();
                    const body = mail.locator('[role="document"]:visible, .allowTextSelection:visible');
                    await body.first().waitFor({ state: 'visible', timeout: 2000 }).catch(() => { });
                    for (const candidate of await body.all()) {
                        const text = await candidate.innerText();
                        const matches = [...text.matchAll(/Use this code to verify your email address on Vinted:\s*(\d{6})\b/g)];
                        if (matches.length !== 1)
                            continue;
                        let scope = candidate;
                        for (let depth = 0; depth < 4; depth++) {
                            if ((await scope.innerText()).includes('no-reply@'))
                                break;
                            const parent = scope.locator('..');
                            if (await parent.evaluate(el => ['BODY', 'HTML'].includes(el.tagName)))
                                break;
                            scope = parent;
                        }
                        const full = await scope.innerText();
                        if (!full.toLowerCase().includes(`no-reply@${new URL(options.platformUrl).hostname.replace(/^www\./, '')}`))
                            throw new Error('验证邮件发件人不匹配');
                        const timeNodes = scope.locator('time[datetime]');
                        const dates = await timeNodes.evaluateAll(nodes => nodes.map(node => node.getAttribute('datetime')));
                        const fresh = dates.some(value => { const date = Date.parse(value ?? ''); return date <= Date.now() + 60000 && date >= started - 30 * 60000; });
                        // Outlook renders localized date in the selected message header when no <time> exists.
                        const localized = [...full.matchAll(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/g)].some(m => { const date = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime(); return date <= Date.now() + 60000 && date >= started - 30 * 60000; });
                        if (!fresh && !localized)
                            throw new Error('无法确认当前验证邮件的时间，拒绝使用可能过期的验证码');
                        return matches[0][1];
                    }
                }
                await mail.waitForTimeout(750);
            }
            throw new Error('未收到当前邮箱可唯一核验的有效验证码');
        });
        await step('填写并提交当前账号邮箱验证码', async () => {
            if (new URL(page.url()).origin !== origin || !(await page.locator('body').innerText()).toLowerCase().includes(options.email.toLowerCase()))
                throw new Error('提交前邮箱账号或站点发生变化');
            const input = page.locator('input:visible');
            if (await input.count() !== 1)
                throw new Error('邮箱验证码输入框不唯一');
            await input.fill(code);
            if (await input.inputValue() !== code)
                throw new Error('邮箱验证码回读不一致');
            await page.getByRole('button', { name: /^Verify$/i }).click({ timeout: 5000 });
            await page.waitForURL(url => url.origin === origin && !url.pathname.startsWith('/users/verification/email'), { timeout: 25000, waitUntil: 'domcontentloaded' });
        });
    }
    finally {
        if (!reused)
            await mail.close().catch(() => { });
        if (!page.isClosed())
            await page.bringToFront();
    }
}
