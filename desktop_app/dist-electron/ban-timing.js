import { verifyVintedPage } from './registration.js';
import { withVintedPrivacy } from './privacy-consent.js';
import { waitForVintedPage } from './vinted-page-wait.js';
import { scenarioScreenshot } from './registration-evidence.js';
export function banInterval(submittedAt, bannedAt, estimated = false) {
    const start = Date.parse(submittedAt ?? ''), end = Date.parse(bannedAt ?? '');
    if (!Number.isFinite(start))
        return '未知（缺少注册时间）';
    if (!Number.isFinite(end) || end < start)
        return '未知（封禁时间无效）';
    const seconds = Math.round((end - start) / 1000);
    const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    const value = [days && `${days}天`, hours && `${hours}小时`, minutes && `${minutes}分`, `${seconds % 60}秒`].filter(Boolean).join('');
    return `${estimated ? '约' : ''}${value}${estimated ? '（首次检测）' : ''}`;
}
// Parse the original message's absolute title in the browser's timezone,
// never a relative label or the conversation list's latest-message timestamp.
export function messageTimestamp(title, timeZone) {
    const match = /^(\d{2})\/(\d{2})\/(\d{4}),?\s+(\d{2}):(\d{2}):(\d{2})$/.exec(title.trim());
    if (!match)
        return undefined;
    const [, d, m, y, h, min, s] = match;
    const wall = Date.UTC(+y, +m - 1, +d, +h, +min, +s);
    let utc = wall;
    const formatter = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    for (let i = 0; i < 3; i++) {
        const parts = Object.fromEntries(formatter.formatToParts(new Date(utc)).map(p => [p.type, p.value]));
        const actual = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
        utc += wall - actual;
    }
    return new Date(utc).toISOString();
}
export async function collectBanTiming(page, platformUrl, fields, result, restoreFocus = true, step, openedNotice) {
    if (result.status !== '已封禁')
        return result;
    const submittedAt = result.registrationSubmittedAt ?? fields.registration_submitted_at ?? undefined;
    const detectedAt = fields.ban_detected_at ?? result.banDetectedAt ?? new Date().toISOString();
    let bannedAt = fields.banned_at ?? undefined;
    let source = fields.ban_time_source ?? 'first-detected';
    let collectionFailure = '';
    if (!bannedAt || source !== 'official-message') {
        let probe;
        try {
            probe = openedNotice ?? await page.context().newPage();
            if (!openedNotice) {
                const notice = probe.getByTestId('inbox-list-item-description').filter({ hasText: /^(Account banned|Account blocked|Account bloccato)$/i });
                const inbox = probe;
                await waitForVintedPage(inbox, platformUrl, async () => {
                    const path = verifyVintedPage(inbox.url(), platformUrl).pathname;
                    if (!/^\/inbox(?:\/|$)/.test(path))
                        throw new Error('原始封禁通知收件箱跳转到非预期页面');
                    const visible = notice.filter({ visible: true });
                    const count = await visible.count();
                    if (count > 1)
                        throw new Error('原始封禁通知无法唯一识别');
                    if (count === 1)
                        return true;
                    if (await inbox.getByText(/^(?:No messages yet|Nessun messaggio)\.?$/i).first().isVisible())
                        throw new Error('收件箱明确显示没有封禁通知');
                }, { navigate: new URL('/inbox', platformUrl).href, step, phase: 'ban-review' });
                await withVintedPrivacy(inbox, platformUrl, step, 'ban-review', () => notice.filter({ visible: true }).click({ timeout: 8000, noWaitAfter: true }));
            }
            const content = probe.getByTestId('conversation-content');
            const noticePage = probe;
            await waitForVintedPage(noticePage, platformUrl, async () => {
                const path = verifyVintedPage(noticePage.url(), platformUrl).pathname;
                if (!/^\/inbox(?:\/|$)/.test(path))
                    throw new Error('原始封禁通知正文跳转到非预期页面');
                return await content.getByText(/permanently ban|account.*bloccato/i).first().isVisible() ? true : undefined;
            }, { step, phase: 'ban-review' });
            const messages = await content.evaluate(element => Array.from(element.children).map(item => ({
                text: item.textContent ?? '', title: item.querySelector('span[title]')?.getAttribute('title') ?? '',
            })));
            const original = messages.find(item => /permanently ban|account.*bloccato/i.test(item.text));
            const timezone = await probe.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
            const timestamp = original && messageTimestamp(original.title, timezone);
            if (timestamp && Date.parse(timestamp) <= Date.now() + 60000 && (!submittedAt || Date.parse(timestamp) >= Date.parse(submittedAt))) {
                bannedAt = timestamp;
                source = 'official-message';
            }
        }
        catch (error) {
            // Preserve confirmed ban evidence while reporting why the official time was unavailable.
            collectionFailure = error instanceof Error ? error.message : String(error);
            try {
                if (step)
                    await step('记录原始封禁通知采集未完成原因', async () => { }, {
                        reason: collectionFailure, ...await scenarioScreenshot(probe ?? page, { action: 'ban-notice-time-unavailable' }),
                    });
            }
            catch { /* Evidence failure must not discard the already confirmed ban. */ }
        }
        finally {
            if (!openedNotice)
                await probe?.close().catch(() => { });
            if (restoreFocus)
                await page.bringToFront().catch(() => { });
        }
    }
    bannedAt ??= detectedAt;
    return { ...result, remark: [result.remark, collectionFailure && `原始封禁通知时间未采集：${collectionFailure}`].filter(Boolean).join('；'),
        registrationSubmittedAt: submittedAt, bannedAt, banDetectedAt: detectedAt,
        banTimeSource: source, banInterval: banInterval(submittedAt, bannedAt, source !== 'official-message') };
}
