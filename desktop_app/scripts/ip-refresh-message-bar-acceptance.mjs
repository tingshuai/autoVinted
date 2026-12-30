import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import electronPath from 'electron';
import pg from 'pg';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';

const evidenceRoot = 'D:/CodexData/CodexDownloads/vinted-test-evidence';
await mkdir(evidenceRoot, { recursive: true });
const profile = await mkdtemp(path.join(evidenceRoot, 'refresh-message-bar-fixture-'));
const databaseName = 'desktop_refresh_message_fixture_' + randomUUID().slice(0, 8);
const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329), user: 'autovinted' };
const admin = new pg.Pool({ ...connection, database: 'postgres' });
const database = new pg.Pool({ ...connection, database: databaseName });
const requests = [];
const pending = new Map();
function respond(response, body, status = 200, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}
const service = createServer((request, response) => {
  request.resume();
  requests.push(request.url);
  if (request.url.startsWith('/r/')) pending.set(request.url, response);
  else if (request.url === '/browser/list') respond(response, { success: true, data: [{ id: 'fixture-baseline', name: 'VintedDesktop-Profile-001' }] });
  else if (request.url === '/group/list') respond(response, { success: true, data: {
    list: [{ id: 'fixture-group', groupName: '[GB] refresh-source.txt' }], totalNum: 1,
  } });
  else respond(response, { success: false }, 404);
});
await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
const port = service.address().port;
const origin = `http://127.0.0.1:${port}`;
const evidence = (action, fields) => console.log('EVIDENCE ' + JSON.stringify({ action, fixture: true, country: 'GB', ...fields }));
const hashes = Object.fromEntries(await Promise.all(['dist-electron/main.js', 'dist/index.html'].map(async file =>
  [file, createHash('sha256').update(await readFile(file)).digest('hex')])));
const check = expect.configure({ timeout: 15000 });
let app, page, created = false;

try {
  await admin.query(`CREATE DATABASE ${databaseName}`);
  created = true;
  const launch = () => electron.launch({ executablePath: electronPath, args: [`--user-data-dir=${profile}`, '.'], env: {
    ...process.env, VITE_DEV_SERVER_URL: '', VINTED_DESKTOP_DATABASE: databaseName,
    VINTED_DESKTOP_DB_PORT: String(connection.port), BITBROWSER_API_URL: origin,
    VINTED_SCENARIO_SCREENSHOT_DIR: path.join(profile, 'fixture-screenshots'),
  } });
  app = await launch();
  page = await app.firstWindow();
  await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  await database.query("INSERT INTO countries(code,name) VALUES('IT','意大利') ON CONFLICT DO NOTHING");
  const { rows: [batch] } = await database.query("INSERT INTO email_imports(filename,email_count,country_code) VALUES('refresh-source.txt',2,'GB') RETURNING id");
  for (const row of [1, 2]) {
    const email = `refresh-${row}@example.invalid`;
    await database.query('INSERT INTO email_accounts(id,import_id,email,country_code,fields) VALUES($1,$2,$3,$4,$5)',
      [row, batch.id, email, 'GB', { shop_email: { value: email }, shop_status: { value: '未注册' } }]);
  }
  await page.reload();
  await page.getByRole('heading', { name: '账号任务' }).waitFor();
  const pairs = [
    { refreshUrl: '', socks5: '', intervalMinutes: 5 },
    { refreshUrl: `${origin}/r/retry`, socks5: '127.0.0.1:1', intervalMinutes: 1 },
    { refreshUrl: `${origin}/r/failure`, socks5: '127.0.0.1:2', intervalMinutes: 1 },
  ];
  await page.evaluate(pairs => window.desktop.setNetworkPairs(pairs, 'GB'), pairs);
  const queue = page.getByRole('button', { name: '比特启动' });
  const refreshTab = page.getByRole('tab', { name: /^刷新 IP/ });
  const importTab = page.getByRole('tab', { name: /^导入邮箱/ });
  const refreshPanel = page.getByRole('tabpanel', { name: /^刷新 IP/ });
  const entries = refreshPanel.locator('article');
  const first = refreshPanel.locator('article[data-pair-row="2"] button');
  const second = refreshPanel.locator('article[data-pair-row="3"] button');
  const expand = page.getByRole('button', { name: '展开消息栏' });
  await expand.click();
  await check(refreshTab).toHaveAttribute('aria-selected', 'true');
  const tabs = page.getByRole('tablist', { name: '消息类型' }).getByRole('tab');
  await check(tabs).toHaveCount(3);
  for (const tab of await tabs.all()) {
    const offset = await tab.evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button.querySelector('.mantine-Tabs-tabLabel'));
      const label = range.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      return (label.left + label.right - bounds.left - bounds.right) / 2;
    });
    assert.ok(Math.abs(offset) <= 1, `Tab label is off-center by ${offset}px`);
  }
  await check(entries).toHaveCount(2);
  await check(first).toContainText('空闲');
  await check(second).toContainText('空闲');
  await check(entries.first()).toContainText('配置对 2');
  await importTab.click();
  await check(queue).toBeEnabled();
  await queue.click();
  await check.poll(() => pending.size).toBe(2);
  await check(refreshTab.getByRole('img', { name: '2 项正在执行' })).toBeVisible();
  await check(importTab).toHaveAttribute('aria-selected', 'true');

  await refreshTab.click();
  await check(first.locator('.refresh-entry-line .refresh-occupancy')).toHaveText('占用');
  await check(first.locator('.refresh-entry-meta .refresh-result')).toHaveText('刷新中');
  await check(first).toContainText('账号行 1');
  await check(second).toContainText('刷新中');
  await check(second).toContainText('账号行 2');
  const running = await page.evaluate(async () => (await window.desktop.getCountryEvents('GB')).filter(event => event.type === 'ip-refresh'));
  assert.equal(running.length, 2);
  assert.equal(new Set(running.map(event => event.runId)).size, 2);
  await first.click();
  const detailsId = await first.getAttribute('aria-controls');
  const details = page.locator(`[id="${detailsId}"]`);
  respond(pending.get('/r/retry'), { status: 'cooldown' }, 429, { 'Retry-After': '4' });
  pending.delete('/r/retry');
  await check(first).toContainText('等待冷却');
  await check(first).toContainText(/后可再次更换/);
  const cooldownScreenshot = path.join(profile, 'cooldown-and-running.png');
  await page.screenshot({ path: cooldownScreenshot });
  evidence('Concurrent refreshes stay separate during cooldown and while the import tab is selected', {
    runs: running.map(({ id, runId, row, pairRow }) => ({ id, runId, row, pairRow })), screenshot: cooldownScreenshot, hashes,
  });

  await importTab.click();
  respond(pending.get('/r/failure'), { status: 'error' }, 500);
  pending.delete('/r/failure');
  await check(refreshTab.getByRole('img', { name: '1 项正在执行' })).toBeVisible();
  await check(refreshTab.getByRole('img', { name: '有异常记录' })).toBeVisible();
  await check(importTab).toHaveAttribute('aria-selected', 'true');
  await check.poll(() => pending.has('/r/retry')).toBe(true);
  await refreshTab.click();
  await check(first).toContainText('刷新中');
  await check(first).toHaveAttribute('aria-expanded', 'true');
  await check(refreshPanel.locator('article').first()).toContainText('配置对 2');
  respond(pending.get('/r/retry'), { status: 'ok' });
  pending.delete('/r/retry');
  await check(first.locator('.refresh-entry-meta .refresh-result')).toHaveText('刷新成功');
  await check(details).toContainText('响应未提供刷新前后的 IP');
  await check(second.locator('.refresh-entry-meta .refresh-result')).toHaveText('刷新失败');
  await second.click();
  await check(refreshPanel.getByText(/HTTP 刷新服务不可达/)).toBeVisible();
  await check(refreshPanel.locator('article')).toHaveCount(2);
  await check(refreshTab.getByRole('img', { name: /项正在执行/ })).toHaveCount(0);
  await check(first.locator('.refresh-entry-line .refresh-occupancy')).toHaveText('空闲');
  await check(second.locator('.refresh-entry-line .refresh-occupancy')).toHaveText('空闲');
  const completed = await page.evaluate(async () => (await window.desktop.getCountryEvents('GB')).filter(event => event.type === 'ip-refresh'));
  assert.deepEqual(completed.map(event => event.id).sort(), running.map(event => event.id).sort());
  assert.deepEqual(requests.filter(route => route.startsWith('/r/')).sort(), ['/r/failure', '/r/retry', '/r/retry']);
  assert.ok(requests.every(route => route === '/browser/list' || route === '/group/list' || route.startsWith('/r/')));
  const finalScreenshot = path.join(profile, 'refresh-results.png');
  await page.screenshot({ path: finalScreenshot });
  evidence('Retry retains the same record, success and failure persist, and the inactive tab shows the red dot', {
    runs: completed.map(({ id, runId, row, pairRow, status }) => ({ id, runId, row, pairRow, phase: status.phase })), screenshot: finalScreenshot,
  });

  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'refresh-duplicate.txt', mimeType: 'text/plain',
    buffer: Buffer.from('refresh-1@example.invalid----fixture-password----fixture-2fa\n') });
  await check(refreshTab).toHaveAttribute('aria-selected', 'true');
  await importTab.click();
  await check(page.getByText(/新增 0 个邮箱，跳过 1 条重复记录/)).toBeVisible();
  await refreshTab.click();
  await page.getByRole('button', { name: '收起消息栏' }).click();
  await expand.click();
  await check(first).toBeVisible();
  await page.getByRole('button', { name: '停靠到底部' }).click();
  await check(refreshPanel).toBeVisible();
  await page.getByRole('button', { name: '停靠到左侧' }).click();
  await check(second).toBeVisible();
  await page.getByRole('button', { name: '停靠到右侧' }).click();
  const countries = page.getByRole('combobox', { name: '国家', exact: true });
  await countries.click();
  await page.getByRole('option', { name: '意大利' }).click();
  await check(refreshPanel.getByText('暂无已配置的刷新链接')).toBeVisible();
  await page.evaluate(pair => window.desktop.setNetworkPairs([pair], 'IT'), { ...pairs[1], refreshUrl: `${origin}/r/italy` });
  await check(entries).toHaveCount(1);
  await check(entries.first()).toContainText('空闲');
  await check(refreshTab.getByRole('img', { name: '有异常记录' })).toHaveCount(0);
  await countries.click();
  await page.getByRole('option', { name: '英国' }).click();
  await check(entries).toHaveCount(2);
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.getByRole('button', { name: '展开消息栏' }).click();
  await check(page.getByRole('tab', { name: /^刷新 IP/ })).toHaveAttribute('aria-selected', 'true');
  const restored = page.getByRole('tabpanel', { name: /^刷新 IP/ }).locator('article');
  await check(restored).toHaveCount(2);
  await check(restored.first()).toContainText('刷新成功');
  await check(restored.nth(1)).toContainText('刷新失败');
  await page.evaluate(pairs => window.desktop.setNetworkPairs([pairs[2], pairs[1]], 'GB'), pairs);
  await check(restored.first()).toHaveAttribute('data-pair-row', '2');
  await check(restored.first()).toContainText('刷新成功');
  await page.evaluate(pair => window.desktop.setNetworkPairs([pair], 'GB'), pairs[2]);
  await check(restored).toHaveCount(1);
  await check(restored.first()).toContainText('刷新失败');
  evidence('Country switching, desktop restart, reordering and deletion restore only the saved pairs and their latest results', {
    accounts: [1, 2], separateCountry: 'IT', windowCreated: false,
  });
} catch (error) {
  const screenshot = path.join(profile, 'acceptance-failure.png');
  if (page) await page.screenshot({ path: screenshot }).catch(() => {});
  evidence('Acceptance stopped', { error: error.message, routes: requests, screenshot, hashes });
  throw error;
} finally {
  for (const response of pending.values()) response.destroy();
  await app?.close();
  await database.end();
  if (created) await admin.query(`DROP DATABASE ${databaseName}`);
  await admin.end();
  await new Promise(resolve => service.close(resolve));
}
