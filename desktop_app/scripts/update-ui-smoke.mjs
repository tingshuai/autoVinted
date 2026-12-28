import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

// Exercise both real renderer entry points, isolating update timing from the installer.
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const page = await browser.newPage({ viewport: { width: 1150, height: 740 } });
  await page.addInitScript(() => {
    let state = { phase: 'current', currentVersion: '0.1.5', revision: 0 };
    const listeners = new Set();
    const calls = [];
    function publish(phase, fields = {}) {
      state = { currentVersion: state.currentVersion, revision: state.revision + 1, phase, ...fields };
      for (const listener of listeners) listener(state);
      return state;
    }
    window.fixture = { calls, publish };
    window.desktop = {
      onlineStatus: async () => ({ required: true, authenticated: !location.search.includes('login') }),
      rememberedLogin: async () => ({ remember: true, username: '', password: '' }),
      listCountries: async () => [{ code: 'GB', name: '英国' }],
      onImportProgress: () => () => {}, onEvent: () => () => {},
      listEmailAccounts: async () => ({ emails: [], imports: [] }), getCountryEvents: async () => [],
      serviceStatus: async () => ({ worker: { state: 'ready' }, online: { state: 'ready' }, recorder: { state: 'ready' } }),
      getNetworkAvailability: async () => ({ total: 0, free: 0, occupiedAccounts: [], blockedAccounts: [], refreshPairs: [] }),
      getNetworkPairs: async () => [],
      beginEmailImport: async id => { calls.push(['begin', id]); },
      importEmailFile: async (_name, _bytes, _country, id) => { calls.push(['import', id]); return { connectionRequired: {} }; },
      endEmailImport: async id => { calls.push(['end', id]); },
      getUpdateState: async () => state,
      onUpdateState: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      checkUpdate: async () => { calls.push('check'); return publish('available', { targetVersion: '0.1.6' }); },
      startUpdate: async () => { calls.push('start'); return publish('downloading', { targetVersion: '0.1.6', percent: 42 }); },
      deferUpdate: async () => { calls.push('defer'); return publish('deferred', { targetVersion: '0.1.6' }); },
    };
  });
  const url = server.resolvedUrls.local[0];
  const version = page.locator('.version-rail');
  const details = page.getByRole('dialog', { name: '版本详情' });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(url + '?login');
  await version.getByText('当前版本 v0.1.5').waitFor();
  assert.equal(await button('更新').count(), 0);
  await page.goto(url);
  await page.getByText('线上 API 就绪').waitFor();
  await version.getByText('当前版本 v0.1.5').click();
  await details.getByRole('button', { name: '检查更新' }).click();
  await button('关闭版本详情').click();
  const before = await version.boundingBox();
  const update = button('更新');
  assert.ok((await update.boundingBox()).height >= 32);
  const widthCheck = await version.evaluate(rail => {
    // Match the measured space inside the packaged app's 189px navigation rail.
    rail.style.width = '149px';
    const summary = rail.querySelector('.version-summary');
    const action = rail.querySelector('.version-action');
    const range = document.createRange();
    range.selectNodeContents(summary);
    const glyphs = range.getBoundingClientRect(), summaryRect = summary.getBoundingClientRect();
    const result = {
      available: rail.getBoundingClientRect().width,
      font: getComputedStyle(summary).fontSize,
      textWidth: glyphs.width,
      room: summaryRect.right - glyphs.left,
      fits: summary.scrollWidth <= summary.clientWidth && glyphs.right <= summaryRect.right &&
        action.getBoundingClientRect().right <= rail.getBoundingClientRect().right,
    };
    rail.style.removeProperty('width');
    return result;
  });
  assert.equal(widthCheck.available, 149);
  assert.equal(widthCheck.font, '13px');
  assert.ok(widthCheck.fits, JSON.stringify(widthCheck));
  console.log('Available version text layout:', widthCheck);
  await update.click();
  await version.getByText('正在下载 v0.1.6 · 42%').waitFor();
  assert.equal(await version.getByRole('progressbar').getAttribute('value'), '42');
  await page.evaluate(() => window.fixture.publish('waiting', { targetVersion: '0.1.6', blockers: ['正在保存证据'] }));
  await button('详情').click();
  await details.getByText('正在保存证据').waitFor();
  await button('稍后安装').click();
  await button('关闭版本详情').click();
  await button('安装').click();
  await page.evaluate(() => window.fixture.publish('error', { message: '下载已中断' }));
  await version.getByText('更新失败').click();
  await details.getByText('下载已中断').waitFor();
  await button('关闭版本详情').click();
  await version.getByRole('button', { name: '重试' }).click();
  await page.evaluate(() => window.fixture.publish('updated', { currentVersion: '0.1.6' }));
  await version.getByText('已更新至 v0.1.6').waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.calls), ['check', 'start', 'defer', 'start', 'start']);
  await page.evaluate(() => window.fixture.publish('error', { checkError: true, message: '更新服务离线' }));
  await version.getByText('当前版本 v0.1.6').click();
  await details.getByText('更新服务离线').waitFor();
  await details.getByRole('button', { name: '重试' }).click();
  assert.equal(await page.evaluate(() => window.fixture.calls.at(-1)), 'check');
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'hidden' });
  assert.deepEqual(await version.boundingBox(), before);
  assert.ok(await version.locator('button').evaluateAll(items => items.every(item => parseFloat(getComputedStyle(item).fontSize) >= 13)));
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture@example.test----fixture----fixture'),
  });
  const connect = page.getByRole('dialog', { name: '连接心蓝' });
  await connect.waitFor();
  const events = () => page.evaluate(() => window.fixture.calls.filter(Array.isArray));
  const importId = (await events())[0][1];
  assert.deepEqual(await events(), [['begin', importId], ['import', importId]]);
  await connect.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(await events(), [['begin', importId], ['import', importId], ['end', importId]]);
  console.log('PASS version bar on login/workbench, version check, download, defer, retry, success, connection status, fixed layout and import reservation during the connection dialog');
} finally {
  await browser?.close();
  await server.close();
}
