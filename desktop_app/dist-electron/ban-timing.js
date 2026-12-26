import { verifyVintedPage } from './registration.js';
import { acceptVintedPrivacy } from './privacy-consent.js';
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
export async function collectBanTiming(page, platformUrl, fields, result, restoreFocus = true, step) {
    if (result.status !== '已封禁')
        return result;
    const submittedAt = result.registrationSubmittedAt ?? fields.registration_submitted_at ?? undefined;
    const detectedAt = fields.ban_detected_at ?? result.banDetectedAt ?? new Date().toISOString();
    let bannedAt = fields.banned_at ?? undefined;
    let source = fields.ban_time_source ?? 'first-detected';
    if (!bannedAt || source !== 'official-message') {
        let probe;
        try {
            probe = await page.context().newPage();
            await probe.goto(new URL('/inbox', platformUrl).href, { waitUntil: 'domcontentloaded', timeout: 15000 });
            verifyVintedPage(probe.url(), platformUrl);
            const notice = probe.getByTestId('inbox-list-item-description').filter({ hasText: /^(Account banned|Account blocked|Account bloccato)$/i });
            await notice.first().waitFor({ timeout: 12000 });
            const consent = () => acceptVintedPrivacy(probe, step ?? ((_name, operation) => operation()), 'ban-review');
            await consent();
            try {
                await notice.first().click({ timeout: 3000 });
            }
            catch (error) {
                if (!(error instanceof Error) || error.name !== 'TimeoutError' || !await consent())
                    throw error;
                await notice.first().click({ timeout: 3000 });
            }
            const content = probe.getByTestId('conversation-content');
            await content.waitFor({ timeout: 12000 });
            await content.getByText(/permanently ban|account.*bloccato/i).first().waitFor({ timeout: 8000 });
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
        catch { /* A missing inbox must not discard confirmed ban evidence. */ }
        finally {
            await probe?.close().catch(() => { });
            if (restoreFocus)
                await page.bringToFront().catch(() => { });
        }
    }
    bannedAt ??= detectedAt;
    return { ...result, registrationSubmittedAt: submittedAt, bannedAt, banDetectedAt: detectedAt,
        banTimeSource: source, banInterval: banInterval(submittedAt, bannedAt, source !== 'official-message') };
}
