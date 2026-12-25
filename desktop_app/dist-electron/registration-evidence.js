import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
async function bounded(operation, milliseconds) {
    let timer;
    try {
        return await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Screenshot observation timed out')), milliseconds); })]);
    }
    finally {
        clearTimeout(timer);
    }
}
/** Bounded observations for route learning; never reads input values or URL queries. */
export async function registrationPageEvidence(page) {
    if (!page || page.isClosed())
        return { pageAvailable: false };
    try {
        const url = new URL(page.url());
        const observed = await bounded(page.evaluate(() => {
            const visible = (e) => !!(e.offsetWidth || e.offsetHeight);
            const text = (e) => (e.innerText ?? e.textContent ?? '').trim();
            return {
                title: document.title,
                headings: [...document.querySelectorAll('h1,h2,[role="heading"]')].filter(visible).map(text).slice(0, 12),
                alerts: [...document.querySelectorAll('[role="alert"],[aria-invalid="true"]')].filter(visible).map(e => ({ tag: e.tagName, name: e.getAttribute('name'), text: e.tagName === 'INPUT' ? '' : text(e) })).slice(0, 12),
                visibleInputs: [...document.querySelectorAll('input')].filter(visible).map(e => ({ name: e.name, type: e.type, autocomplete: e.autocomplete, inputmode: e.inputMode })),
                frames: [...document.querySelectorAll('iframe')].filter(visible).map(e => ({ title: e.title })),
                profileVisible: [...document.querySelectorAll('[data-testid="user-menu-button"]')].some(visible),
                body: (document.body?.innerText ?? '').slice(0, 5000),
            };
        }), 2500);
        return { pageAvailable: true, capturedAt: new Date().toISOString(), origin: url.origin, path: url.pathname, ...observed };
    }
    catch {
        return { pageAvailable: false, reason: 'Page changed or closed during observation' };
    }
}
export async function scenarioScreenshot(page, context = {}, explicitKey) {
    const observed = await registrationPageEvidence(page);
    if (!page || !observed.pageAvailable || !('body' in observed))
        return { observed, screenshotUnavailable: true, screenshotFailure: 'No observable bound page' };
    const body = observed.body ?? '', route = observed.path ?? '';
    const scenario = explicitKey ?? (/\/main\/banned/.test(route) || /Your account is blocked/.test(body) ? 'banned'
        : observed.frames?.some(f => /Verification system|captcha/i.test(f.title)) ? 'security-overlay'
            : /already registered on Vinted/i.test(body) ? 'existing-email'
                : /Your privacy preferences/.test(body) ? 'cookie-consent'
                    : route.startsWith('/inbox/') && /our team (?:is working on your request|has received your appeal)/i.test(body) ? 'appeal-support-receipt'
                        : route.startsWith('/users/verification/email') ? (observed.visibleInputs?.some(i => i.name === 'code' || i.autocomplete === 'one-time-code' || i.inputmode === 'numeric') ? 'email-code-entry' : observed.visibleInputs?.some(i => i.type === 'email' || i.name === 'email') ? 'email-code-request' : 'email-code')
                            : /haven.t confirmed your email/i.test(body) ? 'pending-email-settings'
                                : route.startsWith('/users/verification/phone') ? 'pending-phone'
                                    : route === '/' && !observed.profileVisible ? 'homepage-loading'
                                        : 'other-' + createHash('sha256').update(JSON.stringify({ route, headings: observed.headings, alerts: observed.alerts })).digest('hex').slice(0, 12));
    if (!/^[a-z0-9-]{1,90}$/.test(scenario))
        throw new Error('Invalid screenshot scenario key');
    const directory = process.env.VINTED_SCENARIO_SCREENSHOT_DIR ?? 'D:/CodexData/CodexDownloads/vinted-test-evidence/registration-scenarios';
    fs.mkdirSync(directory, { recursive: true });
    const target = path.join(directory, scenario + '.png'), metadata = path.join(directory, scenario + '.json');
    if (fs.existsSync(metadata)) {
        try {
            const previous = JSON.parse(fs.readFileSync(metadata, 'utf8'));
            if (typeof previous.screenshot === 'string' && fs.existsSync(previous.screenshot))
                return { scenario, screenshot: previous.screenshot, reused: true, observed };
        }
        catch { /* Recover a missing or incomplete evidence index by capturing once. */ }
    }
    const lock = target + '.lock';
    try {
        fs.closeSync(fs.openSync(lock, 'wx'));
    }
    catch {
        return { scenario, observed, screenshotPending: true };
    }
    try {
        // Capture the current compositor frame: waiting for web fonts can miss a
        // transient skeleton or challenge before it disappears.
        const cdp = await bounded(page.context().newCDPSession(page), 2500);
        let timer;
        try {
            const metrics = await bounded(cdp.send('Page.getLayoutMetrics'), 2500);
            const size = metrics.cssContentSize ?? metrics.contentSize;
            const shot = await Promise.race([
                cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 } }),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Screenshot surface unavailable')), 4000); }),
            ]);
            fs.writeFileSync(target, Buffer.from(shot.data, 'base64'));
        }
        finally {
            clearTimeout(timer);
            await bounded(cdp.detach(), 1000).catch(() => { });
        }
        fs.writeFileSync(metadata, JSON.stringify({ scenario, screenshot: target, fullPage: true, capturedAt: new Date().toISOString(), context, observed }, null, 2));
        return { scenario, screenshot: target, reused: false, observed };
    }
    catch (error) {
        return { scenario, observed, screenshotUnavailable: true, screenshotFailure: error instanceof Error ? error.message : String(error) };
    }
    finally {
        fs.unlinkSync(lock);
    }
}
