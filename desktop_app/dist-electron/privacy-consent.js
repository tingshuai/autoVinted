import { clickAppealControl, clickRegistrationControl } from './human-input.js';
import { scenarioScreenshot } from './registration-evidence.js';
const securitySelectors = '[data-testid="captcha"], iframe[title*="captcha" i], iframe[title="Verification system"], iframe[src*="captcha-delivery.com/"]';
const pending = new WeakMap();
const installed = new WeakMap();
const withoutRecording = (_name, operation) => operation();
export function hasSecurityChallenge(page) {
    return page.locator(securitySelectors).filter({ visible: true }).count();
}
export function isHandlingVintedPrivacy(page) {
    return pending.has(page);
}
function consentButtons(page) {
    const known = page.locator('#onetrust-accept-btn-handler, #didomi-notice-agree-button').filter({ visible: true });
    const dialog = page.locator('#onetrust-consent-sdk, #didomi-host').or(page.getByRole('dialog', { name: /privacy|cookie/i }));
    const fallback = dialog.getByRole('button', { name: /^(Accept all|Accetta tutt[oi])$/i }).filter({ visible: true });
    return { known, fallback };
}
function belongsToSite(page, platformUrl) {
    const expected = new URL(platformUrl);
    const current = new URL(page.url());
    return current.protocol === expected.protocol && current.port === expected.port
        && current.hostname.replace(/^www\./, '') === expected.hostname.replace(/^www\./, '');
}
/** Run at Playwright actionability checks so the interrupted action continues in place. */
export async function withVintedPrivacy(page, platformUrl, step, phase, run) {
    if (installed.has(page))
        return run();
    const { known, fallback } = consentButtons(page);
    const ready = page.locator('html').filter({ hasNot: page.locator(securitySelectors).filter({ visible: true }) });
    const trigger = ready.locator(known.or(fallback)).first();
    await page.addLocatorHandler(trigger, async () => {
        // An explicit checkpoint may itself be clicking Accept all.
        if (!pending.has(page) && belongsToSite(page, platformUrl))
            await acceptVintedPrivacy(page, step, phase);
    }, { noWaitAfter: true });
    installed.set(page, platformUrl);
    try {
        return await run();
    }
    finally {
        installed.delete(page);
        if (!page.isClosed())
            await page.removeLocatorHandler(trigger).catch(() => { });
    }
}
export async function acceptVintedPrivacy(page, step, phase) {
    const platformUrl = installed.get(page);
    if (platformUrl && !belongsToSite(page, platformUrl))
        return false;
    const current = pending.get(page);
    if (current)
        return current;
    const task = dismissVintedPrivacy(page, step ?? withoutRecording, phase);
    pending.set(page, task);
    try {
        return await task;
    }
    finally {
        pending.delete(page);
    }
}
async function dismissVintedPrivacy(page, step, phase) {
    if (await hasSecurityChallenge(page))
        return false;
    const { known, fallback } = consentButtons(page);
    const button = await known.count() ? known : fallback;
    if (await button.count() !== 1)
        return false;
    const { origin, pathname: path } = new URL(page.url());
    const key = path.startsWith('/main/banned') ? 'banned-cookie-consent'
        : path.startsWith('/inbox') ? 'inbox-cookie-consent' : phase === 'appeal' ? 'appeal-cookie-consent' : 'cookie-consent';
    const evidence = await scenarioScreenshot(page, { action: 'accept-privacy', phase }, key);
    return step('接受隐私弹窗', async () => {
        if (new URL(page.url()).origin !== origin || await hasSecurityChallenge(page) || await button.count() !== 1)
            return false;
        try {
            if (phase === 'appeal')
                await clickAppealControl(button, { timeout: 2000 });
            else
                await clickRegistrationControl(button, { timeout: 2000 });
        }
        catch (error) {
            if (new URL(page.url()).origin !== origin || await hasSecurityChallenge(page))
                return false;
            if (await button.count() === 0)
                return false;
            throw error;
        }
        await button.waitFor({ state: 'hidden', timeout: 3000 });
        return true;
    }, evidence);
}
