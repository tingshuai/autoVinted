import { setTimeout as delay } from 'node:timers/promises';
export function vintedPageLoad(page) {
    let failure;
    const isMainNavigation = (request) => {
        if (!request.isNavigationRequest())
            return false;
        try {
            return request.frame() === page.mainFrame();
        }
        catch {
            return false;
        }
    };
    const response = (event) => {
        if (event.status() >= 400 && isMainNavigation(event.request())) {
            failure = new Error(`Vinted 页面请求失败（HTTP ${event.status()}）`);
        }
    };
    const failed = (request) => {
        const detail = request.failure()?.errorText;
        if (detail && !/ERR_ABORTED/.test(detail) && isMainNavigation(request)) {
            failure = new Error(`Vinted 页面网络请求失败：${detail}`);
        }
    };
    const crash = () => { failure = new Error('Vinted 页面已崩溃'); };
    page.on('response', response);
    page.on('requestfailed', failed);
    page.on('crash', crash);
    return {
        async check() {
            if (failure)
                throw failure;
            if (page.isClosed())
                throw new Error('Vinted 页面已关闭');
            if (page.url().startsWith('chrome-error:'))
                throw new Error('浏览器无法打开 Vinted 页面');
            const error = page.getByRole('heading', { name: /^(?:Something went wrong|This page isn.t available|Page not found|Access denied|Your session has been blocked)$/i });
            if (await error.first().isVisible())
                throw new Error(`Vinted 页面返回错误：${await error.first().innerText()}`);
        },
        dispose() {
            page.off('response', response);
            page.off('requestfailed', failed);
            page.off('crash', crash);
        },
    };
}
export async function waitForVintedContent(load, read) {
    for (;;) {
        try {
            await load.check();
            const content = await read();
            if (content !== undefined)
                return content;
        }
        catch (error) {
            if (!(error instanceof Error) || !/Execution context was destroyed|Cannot find context with specified id/i.test(error.message))
                throw error;
        }
        await delay(250);
    }
}
export async function loadVintedHomepage(page, platformUrl) {
    const load = vintedPageLoad(page);
    try {
        await page.goto(platformUrl, { waitUntil: 'commit', timeout: 0 });
        const expected = new URL(platformUrl);
        return await waitForVintedContent(load, async () => {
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
        });
    }
    finally {
        load.dispose();
    }
}
