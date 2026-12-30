import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { BitBrowserApi, profileUsesSocks5 } from '../dist-electron/adapters.js';
import { openCdpEndpoint } from '../dist-electron/bitbrowser-cdp.js';
import { getNetworkPairs, isCompletePair, networkPairKey, reserveNetworkPair } from '../dist-electron/network-config.js';
import { onlineLoginStore } from '../dist-electron/online-login-store.js';
import { RecorderService } from '../dist-electron/recorder-service.js';
import { registerEmail } from '../dist-electron/registration.js';
import { scenarioScreenshot } from '../dist-electron/registration-evidence.js';
import { RemotePool } from '../dist-electron/remote-db.js';
import { loadVintedHomepage, waitForVintedPage } from '../dist-electron/vinted-page-wait.js';

// Explicit acceptance for the user-reported account only. Production entry code
// runs against its original browser/profile/proxy, but stops BEFORE field fill.
// No Start, registration API, candidate write, IP refresh, or replacement profile.
assert.ok(process.argv.includes('--row=190'), 'Explicit --row=190 is required');
const directory = 'D:/CodexData/CodexDownloads/vinted-test-evidence/registration-navigation-190-2026-12-29/live';
await mkdir(directory, { recursive: true });
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = directory;
const appData = path.join(process.env.APPDATA, 'autovinted');
const endpoint = 'https://43.139.54.101/api/v1';
const site = 'https://www.vinted.co.uk/';
const windowId = '7c221968e8bc44ccba1c33795ef77aa5';
const deviceId = (await readFile(path.join(appData, 'device-id'), 'utf8')).trim();
const moduleHash = createHash('sha256').update(await readFile('dist-electron/registration.js')).digest('hex');
const runId = randomUUID(), token = randomUUID(), boundary = 'Live navigation acceptance stopped before filling registration fields';
const db = new RemotePool(endpoint), api = new BitBrowserApi();
const recorder = new RecorderService({ python: path.resolve('runtime/python/python.exe'), script: path.resolve('../db/local_service.py'),
  database: path.join(appData, 'recorder/evidence.sqlite3') });
let appBrowser, browser, page, lease, seq = 0, posts = 0, saves = 0, started = false;
const steps = [];
const step = async (action, operation, evidence = {}) => {
  const id = randomUUID(), at = new Date().toISOString();
  await recorder.request('POST', '/steps', { id, run_id: runId, seq: ++seq, action, status: 'running', started_at: at,
    metadata_json: { account_row: 190, window_id: windowId, country: 'GB', ...evidence } });
  try {
    const value = await operation();
    const screenshot = page ? await scenarioScreenshot(page, { account_row: 190, run_id: runId, step_id: id, action },
      'live-navigation-' + createHash('sha256').update(new URL(page.url()).pathname).digest('hex').slice(0, 12)) : undefined;
    await recorder.request('PATCH', '/steps/' + id, { status: 'passed', ended_at: new Date().toISOString(), evidence_json: { screenshot } });
    steps.push({ action, status: 'passed', screenshot: screenshot?.screenshot });
    return value;
  } catch (error) {
    const screenshot = page ? await scenarioScreenshot(page, { account_row: 190, run_id: runId, step_id: id, action }, 'live-navigation-failed') : undefined;
    await recorder.request('PATCH', '/steps/' + id, { status: 'failed', ended_at: new Date().toISOString(), error_message: error.message, evidence_json: { screenshot } });
    steps.push({ action, status: 'failed', error: error.message, screenshot: screenshot?.screenshot });
    throw error;
  }
};
const readAccount = async () => (await db.query('SELECT id,fields,bitbrowser_window_id,bitbrowser_window_seq,bitbrowser_device_id FROM email_accounts WHERE country_code=$1 AND id=$2', ['GB', 190])).rows[0];
try {
  const login = await onlineLoginStore(appData, endpoint).read();
  assert.ok(login.remember && login.username && login.password);
  await db.login(login.username, login.password);
  await recorder.checkWritable();
  await recorder.request('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: '注册入口跳转容错真实站点验收（不提交）',
    flow_version: 'registration-navigation-v1', status: 'running', labels_json: ['live-site', 'entry-only', 'no-registration-submit'],
    metadata_json: { account_row: 190, country: 'GB', window_id: windowId, module_hash: moduleHash } });
  started = true;
  appBrowser = await chromium.connectOverCDP('http://127.0.0.1:9457');
  const desktop = appBrowser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('file:'));
  assert.ok(desktop);
  const events = await desktop.evaluate(() => window.desktop.getCountryEvents('GB'));
  assert.ok(!events.some(event => event.type === 'task-state' && event.active), 'Wait for current account tasks to finish');
  assert.ok(!events.some(event => event.type === 'workbench-queue' && (event.status !== 'idle' || event.pending?.length)), 'Workbench must be idle');
  const before = await readAccount();
  assert.equal(before.bitbrowser_device_id, deviceId);
  assert.equal(before.bitbrowser_window_id, windowId);
  assert.equal(before.bitbrowser_window_seq, '3185');
  assert.ok(!before.fields.registration_submitted_at?.value && !before.fields.registration_attempt?.value);
  assert.notEqual(before.fields.registration_confirmed?.value, 'true');
  const profile = await api.detail(windowId);
  const matches = (await getNetworkPairs(db, 'GB')).filter(pair => isCompletePair(pair) && profileUsesSocks5(profile, pair.socks5));
  assert.equal(matches.length, 1, 'Must use the original uniquely matching proxy');
  lease = await step('占用原账号原窗口的同一网络配置，不刷新 IP', () => reserveNetworkPair(db, 'GB', 190, windowId, token, true,
    networkPairKey(matches[0]), undefined, deviceId));
  const socket = await step('打开或复用原绑定窗口并连接 CDP', () => openCdpEndpoint(api, windowId, 'D:/bitbrowser-cache'));
  browser = await chromium.connectOverCDP(socket);
  assert.equal(browser.contexts().length, 1);
  const context = browser.contexts()[0];
  page = context.pages().find(candidate => candidate.url().startsWith(site)) ?? await context.newPage();
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/web/api/auth/email-register') posts++;
  });
  // Defensive backstop in addition to the unexecuted fill/submit boundary.
  const blockRegistration = route => route.abort('blockedbyclient');
  await context.route('**/web/api/auth/email-register**', blockRegistration);
  try {
    await step('加载并核实所属国家的真实首页', () => loadVintedHomepage(page, site, step));
    const result = await registerEmail(page, { country: 'GB', platformUrl: site, email: before.fields.shop_email?.value ?? '' },
      async (action, operation, evidence) => {
        if (action === '填写邮箱注册表单') throw new Error(boundary);
        return step(action, operation, evidence);
      }, async () => { saves++; assert.fail('Live entry acceptance must never save or submit registration'); });
    await step('核实已到空白注册表单且没有填写、提交或业务改写', async () => {
      assert.ok(result.remark.endsWith(boundary), result.remark);
      assert.equal(new URL(page.url()).pathname, '/member/register/email');
      await waitForVintedPage(page, site, async () => {
        const form = page.locator('form').filter({ has: page.locator('input[type="email"],input[name="email"]') });
        if (await form.count() !== 1) return;
        for (const selector of ['input[name="login"],input[name="username"]', 'input[type="email"],input[name="email"]', 'input[type="password"]']) {
          const input = form.locator(selector).filter({ visible: true });
          if (await input.count() !== 1) return;
        }
        return true;
      }, { step });
      assert.equal(await page.locator('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])').evaluateAll(inputs => inputs.every(input => !input.value)), true);
      assert.equal(posts, 0);
      assert.equal(saves, 0);
      assert.deepEqual(await readAccount(), before, 'Original business result, candidates, window and device must remain unchanged');
      const fromApp = await desktop.evaluate(async () => (await window.desktop.listEmailAccounts('GB')).emails.filter(account => String(account.id) === '190')
        .map(account => ({ window: account.bitbrowser_window_id, submitted: account.fields.registration_submitted_at?.value ?? null,
          confirmed: account.fields.registration_confirmed?.value ?? null, status: account.fields.shop_status?.value })));
      assert.deepEqual(fromApp, [{ window: windowId, submitted: null, confirmed: null, status: before.fields.shop_status.value }]);
    });
    await step('保留真实窗口并读回核实网络占用', async () => {
      assert.ok(Number(await api.pids(windowId)) > 0);
      const parked = await db.query('UPDATE desktop_network_windows SET owner_pid=0,keep_open=true WHERE country_code=$1 AND account_id=$2 AND window_id=$3 AND run_token=$4 AND device_id=$5 AND owner_pid=$6 RETURNING owner_pid,keep_open',
        ['GB', 190, windowId, token, deviceId, process.pid]);
      assert.equal(parked.rowCount, 1);
      const { rows } = await db.query('SELECT owner_pid,keep_open FROM desktop_network_windows WHERE country_code=$1 AND account_id=$2 AND window_id=$3 AND run_token=$4 AND device_id=$5',
        ['GB', 190, windowId, token, deviceId]);
      assert.deepEqual(rows, [{ owner_pid: 0, keep_open: true }]);
    });
    const receipt = { runId, observedAt: new Date().toISOString(), account: 190, country: 'GB', windowId, windowSeq: '3185', moduleHash,
      path: new URL(page.url()).pathname, originalProxyPreserved: true, ipRefreshes: 0, registrationSubmissions: posts,
      accountWrites: saves, originalBusinessRecordUnchanged: true, windowKeptOpen: true, steps };
    await writeFile(path.join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
    await recorder.request('PATCH', '/runs/' + runId, { status: 'passed', ended_at: new Date().toISOString(), result_code: 'live_entry_reached_without_submit',
      summary: '原窗口 3185 真实首页→注册入口→邮箱注册表单通过；未填写、未提交，原账号结果保持不变' });
    console.log('EVIDENCE ' + JSON.stringify(receipt));
  } finally { await context.unroute('**/web/api/auth/email-register**', blockRegistration); }
} catch (error) {
  if (started) await recorder.request('PATCH', '/runs/' + runId, { status: 'failed', ended_at: new Date().toISOString(), summary: error.message });
  await writeFile(path.join(directory, 'failure-' + runId + '.json'), JSON.stringify({ runId, observedAt: new Date().toISOString(), moduleHash, error: error.message, steps, registrationSubmissions: posts }, null, 2));
  throw error;
} finally {
  // A test window is kept for inspection. Park its exact lease, never release
  // another task or claim a still-open browser has freed the network resource.
  if (lease) await db.query('UPDATE desktop_network_windows SET owner_pid=0,keep_open=true WHERE country_code=$1 AND account_id=$2 AND window_id=$3 AND run_token=$4 AND device_id=$5 AND owner_pid=$6',
    ['GB', 190, windowId, token, deviceId, process.pid]);
  await browser?.close();
  await appBrowser?.close();
  await recorder.stop();
  await db.end();
}
