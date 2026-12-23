import { verifyVintedPage } from './registration.js';
import { banInterval, collectBanTiming } from './ban-timing.js';
// GET-only inspection in a temporary tab. No login, verification, registration,
// wallet activation, or appeal is submitted by the scheduled reviewer.
export async function reviewBanPage(page, platformUrl, fields, step, saveBan) {
    const probe = await page.context().newPage();
    try {
        const banned = await step('读取账号收件箱与原始封禁证据', async () => {
            await probe.goto(new URL('/inbox', platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 20000 });
            const deadline = Date.now() + 12000;
            while (Date.now() < deadline) {
                const current = verifyVintedPage(probe.url(), platformUrl).pathname;
                if (/^\/main\/banned\/?$/.test(current))
                    return true;
                if (/^\/member\/(login|register|signup)/.test(current))
                    throw new Error('定时复查会话已退出，保留原状态并重试');
                const heading = probe.getByRole('heading', { name: /^(Your account is blocked|Il tuo account è (stato )?bloccato)$/i }).filter({ visible: true });
                if (await heading.count())
                    return true;
                const notices = probe.getByTestId('inbox-list-item-description');
                const notice = notices.filter({ hasText: /^(Account banned|Account blocked|Account bloccato)$/i });
                if (await notice.count()) {
                    await notice.first().click({ timeout: 3000 });
                    const content = probe.getByTestId('conversation-content');
                    await content.waitFor({ timeout: 12000 });
                    await content.getByText(/permanently ban|account.*bloccato/i).first().waitFor({ timeout: 8000 });
                    const text = await content.innerText();
                    const username = fields.shop_name ?? fields.registration_attempt;
                    if (username && !text.toLowerCase().includes(username.toLowerCase()))
                        throw new Error('封禁通知与绑定用户名不一致');
                    return true;
                }
                if (/^\/users\/verification\//.test(current))
                    return false;
                if (current.startsWith('/inbox') && (await notices.count() || /No messages yet|Nessun messaggio/i.test(await probe.locator('body').innerText())))
                    return false;
                await new Promise(resolve => setTimeout(resolve, 200));
            }
            throw new Error('未能确认收件箱已加载，保留原状态并重试');
        });
        if (!banned)
            return;
        const detectedAt = fields.ban_detected_at ?? new Date().toISOString();
        const confirmed = {
            status: '已封禁', remark: '注册后定时复查确认封禁；未自动申诉',
            registrationSubmittedAt: fields.registration_submitted_at ?? undefined,
            banDetectedAt: detectedAt, bannedAt: fields.banned_at ?? detectedAt,
            banTimeSource: fields.ban_time_source ?? 'first-detected',
            banInterval: banInterval(fields.registration_submitted_at, fields.banned_at ?? detectedAt, fields.ban_time_source !== 'official-message'),
        };
        await step('先保存封禁状态与首次检测间隔', () => saveBan(confirmed));
        const timed = await step('读取原始通知绝对时间并更新封禁间隔', () => collectBanTiming(probe, platformUrl, fields, confirmed, false));
        await step('保存原始通知时间和封禁间隔', () => saveBan(timed));
        return timed;
    }
    finally {
        await probe.close().catch(() => { });
    }
}
