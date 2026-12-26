import { verifyVintedPage } from './registration.js';
import { banInterval, collectBanTiming } from './ban-timing.js';
import { pendingVerificationFromSettings } from './verification-status.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { acceptVintedPrivacy } from './privacy-consent.js';
// GET-only inspection in a temporary tab. It classifies protected pending states
// and confirmed bans; it never submits login, verification, registration, wallet,
// or appeal actions.
export async function reviewBanPage(page, platformUrl, fields, step, saveBan) {
    const probe = await page.context().newPage();
    try {
        const outcome = await step('读取账号收件箱及受保护待验证状态', async () => {
            // The bound tab can reach the ban page after registration's short
            // observation window. Its route or visible heading is direct evidence;
            // check it before navigating the separate inbox probe.
            const boundUrl = new URL(page.url());
            const boundOnSite = boundUrl.origin === new URL(platformUrl).origin;
            if (boundOnSite && (/^\/main\/banned\/?$/.test(verifyVintedPage(page.url(), platformUrl).pathname) || await page.getByRole('heading', {
                name: /^(Your account is blocked|Il tuo account è (?:stato )?bloccato)$/i,
            }).filter({ visible: true }).count())) {
                await step('记录绑定窗口延迟出现的封禁页', async () => { }, await scenarioScreenshot(page, { action: 'late-bound-window-ban' }, 'banned'));
                return { banned: true };
            }
            await probe.goto(new URL('/inbox', platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 20000 });
            const deadline = Date.now() + 12000;
            while (Date.now() < deadline) {
                const current = verifyVintedPage(probe.url(), platformUrl).pathname;
                if (/^\/main\/banned\/?$/.test(current))
                    return { banned: true };
                if (/^\/member\/(login|register|signup)/.test(current))
                    throw new Error('定时复查会话已退出，保留原状态并重试');
                const heading = probe.getByRole('heading', { name: /^(Your account is blocked|Il tuo account è (stato )?bloccato)$/i }).filter({ visible: true });
                if (await heading.count())
                    return { banned: true };
                const notices = probe.getByTestId('inbox-list-item-description');
                const notice = notices.filter({ hasText: /^(Account banned|Account blocked|Account bloccato)$/i });
                if (!fields.ban_detected_at && !['已封禁', '已申诉'].includes(fields.shop_status ?? '') && await notice.count()) {
                    await acceptVintedPrivacy(probe, step, 'ban-review');
                    try {
                        await notice.first().click({ timeout: 3000 });
                    }
                    catch (error) {
                        if (!(error instanceof Error) || error.name !== 'TimeoutError'
                            || !await acceptVintedPrivacy(probe, step, 'ban-review'))
                            throw error;
                        await notice.first().click({ timeout: 3000 });
                    }
                    const content = probe.getByTestId('conversation-content');
                    await content.waitFor({ timeout: 12000 });
                    await content.getByText(/permanently ban|account.*bloccato/i).first().waitFor({ timeout: 8000 });
                    const text = await content.innerText();
                    const username = fields.shop_name ?? fields.registration_attempt;
                    if (username && !text.toLowerCase().includes(username.toLowerCase()))
                        throw new Error('封禁通知与绑定用户名不一致');
                    return { banned: true };
                }
                if (/^\/users\/verification\//.test(current)) {
                    const result = { status: '待验证邮箱', remark: '定时只读复查发现邮箱验证页；未提交验证码' };
                    return { banned: false, result, evidence: { url: probe.url(), ...(await scenarioScreenshot(probe, { action: 'scheduled-review-email-pending' }, 'scheduled-email-pending')) } };
                }
                if (current.startsWith('/inbox') && (await notices.count() || /No messages yet|Nessun messaggio/i.test(await probe.locator('body').innerText()))) {
                    await probe.goto(new URL('/settings/account', platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 20000 });
                    const email = fields.shop_email;
                    if (!email || !(await probe.locator('body').innerText()).toLowerCase().includes(email.toLowerCase()))
                        throw new Error('受保护设置无法核实绑定邮箱归属，保留原状态并重试');
                    const text = await probe.locator('body').innerText();
                    const pending = pendingVerificationFromSettings(text);
                    const result = pending
                        ? { status: pending.status, remark: `定时只读复查：${pending.remark}` }
                        : { status: fields.verification_email_completed === 'true'
                                ? (fields.verification_phone_completed === 'true'
                                    ? (fields.verification_identity_completed === 'true' ? '正常' : '待验证身份ID')
                                    : '待验证手机号')
                                : '待验证邮箱', remark: '受保护设置未显示待验证提示；仅依据已持久化的邮箱、手机号和身份验证完成事实选择状态' };
                    return { banned: false, result, evidence: { email, settingsText: text, url: probe.url(), ...(await scenarioScreenshot(probe, { action: 'scheduled-review-account-status' }, pending ? 'scheduled-pending-status' : 'scheduled-account-status')) } };
                }
                await new Promise(resolve => setTimeout(resolve, 200));
            }
            throw new Error('未能确认收件箱已加载，保留原状态并重试');
        });
        if (!outcome.banned) {
            if (outcome.result)
                await step('保存已核实待验证或正常状态', () => saveBan(outcome.result));
            return;
        }
        const detectedAt = fields.ban_detected_at ?? new Date().toISOString();
        const confirmed = {
            status: '已封禁', remark: '只读复查确认封禁；再次申诉须核实官方资格',
            registrationSubmittedAt: fields.registration_submitted_at ?? undefined,
            banDetectedAt: detectedAt, bannedAt: fields.banned_at ?? detectedAt,
            banTimeSource: fields.ban_time_source ?? 'first-detected',
            banInterval: banInterval(fields.registration_submitted_at, fields.banned_at ?? detectedAt, fields.ban_time_source !== 'official-message'),
        };
        await step('先保存封禁状态与首次检测间隔', () => saveBan(confirmed));
        const timed = await step('读取原始通知绝对时间并更新封禁间隔', () => collectBanTiming(probe, platformUrl, fields, confirmed, false, step));
        await step('保存原始通知时间和封禁间隔', () => saveBan(timed));
        return timed;
    }
    finally {
        await probe.close().catch(() => { });
    }
}
