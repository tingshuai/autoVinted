import type { Page } from 'playwright';
import { clickAppealControl, clickRegistrationControl } from './human-input.js';
import { scenarioScreenshot } from './registration-evidence.js';
import type { RegistrationStepRunner } from './registration.js';

export function hasSecurityChallenge(page: Page) {
  return page.locator('[data-testid="captcha"], iframe[title*="captcha" i], iframe[title="Verification system"], iframe[src*="captcha-delivery.com/"]').filter({ visible: true }).count();
}

export async function acceptVintedPrivacy(page: Page, step: RegistrationStepRunner, phase: 'registration' | 'appeal' | 'ban-review') {
  if (await hasSecurityChallenge(page)) return false;
  const known = page.locator('#onetrust-accept-btn-handler, #didomi-notice-agree-button').filter({ visible: true });
  const fallback = page.getByRole('button', { name: /^(Accept all|Accetta tutt[oi])$/i }).filter({ visible: true });
  const button = await known.count() ? known : fallback;
  if (await button.count() !== 1) return false;
  const path = new URL(page.url()).pathname;
  const key = path.startsWith('/main/banned') ? 'banned-cookie-consent'
    : path.startsWith('/inbox') ? 'inbox-cookie-consent' : phase === 'appeal' ? 'appeal-cookie-consent' : 'cookie-consent';
  const evidence = await scenarioScreenshot(page, { action: 'accept-privacy', phase }, key);
  return step('接受隐私弹窗', async () => {
    const click = phase === 'appeal' ? clickAppealControl : clickRegistrationControl;
    try {
      await click(button, { timeout: 2000 });
    } catch (error) {
      if (await hasSecurityChallenge(page)) return false;
      throw error;
    }
    await button.waitFor({ state: 'hidden', timeout: 3000 });
    return true;
  }, evidence);
}
