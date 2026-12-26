import { createHash } from 'node:crypto';
import { scenarioScreenshot } from './registration-evidence.js';
import { withVintedPrivacy } from './privacy-consent.js';
/** Public member search needs no account session or bound BitBrowser window. */
export async function reviewPublicMember(page, platformUrl, username, step) {
    const name = username.trim();
    if (!name)
        throw new Error('缺少已核实的店铺名，不能进行公开会员复查');
    const site = new URL(platformUrl);
    if (site.protocol !== 'https:')
        throw new Error('Vinted 官方站点地址无效');
    const target = new URL('/member/general/search', site);
    target.searchParams.set('search_text', name);
    return withVintedPrivacy(page, platformUrl, step, 'ban-review', () => step('无需登录打开对应国家的 Members 公开搜索并核对结果', async () => {
        let searchedInUi = false;
        try {
            await page.goto(site.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await page.getByTestId('search-bar-search-type').first().click({ timeout: 5000 });
            await page.getByText('Members', { exact: true }).last().click({ timeout: 3000 });
            const input = page.getByTestId('search-text--input').first();
            await input.fill(name, { timeout: 5000 });
            await input.press('Enter');
            await page.waitForURL(target.href, { timeout: 10000 });
            searchedInUi = true;
        }
        catch {
            // The public homepage sometimes serves HTML before its search menu hydrates.
            // The official Members search route renders the same selected menu and query.
        }
        const response = searchedInUi ? undefined
            : await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (response && !response.ok())
            throw new Error(`会员搜索页面 HTTP ${response.status()}`);
        const current = new URL(page.url());
        if (current.origin !== site.origin || current.pathname !== target.pathname ||
            current.searchParams.get('search_text') !== name)
            throw new Error('会员搜索跳转到非预期页面');
        await page.getByText('Member search', { exact: true }).waitFor({ timeout: 15000 });
        const matches = page.getByTestId('user-search-grid-item--title').getByTestId('profile-username');
        const empty = page.getByText('No members found', { exact: true });
        await Promise.race([
            matches.first().waitFor({ timeout: 15000 }),
            empty.waitFor({ timeout: 15000 }),
        ]);
        const names = (await matches.allTextContents()).map(value => value.trim());
        const found = names.some(value => value === name);
        if (!found && !(await empty.isVisible()))
            throw new Error('搜索返回其他会员，尚不能确认目标账号不存在');
        const screenshot = await scenarioScreenshot(page, { action: 'public-member-review', countryOrigin: site.origin, username: name, found }, `public-member-${found ? 'found' : 'missing'}-${site.hostname.replace(/[^a-z0-9-]/g, '-')}-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`);
        if (!screenshot.screenshot)
            throw new Error('公开会员搜索现场截图未保存');
        return { found, username: name, url: page.url(), screenshot: screenshot.screenshot };
    }));
}
