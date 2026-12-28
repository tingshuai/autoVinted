import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

// Synthetic inventory only. This exercises the renderer with no access to a device or an account.
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.inventoryFixture = {
      status: 'ok', checkedAt: '2026-01-01T00:00:00Z',
      devices: ['phone-a', 'phone-b'].map((name, index) => ({
        name, udid: String(index).repeat(40), osVersion: index ? null : '18.5', productType: null,
      })),
    };
    window.desktop = {
      onlineStatus: async () => ({ required: true, authenticated: true }),
      listCountries: async () => [{ code: 'GB', name: '英国' }],
      onImportProgress: () => () => {}, onEvent: () => () => {},
      serviceStatus: async () => ({ worker: { state: 'ready' }, online: { state: 'ready' }, recorder: { state: 'ready' } }),
      listEmailAccounts: async () => ({ imports: [], emails: [] }), getCountryEvents: async () => [],
      getNetworkAvailability: async () => ({ total: 0, free: 0, occupiedAccounts: [], blockedAccounts: [], refreshPairs: [] }),
      getUpdateState: async () => ({ currentVersion: '0.1.5', phase: 'current', revision: 0 }),
      getIosDevices: async () => {
        if (window.inventoryFixture === null) throw new Error('Fixture IPC error');
        return window.inventoryFixture;
      },
      inspectIosDevice: async udid => {
        const device = window.inventoryFixture.devices.find(item => item.udid === udid);
        window.selectedUsbDevice = udid;
        await new Promise(resolve => { window.finishInspection = resolve; });
        window.lastInspection = {
          ...device, id: 'fixture-run-1234', status: 'passed', detail: 'USB 设备已确认。',
          checkedAt: '2026-01-01T12:00:00Z',
        };
        return window.lastInspection;
      },
      readLastIosInspection: async () => {
        if (window.recorderFailure) throw new Error('Recorder 连接中断');
        return window.lastInspection ?? null;
      },
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('button', { name: 'iOS 启动', exact: true }).click();
  const devices = page.getByRole('tabpanel', { name: 'iOS 设备' });
  await devices.getByText('USB 已连接 2 台').waitFor();
  assert.equal(await devices.getByRole('listitem').count(), 2);
  assert.equal(await devices.getByText('系统版本未读出').count(), 1);
  for (const width of [1100, 1460]) {
    await page.setViewportSize({ width, height: 740 });
    assert.equal(await devices.evaluate(element => element.scrollWidth <= element.clientWidth), true);
    assert.equal(await page.locator('.workbench-header').evaluate(element => Array.from(element.querySelectorAll('button'))
      .every(button => button.getBoundingClientRect().right <= element.getBoundingClientRect().right + 1)), true);
  }
  const readLast = devices.getByRole('button', { name: '读取最近核验' });
  await readLast.click();
  await devices.getByText('Recorder 暂无 USB 核验记录。').waitFor();
  const actions = devices.getByRole('button', { name: '核验 USB 连接' });
  await actions.nth(1).click();
  await devices.getByRole('button', { name: '正在核验…' }).waitFor();
  assert.equal(await actions.first().isDisabled(), true);
  assert.equal(await readLast.isDisabled(), true);
  assert.equal(await page.evaluate(() => window.selectedUsbDevice), '1'.repeat(40));
  await page.evaluate(() => window.finishInspection());
  const receipt = devices.getByRole('region', { name: 'USB 核验回执' });
  await receipt.getByText('fixture-run-1234', { exact: true }).waitFor();
  await receipt.getByText('phone-b', { exact: true }).waitFor();
  await readLast.click();
  await receipt.getByText('1'.repeat(40), { exact: true }).waitFor();
  await page.evaluate(() => { window.recorderFailure = true; });
  await readLast.click();
  await devices.getByRole('alert').filter({ hasText: 'Recorder 连接中断' }).waitFor();
  assert.equal(await receipt.count(), 0);
  await page.getByRole('button', { name: '收起消息栏' }).click();
  await page.evaluate(() => { window.inventoryFixture = null; });
  await page.getByText(/iOS 设备状态未知 · iOS 启动/).waitFor();
  await page.getByRole('button', { name: 'iOS 启动', exact: true }).click();
  await devices.getByText('无法读取本机 iOS 设备列表。').waitFor();
  assert.equal(await devices.getByRole('listitem').count(), 0);
  await page.evaluate(() => { window.inventoryFixture = { status: 'ok', devices: [], checkedAt: new Date().toISOString() }; });
  await devices.getByText('USB 已连接 0 台').waitFor();
  assert.equal(await devices.getByText('无法读取本机 iOS 设备列表。').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: multiple devices, targeted USB inspection, busy guards, persisted receipt selection, Recorder error, collapsed refresh, failed inventory, empty recovery.');
} finally {
  await browser?.close();
  await server.close();
}
