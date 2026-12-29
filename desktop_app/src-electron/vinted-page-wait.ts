import { setTimeout as delay } from 'node:timers/promises';
import type { Page, Request, Response } from 'playwright';
import { acceptVintedPrivacy } from './privacy-consent.js';
import type { RegistrationStepRunner } from './registration.js';
import { SessionBlockedError, sessionBlocked } from './session-blocked.js';

type PageWaitOptions = {
  navigate?: string;
  step?: RegistrationStepRunner;
  phase?: 'registration' | 'appeal' | 'ban-review' | 'login';
  /** Only a caller with evidence of a required endpoint may designate it critical. */
  criticalRequest?: (request: Request) => boolean;
  guard?: () => Promise<void>;
};

export function vintedPageLoad(page: Page, criticalRequest?: PageWaitOptions['criticalRequest']) {
  let failure: Error | undefined;
  const isMainNavigation = (request: Request) => {
    if (!request.isNavigationRequest()) return false;
    try { return request.frame() === page.mainFrame(); } catch { return false; }
  };
  const response = (event: Response) => {
    if (event.status() >= 400 && (isMainNavigation(event.request()) || criticalRequest?.(event.request()))) {
      failure = new Error(`Vinted 页面请求失败（HTTP ${event.status()}）`);
    }
  };
  const failed = (request: Request) => {
    const detail = request.failure()?.errorText;
    if (detail && !/ERR_ABORTED/.test(detail) && (isMainNavigation(request) || criticalRequest?.(request))) {
      failure = new Error(`Vinted 页面网络请求失败：${detail}`);
    }
  };
  const crash = () => { failure = new Error('Vinted 页面已崩溃'); };
  page.on('response', response);
  page.on('requestfailed', failed);
  page.on('crash', crash);
  return {
    async check(includeContent = true) {
      if (includeContent && await sessionBlocked(page)) throw new SessionBlockedError(page);
      if (failure) throw failure;
      if (page.isClosed()) throw new Error('Vinted 页面已关闭');
      if (!includeContent) return;
      if (page.url().startsWith('chrome-error:')) throw new Error('浏览器无法打开 Vinted 页面');
      // A snapshot never introduces an implicit locator timeout while the DOM
      // is being replaced. Error text must be visible, not a hidden template.
      const error = await page.evaluate(() => {
        const names = /^(?:Something went wrong|This page isn.t available|Page not found|Access denied|Your session has been blocked|Qualcosa è andato storto|Pagina non trovata)$/i;
        return [...document.querySelectorAll('h1,h2,[role="heading"],[role="alert"]')]
          .filter(element => (element as HTMLElement).getClientRects().length)
          .map(element => (element as HTMLElement).innerText?.trim() ?? '')
          .find(text => names.test(text));
      });
      if (error) throw new Error(`Vinted 页面返回错误：${error}`);
    },
    dispose() {
      page.off('response', response);
      page.off('requestfailed', failed);
      page.off('crash', crash);
    },
  };
}

/** Wait for actual content, with no wall-clock limit for page loading.
 * Finite clicks, submissions and service requests keep their own budgets.
 */
export async function waitForVintedPage<T>(page: Page, platformUrl: string,
  read: () => Promise<T | undefined>, options: PageWaitOptions = {}): Promise<T> {
  const load = vintedPageLoad(page, options.criticalRequest);
  let committed = !options.navigate;
  let navigationError: unknown;
  if (options.navigate) {
    void page.goto(options.navigate, { waitUntil: 'commit', timeout: 0 })
      .then(() => { committed = true; }, error => { navigationError = error; });
  }
  const expected = new URL(platformUrl);
  try {
    return await waitForVintedContent({ ...load, check: async () => { await options.guard?.(); return load.check(committed); } }, async () => {
      if (navigationError) throw navigationError;
      if (!committed) return;
      const current = new URL(page.url());
      if (current.protocol !== expected.protocol || current.port !== expected.port
          || current.hostname.replace(/^www\./, '') !== expected.hostname.replace(/^www\./, '')) {
        throw new Error('Vinted 页面跳转到非所属国家的站点');
      }
      await acceptVintedPrivacy(page, options.step, options.phase ?? 'registration');
      return read();
    });
  } finally { load.dispose(); }
}

export async function waitForVintedContent<T>(load: ReturnType<typeof vintedPageLoad>, read: () => Promise<T | undefined>): Promise<T> {
  for (;;) {
    try {
      await load.check();
      const content = await read();
      if (content !== undefined) return content;
    } catch (error) {
      if (!(error instanceof Error) || !/Execution context was destroyed|Cannot find context with specified id/i.test(error.message)) throw error;
    }
    await delay(250);
  }
}

export async function loadVintedHomepage(page: Page, platformUrl: string, step?: RegistrationStepRunner) {
    const expected = new URL(platformUrl);
    return await waitForVintedPage(page, platformUrl, async () => {
      const actual = new URL(page.url());
      if (actual.origin !== expected.origin || !/^\/(?:catalog(?:\/.*)?)?$/.test(actual.pathname)) {
        throw new Error('Vinted 首页跳转到非预期页面');
      }
      if (await page.getByRole('heading', { name: /^Your account is blocked$/i }).isVisible()) {
        throw new Error('Vinted 首页显示已封禁账号');
      }
      const title = await page.title();
      const login = page.locator('header [data-testid="header--login-button-fallback"], header a[href*="/select_type"]')
        .or(page.getByRole('link', { name: /sign up|log in|sign in|iscriviti|accedi/i }));
      const loginVisible = await login.first().isVisible();
      if (/vinted/i.test(title) && (loginVisible || await page.getByTestId('user-menu-button').isVisible())) {
        return { title, loginVisible };
      }
    }, { navigate: platformUrl, step });
}
