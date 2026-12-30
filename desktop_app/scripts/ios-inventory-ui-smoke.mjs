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
      { name: 'iPhone', udid: '00008030-00192D4402D9802E', productType: 'iPhone12,1', osVersion: '18.5', occupied: true },
      { name: 'iPhone', udid: '00008101-000A4D4C116A001E', productType: 'iPhone13,2', osVersion: '16.6', occupied: false },
    ] };
    window.taskFixture = { job: { account_id: 134, phase: 'task-two', status: 'running' },
      runs: { 'task-one': { run: { status: 'passed' }, steps: Array(33).fill({}) } } };
    const subscribers = new Set();
    window.emitFixture = event => {
      const cache = JSON.parse(sessionStorage.getItem('country-events') || '{}');
      const key = event.type === 'account' ? 'account:' + event.account.row : event.type;
      cache[key] = event;
      sessionStorage.setItem('country-events', JSON.stringify(cache));
      for (const listener of subscribers) listener({ ...event, country:'GB' });
    };
    window.desktop = {
      onlineStatus: async () => ({ required: true, authenticated: true }),
      listCountries: async () => [{ code: 'GB', name: '英国' }],
      onImportProgress: () => () => {},
      onEvent: listener => { subscribers.add(listener); return () => subscribers.delete(listener); },
      serviceStatus: async () => ({ worker: { state: 'ready' }, online: { state: 'ready' }, recorder: { state: 'ready' } }),
      listEmailAccounts: async () => ({ imports: [], emails: [{
        id: 7, email: 'fixture@example.test', filename: 'fixture.txt', imported_at: new Date().toISOString(),
        country_code: 'GB', registration_route: 'ios', enabled: true,
        fields: { shop_email: { value: 'fixture@example.test' }, shop_status:{ value:'未注册' } },
      }] }),
      getCountryEvents: async () => Object.values(JSON.parse(sessionStorage.getItem('country-events') || '{}')),
      getNetworkAvailability: async () => ({ total: 0, free: 0, occupiedAccounts: [], blockedAccounts: [], refreshPairs: [] }),
      getUpdateState: async () => ({ currentVersion: '0.1.5', phase: 'current', revision: 0 }),
      getIosDevices: async () => window.inventoryFixture,
      openAppleDownload: async () => { window.appleDownloadOpened = true; },
      enableIosConnection: async () => {
        if (window.connectionFailure) throw new Error('Windows 管理员确认已取消，请重试。');
        window.connectionEnabled = true;
        for (const device of window.inventoryFixture.devices) {
          device.connection = { state: 'ready', detail: '电脑连接通道已就绪' };
        }
      },
      retryIosCleanup: async (udid,id,attempt) => {
        window.cleanupRetried={udid,id,attempt};
        if(window.retryRace)return {state:'running'};
        window.taskFixture.job.network_state='released';
        window.taskFixture.job.cleanup_state='released';
        window.inventoryFixture.devices[0].occupied=false;
        return {state:'released'};
      },
      startIosQueue: async country => { window.queuedCountry = country; return { accepted: true }; },
      startIosAccount: async (id, country) => {
        window.startedAccount = { id, country };
        return { jobId: 'fixture-job' };
      },
      lastIosTaskThree: async udid => udid.endsWith('802E') ? 'fixture-job' : window.previousTask?.job.id,
      readIosTaskThree: async id => id === 'fixture-job' ? window.taskFixture : window.previousTask,
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  const queue = (pending, status) => page.evaluate(([pending, status]) =>
    window.emitFixture({ type:'workbench-queue', pending, status }), [pending,status]);
  const account = (row, status, detail) => page.evaluate(([row,status,detail]) =>
    window.emitFixture({ type:'account', runId:'test-'+row, account:{ row,route:'ios',status,detail } }), [row,status,detail]);
  const rowFor = id => page.locator('.accounts-table tbody tr').filter({
    has:page.getByRole('button', { name:'查看邮箱账号 ID '+id, exact:true }) });
  await queue(['298','299'], 'idle');
  await rowFor(298).getByText('待执行', { exact:true }).waitFor();
  await account(298, '执行中', 'iOS 设备 · 802E');
  await queue(['299'], 'running');
  await rowFor(298).getByText('执行中', { exact:true }).waitFor();
  await rowFor(298).getByText('iOS', { exact:true }).waitFor();
  await rowFor(299).getByText('待执行', { exact:true }).waitFor();
  await page.reload();
  await rowFor(298).getByText('执行中', { exact:true }).waitFor();
  await page.getByLabel('邮箱账号',{exact:true}).click();
  await account(299, '执行中', 'iOS 设备 · 001E');
  await queue([], 'running');
  await account(299, '已完成', '任务通过，网络已释放');
  await account(298, '失败', 'WDA POST /session failed: TimeoutError');
  await queue([], 'idle');
  await page.getByLabel('工作台',{exact:true}).click();
  await rowFor(298).getByText('WDA POST /session failed: TimeoutError').waitFor();
  await rowFor(298).getByText('失败', { exact:true }).waitFor();
  assert.equal(await rowFor(298).getByRole('button',{name:'重试'}).count(),0);
  await rowFor(299).getByText('已完成', { exact:true }).waitFor();
  await page.reload();
  await rowFor(298).getByText('失败', { exact:true }).waitFor();
  await rowFor(299).getByText('已完成', { exact:true }).waitFor();
  await queue(['298'], 'idle');
  await rowFor(298).getByText('待执行', { exact:true }).waitFor();
  assert.equal(await rowFor(298).count(),1);
  await page.getByRole('button', { name: 'iOS 启动', exact: true }).click();
  assert.equal(await page.evaluate(() => window.queuedCountry), 'GB');
  const devices = page.getByRole('tabpanel', { name: 'iOS 设备' });
  await devices.getByText('USB 已连接 2 台').waitFor();
  const active = devices.locator('.ios-device-card').filter({ hasText: 'iPhone 11 · 802E' });
  const idle = devices.locator('.ios-device-card').filter({ hasText: 'iPhone 12 · 001E' });
  await active.getByText('USB 已连接', { exact: true }).waitFor();
  await idle.getByText('USB 已连接', { exact: true }).waitFor();
  await active.getByText('占用', { exact: true }).waitFor();
  await idle.getByText('空闲', { exact: true }).waitFor();
  await active.getByText('当前任务 · 账号 #134').waitFor();
  await active.getByText('1/3 项通过').waitFor();
  await active.getByText('执行中', { exact: true }).waitFor();
  assert.equal(await idle.locator('.ios-device-task').count(), 0);
  await page.evaluate(() => {
    window.previousTask = { job: { id: 'previous-job', account_id: 299, phase: 'finished', status: 'failed',
      detail: '验收测试在注册输入前结束' }, runs: { 'task-one': { run: {}, steps: [] } } };
    Object.assign(window.taskFixture.job, { status: 'passed', phase: 'finished' });
    window.taskFixture.runs['task-three'] = { run: { status: 'passed' }, steps: Array(22).fill({}) };
    window.taskFixture.runs['task-two'] = { run: { status: 'passed' }, steps: Array(10).fill({}) };
  });
  const history = idle.getByRole('region', { name: '上次任务失败' });
  await history.getByText('上次任务失败 · 账号 #299').waitFor();
  await history.getByText('本机无阶段回执').waitFor();
  assert.equal(await history.getByText('0 步', { exact: false }).count(), 0);
  const reason = history.getByText('验收测试在注册输入前结束');
  assert.equal(await reason.isVisible(), false);
  await history.getByText('查看上次任务原因').click();
  await reason.waitFor();
  await history.getByText('查看上次任务原因').click();
  await active.getByText('上次任务已通过 · 账号 #134').waitFor();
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
  await active.getByText('上次任务受阻 · 账号 #134').waitFor();
  await active.getByText('查看上次任务原因').click();
  await active.getByText('设备连接中断', { exact: true }).waitFor();
  await active.getByText('1/3 项通过').waitFor();
  assert.equal(await devices.locator('.ios-device-card button,select').count(), 0);
  await page.evaluate(() => { window.inventoryFixture.devices[1].productType = 'iPhone99,1'; });
  await devices.getByText('iPhone99,1 · 001E').waitFor();
  await page.evaluate(() => { window.inventoryFixture.devices[1].productType = null; });
  await devices.getByText('iPhone · 001E').waitFor();
  const originalInventory = await page.evaluate(() => window.inventoryFixture);
  await page.evaluate(() => {
    window.inventoryFixture = { status: 'unavailable', devices: [], checkedAt: new Date().toISOString(),
      host: { appleService: 'missing', tunnelTask: 'missing' }, detail: '缺少 Apple 设备服务。' };
  });
  await devices.getByRole('button', { name: '重新检测', exact: true }).click();
  await devices.getByText('安装 Apple 设备服务', { exact: true }).waitFor();
  await devices.getByRole('button', { name: '前往 Apple 官方下载' }).click();
  assert.equal(await page.evaluate(() => window.appleDownloadOpened), true);
  if (process.env.IOS_SETUP_SCREENSHOT) await page.screenshot({ path: process.env.IOS_SETUP_SCREENSHOT });
  const sizes = await devices.locator('.ios-setup-notice, .ios-setup-notice strong, .ios-setup-notice p, button').evaluateAll(elements => elements.map(el => parseFloat(getComputedStyle(el).fontSize)));
  assert.ok(sizes.every(size => size >= 13));
  await page.evaluate(() => { window.inventoryFixture.host.appleService = 'unknown'; });
  await devices.getByRole('button', { name: '重新检测', exact: true }).click();
  await devices.getByText('安装 Apple 设备服务', { exact: true }).waitFor({ state: 'hidden' });
  await page.evaluate(original => {
    window.inventoryFixture = original;
    window.inventoryFixture.host = { appleService: 'running', tunnelTask: 'missing' };
    window.inventoryFixture.devices[0].connection = { state: 'setup', detail: '首次使用需要启用 iOS 连接。' };
    window.connectionFailure = true;
  }, originalInventory);
  await devices.getByRole('button', { name: '重新检测', exact: true }).click();
  await devices.getByRole('button', { name: '启用 iOS 连接', exact: true }).click();
  await devices.getByRole('alert').filter({ hasText: 'Windows 管理员确认已取消' }).waitFor();
  await page.evaluate(() => { window.connectionFailure = false; });
  await devices.getByRole('button', { name: '启用 iOS 连接', exact: true }).click();
  await devices.getByRole('button', { name: '启用 iOS 连接', exact: true }).waitFor({ state: 'hidden' });
  await active.getByText('电脑连接通道已就绪').waitFor();
  for (const state of ['failed', 'conflict']) {
    await page.evaluate(state => {
      window.inventoryFixture.host.tunnelTask = state;
      window.inventoryFixture.devices[0].connection = { state: 'setup', detail: '连接服务启动失败，已停止自动重试。' };
      window.connectionEnabled = false;
    }, state);
    await devices.getByRole('button', { name: '重新检测', exact: true }).click();
    await devices.getByText('手机连接异常', { exact: true }).waitFor();
    assert.equal(await devices.getByRole('button', { name: '启用 iOS 连接', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.connectionEnabled), false);
    await devices.getByRole('button', { name: '重新启用连接', exact: true }).click();
    await active.getByText('电脑连接通道已就绪').waitFor();
    await devices.getByText('手机连接异常', { exact: true }).waitFor({ state: 'hidden' });
  }
  await page.locator('.rail-link[aria-label="邮箱账号"]').click();
  await page.getByRole('row').filter({ hasText: 'fixture@example.test' }).getByRole('button', { name: '启动', exact: true }).click();
  await page.getByRole('menuitem', { name:'iOS 启动', exact:true }).click();
  await page.waitForFunction(() => window.startedAccount?.id === 7);
  assert.deepEqual(await page.evaluate(() => window.startedAccount), { id: 7, country: 'GB' });
  await page.evaluate(()=>Object.assign(window.taskFixture.job,{id:'fixture-job',udid:'00008030-00192D4402D9802E',status:'failed',
    network_state:'blocked',cleanup_state:'needs_attention',cleanup_attempts:5}));
  await active.getByText('多次收尾未通过，需要检查手机',{exact:false}).waitFor();
  const retry=active.getByRole('button',{name:'重新核实并收尾',exact:true});
  await page.evaluate(()=>{window.retryRace=true;});
  await retry.click();
  await active.getByText('已在收尾，等待核实结果。',{exact:true}).waitFor();
  await page.evaluate(()=>Object.assign(window.taskFixture.job,{cleanup_state:'running',cleanup_active:true,cleanup_attempts:6}));
  await active.getByText(/正在核实手机代理是否断开/).waitFor();
  assert.equal(await retry.isDisabled(),true);
  await page.evaluate(()=>{window.taskFixture.job.cleanup_active=false;window.retryRace=false;});
  await active.getByText(/上次收尾已中断/).waitFor();
  await retry.click();
  await active.getByText('手机和网络已释放',{exact:true}).waitFor();
  await active.getByText('空闲',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.cleanupRetried),{udid:'00008030-00192D4402D9802E',id:'fixture-job',attempt:6});
  assert.deepEqual(errors, []);
  console.log('PASS: iOS workbench queued, running and terminal rows, interleaved accounts, navigation, reload and requeue; device cards and account entry points');
} finally {
  await browser?.close();
  await server.close();
}
