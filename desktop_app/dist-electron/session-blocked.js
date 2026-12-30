import { scenarioScreenshot } from './registration-evidence.js';
export class SessionBlockedError extends Error {
    sourcePage;
    constructor(sourcePage) {
        super('Your session has been blocked：站点已阻断当前会话，停止操作；不重试或重复提交注册');
        this.sourcePage = sourcePage;
        this.name = 'SessionBlockedError';
    }
}
/** Keep the explanation from this observation, before the help text and request identifiers. */
export function withSessionBlockedDetail(summary, message) {
    if (!message)
        return summary;
    const heading = /\byour\s+session\s+has\s+been\s+blocked\b[.!]?/i.exec(message);
    if (!heading)
        return summary;
    const afterHeading = message.slice(heading.index + heading[0].length).trim();
    const detail = afterHeading.split(/\r?\n\s*\r?\n|\b(?:you can try\b|if you[’']re experiencing issues\b|(?:id|ip(?: address)?)\s*:)/i, 1)[0]
        .replace(/\s+/g, ' ').trim();
    if (!detail)
        return summary;
    const explanation = /^we[’']ve noticed unusual or automated activity coming from your internet connection\./i.test(detail)
        ? '检测到当前网络连接存在异常或自动化活动。原文：' : '';
    return `${summary}；平台说明：${explanation}${detail}`;
}
async function observation(operation, fallback, milliseconds = 750) {
    let timer;
    try {
        return await Promise.race([operation, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), milliseconds); })]);
    }
    finally {
        clearTimeout(timer);
    }
}
/** The service can render this terminal response inside a visible security frame. */
export async function sessionBlockedObservation(page) {
    if (page.isClosed())
        return null;
    const frames = page.frames();
    const results = await Promise.all(frames.map((frame, frameIndex) => observation((async () => {
        if (frame !== page.mainFrame()) {
            const element = await frame.frameElement().catch(() => null);
            if (!element)
                return null;
            const visible = await element.evaluate(node => {
                const element = node;
                for (let node = element; node; node = node.parentElement) {
                    const style = getComputedStyle(node);
                    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0)
                        return false;
                }
                return Boolean(element.getClientRects().length);
            }).catch(() => false);
            await element.dispose();
            if (!visible)
                return null;
        }
        const content = await frame.evaluate(() => {
            const normalize = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
            const matches = (element) => /^your session has been blocked[.!]?$/i.test(normalize(element.textContent));
            const painted = (element) => {
                if (!element.getClientRects().length)
                    return false;
                for (let node = element; node; node = node.parentElement) {
                    const style = getComputedStyle(node);
                    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0)
                        return false;
                }
                return true;
            };
            const heading = [...document.querySelectorAll('h1,h2,h3,p,div,span,strong,b,[role="heading"]')]
                .find(element => matches(element) && ![...element.children].some(matches) && painted(element));
            if (!heading)
                return null;
            const text = document.body?.innerText ?? '';
            const match = /\byour\s+session\s+has\s+been\s+blocked\b/i.exec(text);
            return match ? { matchedText: normalize(heading.textContent), message: text.slice(match.index, match.index + 700) } : null;
        }).catch(() => null);
        if (content) {
            let origin = 'opaque';
            try {
                origin = new URL(frame.url()).origin;
            }
            catch { /* srcdoc is opaque. */ }
            return { observedAt: new Date().toISOString(), origin, frameIndex, mainFrame: frame === page.mainFrame(), visible: true, ...content };
        }
        return null;
    })().catch(() => null), null)));
    return results.find(result => result !== null) ?? null;
}
export async function sessionBlocked(page) {
    return Boolean(await sessionBlockedObservation(page));
}
export async function sessionBlockedResult(page, step) {
    const blocked = await sessionBlockedObservation(page);
    // Cross-origin challenge DOM can arrive before its compositor surface. Let
    // the visible frame paint before its first deduplicated scene screenshot.
    await Promise.all(page.frames().map(frame => observation(frame.evaluate(() => new Promise(resolve => {
        const timer = setTimeout(resolve, 350);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
    })).catch(() => { }), undefined)));
    const matchedFrame = blocked && page.frames()[blocked.frameIndex];
    if (matchedFrame)
        await observation(matchedFrame.evaluate(() => document.fonts.ready.then(() => undefined)).catch(() => { }), undefined, 2000);
    await page.waitForTimeout(250).catch(() => { });
    const evidence = await scenarioScreenshot(page, { action: 'session-blocked', blocked }, 'session-blocked-rendered');
    if (step)
        await step('记录 session blocked 会话阻断现场', async () => { }, { ...evidence, blocked });
    const remark = withSessionBlockedDetail(new SessionBlockedError().message, blocked?.message);
    return { status: 'session blocked', remark: `${remark}${evidence.screenshot ? `；现场 ${evidence.screenshot}` : ''}` };
}
