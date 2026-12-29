import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

// Exercise expiry on the real workbench and login form with isolated session state.
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const page = await browser.newPage({ viewport: { width: 1150, height: 740 } });
  await page.addInitScript(() => {
    window.fixture = {};
    window.desktop = {
      onlineStatus: async () => ({ required: true, authenticated: !location.search.includes('login') }),
      rememberedLogin: async () => ({ remember: true, username: '', password: '' }),
      listCountries: async () => [{ code: 'GB', name: '英国' }],
      onImportProgress: () => () => {}, onEvent: () => () => {},
      listEmailAccounts: async () => ({ emails: [], imports: [] }), getCountryEvents: async () => [],
      serviceStatus: async () => ({ worker: { state: 'ready' }, online: { state: 'ready' }, recorder: { state: 'ready' } }),
      getNetworkAvailability: async () => ({ total: 0, free: 0, occupiedAccounts: [], blockedAccounts: [], refreshPairs: [] }),
      getUpdateState: async () => ({ phase: 'current', currentVersion: '0.1.9', revision: 0 }),
      onUpdateState: () => () => {},
    };
  });
  const url = server.resolvedUrls.local[0];
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(url);
  await page.getByText('线上 API 就绪').waitFor();
  await page.evaluate(() => {
    const readNetwork = window.desktop.getNetworkAvailability;
    window.desktop.getNetworkAvailability = async () => { throw new Error('offline'); };
    window.fixture.expire = () => {
      window.desktop.onlineStatus = async () => ({ required: true, authenticated: false });
    };
    window.desktop.onlineLogin = async () => {
      window.desktop.getNetworkAvailability = readNetwork;
      window.desktop.onlineStatus = async () => ({ required: true, authenticated: true });
      return window.desktop.onlineStatus();
    };
  });
  await page.getByText('无法读取线上网络配置状态', { exact: true }).waitFor();
  await page.evaluate(() => window.fixture.expire());
  await page.getByText('登录已过期，请重新登录。').waitFor();
  await page.locator('input[autocomplete="username"]').fill('fixture');
  await page.locator('input[autocomplete="current-password"]').fill('fixture');
  await button('登录').click();
  await page.getByText('线上 API 就绪').waitFor();
  await page.getByText('请在系统配置中补全刷新链接和 SOCKS5', { exact: false }).first().waitFor();
  console.log('PASS offline keeps workbench, expired session opens login, reauthentication reloads network configuration');
} finally {
  await browser?.close();
  await server.close();
}
