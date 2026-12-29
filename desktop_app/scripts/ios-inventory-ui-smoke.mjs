import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.inventoryFixture = { status: 'ok', checkedAt: new Date().toISOString(), devices: [
      { name: 'iPhone', udid: '00008030-00192D4402D9802E', osVersion: '18.5', occupied: true },
      { name: 'iPhone', udid: '00008101-000A4D4C116A001E', osVersion: '16.6', occupied: false },
    ] };
    window.taskFixture = { job: { account_id: 134, phase: 'task-two', status: 'running' },
      runs: { 'task-one': { run: { status: 'passed' }, steps: Array(33).fill({}) } } };
    window.desktop = {
      onlineStatus: async () => ({ required: true, authenticated: true }),
      listCountries: async () => [{ code: 'GB', name: '英国' }],
      onImportProgress: () => () => {}, onEvent: () => () => {},
      serviceStatus: async () => ({ worker: { state: 'ready' }, online: { state: 'ready' }, recorder: { state: 'ready' } }),
      listEmailAccounts: async () => ({ imports: [], emails: [{
        id: 7, email: 'fixture@example.test', filename: 'fixture.txt', imported_at: new Date().toISOString(),
        country_code: 'GB', registration_route: 'ios', enabled: true,
        fields: { shop_email: { value: 'fixture@example.test' } },
      }] }),
      getCountryEvents: async () => [],
      getNetworkAvailability: async () => ({ total: 0, free: 0, occupiedAccounts: [], blockedAccounts: [], refreshPairs: [] }),
      getUpdateState: async () => ({ currentVersion: '0.1.5', phase: 'current', revision: 0 }),
      getIosDevices: async () => window.inventoryFixture,
      startIosQueue: async country => { window.queuedCountry = country; return { accepted: true }; },
      startIosAccount: async (id, country) => {
        window.startedAccount = { id, country };
        return { jobId: 'fixture-job' };
      },
      lastIosTaskThree: async udid => udid.endsWith('802E') ? 'fixture-job' : null,
      readIosTaskThree: async () => window.taskFixture,
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('button', { name: 'iOS 启动', exact: true }).click();
  assert.equal(await page.evaluate(() => window.queuedCountry), 'GB');
  const devices = page.getByRole('tabpanel', { name: 'iOS 设备' });
  await devices.getByText('USB 已连接 2 台').waitFor();
  const active = devices.locator('.ios-device-card').filter({ hasText: 'iPhone · 802E' });
  const idle = devices.locator('.ios-device-card').filter({ hasText: 'iPhone · 001E' });
  await active.getByText('占用', { exact: true }).waitFor();
  await idle.getByText('空闲', { exact: true }).waitFor();
  await active.getByText('当前任务 · 账号 #134').waitFor();
  await active.getByText('1/3 项通过').waitFor();
  await active.getByText('执行中', { exact: true }).waitFor();
  assert.equal(await idle.locator('.ios-device-task').count(), 0);
  await page.evaluate(() => {
    Object.assign(window.taskFixture.job, { status: 'passed', phase: 'finished' });
    window.taskFixture.runs['task-three'] = { run: { status: 'passed' }, steps: Array(22).fill({}) };
    window.taskFixture.runs['task-two'] = { run: { status: 'passed' }, steps: Array(10).fill({}) };
  });
  await active.getByText('最近任务 · 账号 #134').waitFor();
  await active.getByText('3/3 项通过').waitFor();
  await active.getByText('占用', { exact: true }).waitFor();
  assert.deepEqual(await active.locator('.ios-phase-result').allTextContents(), ['33 步', '10 步', '22 步']);
  await page.evaluate(() => { window.inventoryFixture.devices[0].occupied = false; });
  await active.getByText('空闲', { exact: true }).waitFor();
  await active.getByText('3/3 项通过').waitFor();
  assert.equal(await devices.getByText('已完成', { exact: true }).count(), 0);
  assert.equal(await active.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  if (process.env.IOS_SIDEBAR_SCREENSHOT) {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.locator('.notice-notification').waitFor({ state: 'hidden' });
    const panel = await page.locator('.message-bar').boundingBox();
    const lastCard = await idle.boundingBox();
    await page.screenshot({ path: process.env.IOS_SIDEBAR_SCREENSHOT,
      clip: { ...panel, height: lastCard.y + lastCard.height - panel.y + 12 } });
  }
  await page.evaluate(() => {
    delete window.inventoryFixture.devices[0].occupied;
    window.inventoryFixture.occupancyError = '设备占用情况读取失败，稍后自动重试。';
    Object.assign(window.taskFixture.job, { status: 'blocked', detail: '设备连接中断' });
    window.taskFixture.runs['task-two'].run.status = 'blocked';
    delete window.taskFixture.runs['task-three'];
  });
  await devices.getByRole('alert').filter({ hasText: '占用情况读取失败' }).waitFor();
  assert.equal(await active.locator('.ios-occupancy').count(), 0);
  await active.getByText('受阻 · 设备连接中断').waitFor();
  await active.getByText('1/3 项通过').waitFor();
  assert.equal(await devices.locator('button,select').count(), 0);
  await page.locator('.rail-link[aria-label="邮箱账号"]').click();
  await page.getByRole('row').filter({ hasText: 'fixture@example.test' }).getByRole('button', { name: '启动', exact: true }).click();
  await page.waitForFunction(() => window.startedAccount?.id === 7);
  assert.deepEqual(await page.evaluate(() => window.startedAccount), { id: 7, country: 'GB' });
  assert.deepEqual(errors, []);
  console.log('PASS: two devices, independent occupancy and release, ordered receipts, blocked task, unknown occupancy, workbench and account entry points');
} finally {
  await browser?.close();
  await server.close();
}
