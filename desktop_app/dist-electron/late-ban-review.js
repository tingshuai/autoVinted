import { setTimeout as delay } from 'node:timers/promises';
import { verifyVintedPage } from './registration.js';
import { banInterval, collectBanTiming } from './ban-timing.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { acceptVintedPrivacy, withVintedPrivacy } from './privacy-consent.js';
import { vintedPageLoad } from './vinted-page-wait.js';
import { sessionBlocked, sessionBlockedResult } from './session-blocked.js';
import { classifyRegistrationRejection } from './registration-rejection.js';
import { registrationEligibility } from './registration-eligibility.js';
const bannedHeading = /^(Your account is blocked|Il tuo account è (?:stato )?bloccato)$/i;
const banNotice = /^(Account banned|Account blocked|Account bloccato)$/i;
const banMessage = /permanently ban|account.*bloccato/i;
async function showsBan(page, origin) {
    const url = new URL(page.url());
    return url.origin === origin && (/^\/main\/banned\/?$/.test(url.pathname)
        || await page.getByRole('heading', { name: bannedHeading }).first().isVisible());
}
export async function reviewBanPage(page, platformUrl, fields, step, saveBan, retainUntil) {
    const origin = new URL(platformUrl).origin;
    let probe;
    let load;
    let committed = false;
    let probeError;
    let selected = false;
    let inboxReady = false;
    let noticeContext;
    let banPage = page;
    const blockedResult = async () => {
        if (!await sessionBlocked(page))
            return;
        const blocked = { ...await sessionBlockedResult(page, step), registrationSubmittedAt: fields.registration_submitted_at ?? undefined };
        const response = fields.registration_response_status && fields.registration_response_path ? {
            status: Number(fields.registration_response_status), path: fields.registration_response_path, at: fields.registration_response_at ?? undefined,
        } : undefined;
        const result = classifyRegistrationRejection(blocked, response, verifyVintedPage(page.url(), platformUrl).pathname, registrationEligibility(fields) === 'registered'
            || ['shop_name', 'shop_password', 'registration_date'].some(key => Boolean(fields[key])));
        await step('保存保留期内明确的会话阻断或本次未注册结果', () => saveBan(result));
        return result;
    };
    try {
        const banned = await step('保留期内持续核对绑定页面和同一收件箱标签', async () => {
            try {
                while (!page.isClosed() && Date.now() < retainUntil) {
                    const terminal = await blockedResult();
                    if (terminal)
                        return terminal;
                    if (await showsBan(page, origin))
                        return true;
                    if (!probe) {
                        probe = await page.context().newPage();
                        load = vintedPageLoad(probe);
                        void probe.goto(new URL('/inbox', platformUrl).href, { waitUntil: 'commit', timeout: 0 })
                            .then(() => { committed = true; }, error => { probeError = error; });
                    }
                    if (probeError)
                        throw probeError;
                    await load?.check();
                    if (committed) {
                        const path = verifyVintedPage(probe.url(), platformUrl).pathname;
                        if (await showsBan(probe, origin)) {
                            banPage = probe;
                            return true;
                        }
                        if (/^\/member\/(?:login|register|signup)/.test(path))
                            throw new Error('收件箱会话已退出，保留原状态');
                        await acceptVintedPrivacy(probe, step, 'ban-review');
                        const entries = probe.getByTestId('inbox-list-item-description');
                        inboxReady ||= !!await entries.count() || await probe.getByText(/^(?:No messages yet|Nessun messaggio)\.?$/i).first().isVisible();
                        const notice = entries.filter({ hasText: banNotice, visible: true });
                        if (!selected && await notice.count() === 1) {
                            const inbox = probe;
                            await withVintedPrivacy(inbox, platformUrl, step, 'ban-review', () => notice.click({ timeout: 8000 }));
                            selected = true;
                        }
                        if (selected) {
                            const content = probe.getByTestId('conversation-content');
                            if (await content.getByText(banMessage).first().isVisible()) {
                                const username = fields.shop_name ?? fields.registration_attempt;
                                if (username && !(await content.innerText()).toLowerCase().includes(username.toLowerCase())) {
                                    throw new Error('封禁通知与绑定用户名不一致');
                                }
                                noticeContext = probe;
                                banPage = probe;
                                return true;
                            }
                        }
                    }
                    await delay(Math.max(0, Math.min(250, retainUntil - Date.now())));
                }
                await step('记录保留期结束时的收件箱现场', async () => { }, {
                    inboxReady, ...await scenarioScreenshot(probe ?? page, { action: 'retained-inbox-end' }),
                });
                return false;
            }
            catch (error) {
                // Stop the failed inbox observation, but continue checking the bound tab.
                await step('记录收件箱明确失败及现场', async () => { }, {
                    reason: String(error), ...await scenarioScreenshot(probe ?? page, { action: 'retained-inbox-error' }),
                });
                await probe?.close().catch(() => { });
                while (!page.isClosed() && Date.now() < retainUntil) {
                    const terminal = await blockedResult();
                    if (terminal)
                        return terminal;
                    if (await showsBan(page, origin))
                        return true;
                    await delay(Math.max(0, Math.min(250, retainUntil - Date.now())));
                }
                throw error;
            }
        });
        if (!banned)
            return;
        if (typeof banned === 'object')
            return banned;
        const detectedAt = fields.ban_detected_at ?? new Date().toISOString();
        const confirmed = {
            status: '已封禁', remark: '保留期只读复核确认封禁',
            registrationSubmittedAt: fields.registration_submitted_at ?? undefined,
            banDetectedAt: detectedAt, bannedAt: fields.banned_at ?? detectedAt,
            banTimeSource: fields.ban_time_source ?? 'first-detected',
            banInterval: banInterval(fields.registration_submitted_at, fields.banned_at ?? detectedAt, fields.ban_time_source !== 'official-message'),
        };
        await step('记录保留期封禁现场', async () => { }, await scenarioScreenshot(banPage, { action: 'late-bound-window-ban' }, 'banned'));
        await step('先保存封禁状态与首次检测间隔', () => saveBan(confirmed));
        const timed = await step('读取原始通知绝对时间并更新封禁间隔', () => collectBanTiming(page, platformUrl, fields, confirmed, false, step, noticeContext));
        await step('保存原始通知时间和封禁间隔', () => saveBan(timed));
        return timed;
    }
    finally {
        load?.dispose();
        await probe?.close().catch(() => { });
    }
}
