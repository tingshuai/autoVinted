import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { hostname } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { _electron as electron, chromium } from 'playwright';
import { expect } from 'playwright/test';

const [executable, chrome, manifest, evidenceDirectory, mode] = process.argv.slice(2);
assert.ok(executable && chrome && manifest && evidenceDirectory,
  'Usage: node packaged-recorder-acceptance.mjs AUTOVINTED_EXE CHROMIUM_EXE FIXTURE_MANIFEST EVIDENCE_DIR [--recovery-only]');
assert.ok(!mode || mode === '--recovery-only', 'Unrecognized acceptance mode');
const { base, username, password, users } = JSON.parse(await readFile(manifest, 'utf8'));
const stage = new URL(base);
assert.equal(stage.protocol, 'https:');
assert.match(stage.hostname, /^(127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/);
assert.match(stage.pathname, /^\/recorder-fixture\/[a-f0-9]{48}$/);
assert.deepEqual(users, [{ id: 801, email: 'record-one@example.invalid' }, { id: 802, email: 'record-two@example.invalid' }]);
const profile = path.join(evidenceDirectory, 'profile');
const database = path.join(profile, 'recorder', 'evidence.sqlite3');
const bundledPython = path.join(path.dirname(executable), 'resources', 'python', 'python.exe');
const report = { device: hostname(), fixture: true, startedUtc: new Date().toISOString(), checks: [], status: 'running' };
const reportPath = path.join(evidenceDirectory, mode ? 'recorder-recovery.json' : 'recorder-acceptance.json');
await mkdir(evidenceDirectory, { recursive: true });
async function reportCheck(name, data) {
  report.checks.push({ name, atUtc: new Date().toISOString(), ...data });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`PASS ${name}`);
}

async function control(route, method = 'GET') {
  const response = await fetch(base + route, { method, redirect: 'error', signal: AbortSignal.timeout(5_000) });
  assert.ok(response.ok, `Isolated fixture control ${route}: HTTP ${response.status}`);
  return response.json();
}

function runPython(code) {
  const run = spawnSync(bundledPython, ['-B', '-c', code, database], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
  return run.stdout.trim();
}

async function lockEvidenceDb() {
  const child = spawn(bundledPython, ['-B', '-c', [
    'import sqlite3, sys',
    'db = sqlite3.connect(sys.argv[1], timeout=8)',
    'db.execute("BEGIN IMMEDIATE")',
    'print("locked", flush=True)',
    'sys.stdin.readline()',
    'db.rollback()',
  ].join('\n'), database], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const output = createInterface({ input: child.stdout });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('SQLite write-lock probe timed out')); }, 10_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`SQLite write-lock probe exited (${code})`)); });
    output.once('line', line => {
      clearTimeout(timer);
      line === 'locked' ? resolve() : reject(new Error('SQLite write lock was not confirmed'));
    });
  });
  return async () => {
    if (child.exitCode !== null) return;
    const finished = new Promise(resolve => child.once('exit', resolve));
    child.stdin.end('\n');
    await finished;
  };
}

const socksSockets = new Set();
const socks = createTcpServer(socket => {
  socksSockets.add(socket);
  socket.once('close', () => socksSockets.delete(socket));
  socket.on('error', () => {});
  // A silent local SOCKS fixture exercises the normal unconfirmed-probe path.
  // No connection to a real proxy or Vinted is opened.
});
const groups = [], contexts = new Map(), profiles = new Map(), submitted = [], fixtureErrors = [];
let refreshRequests = 0, peakOpen = 0;

async function openFixture(id) {
  const browserProfile = path.join(evidenceDirectory, id);
  const context = await chromium.launchPersistentContext(browserProfile, {
    executablePath: chrome, headless: true, serviceWorkers: 'block',
    args: ['--remote-debugging-port=0', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
  });
  contexts.set(id, context);
  peakOpen = Math.max(peakOpen, contexts.size);
  let email = '';
  await context.route(/^https?:\/\//, route => route.abort());
  await context.route('https://www.vinted.co.uk/**', async route => {
    const method = route.request().method();
    const routePath = new URL(route.request().url()).pathname;
    let body;
    if (method === 'POST' && routePath === '/submit') {
      email = new URLSearchParams(route.request().postData()).get('email');
      if (!users.some(user => user.email === email) || submitted.includes(email)) {
        fixtureErrors.push('Unexpected or duplicate fixture submission');
        return route.abort();
      }
      submitted.push(email);
      body = '<script>location.replace("/users/verification/phone")</script>';
    } else if (method === 'GET') {
      const pages = {
        '/': '<header><a href="/member/register/select_type">Sign up | Log in</a></header>',
        '/member/register/select_type': '<a data-testid="auth-select-type--register-email" href="/member/register/email">email</a>',
        '/member/register/email': '<form action="/submit" method="post"><input name="login"><input type="email" name="email"><input type="password" name="password" minlength="8"><label for="fixture-terms"><input id="fixture-terms" type="checkbox">I accept terms</label><button>Continue</button></form>',
        '/users/verification/phone': '<h1>Add a phone number to secure your account</h1>',
        '/settings/account': `<h1>Account settings</h1><p>${email}</p><p>Add a phone number</p>`,
        '/inbox': '<h1>Inbox</h1><p>No messages</p>',
        '/wallet/setup': '<p>Your Vinted Balance is managed by VintedPay, a licensed payment service provider.</p>',
      };
      body = pages[routePath];
    }
    if (!body) {
      fixtureErrors.push(`Unexpected fixture URL ${method} ${routePath}`);
      return route.abort();
    }
    return route.fulfill({ contentType: 'text/html', body: `<html lang="en"><title>Vinted | Recorder fixture</title><body>${body}</body></html>` });
  });
  const [port, socket] = (await readFile(path.join(browserProfile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
  assert.match(port, /^\d+$/);
  return { ws: `ws://127.0.0.1:${port}${socket}` };
}

const bit = createHttpServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw || '{}');
    let data;
    switch (req.url) {
      case '/r/recorder-a':
      case '/r/recorder-b':
        refreshRequests++;
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      case '/group/list': data = { list: groups, totalNum: groups.length }; break;
      case '/group/add':
        assert.equal(input.groupName, '[GB] recorder-fixture.txt');
        data = { id: 'recorder-fixture-group', groupName: input.groupName };
        groups.push(data);
        break;
      case '/browser/list': data = { list: [{ id: 'baseline', name: 'VintedDesktop-Profile-001' }, ...profiles.values()] }; break;
      case '/browser/fingerprint/random': data = { webGLManufacturer: 'AMD', webGLRender: 'AMD fixture' }; break;
      case '/browser/update': {
        assert.equal(input.groupId, 'recorder-fixture-group');
        const sequence = profiles.size + 1;
        const id = input.id ?? `recorder-fixture-${sequence}`;
        const next = { ...profiles.get(id), ...input, id, seq: profiles.get(id)?.seq ?? sequence };
        profiles.set(id, next);
        data = { id };
        break;
      }
      case '/browser/detail': data = profiles.get(input.id); break;
      case '/browser/pids/alive': data = Object.fromEntries(input.ids.filter(id => contexts.has(id)).map(id => [id, process.pid])); break;
      case '/browser/open': data = await openFixture(input.id); break;
      case '/browser/close': {
        const context = contexts.get(input.id);
        if (context) { await context.close(); contexts.delete(input.id); }
        data = {};
        break;
      }
      default: throw new Error(`Unexpected BitBrowser fixture API ${req.url}`);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data }));
  } catch (error) {
    fixtureErrors.push(error.message);
    res.statusCode = 500;
    res.end('{}');
  }
});

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return server.address().port;
}

let app, unlock;
async function launch(bitPort) {
  const env = { ...process.env, VITE_DEV_SERVER_URL: '', AUTOVINTED_ONLINE_API_URL: base + '/api/v1',
    BITBROWSER_API_URL: `http://127.0.0.1:${bitPort}`, BITBROWSER_CACHE_DIR: path.join(evidenceDirectory, 'cache-fixture'),
    AUTOVINTED_ACCEPTANCE_MODE: '1' };
  for (const key of ['PYTHON', 'VINTED_TEST_DB', 'VINTED_TEST_DB_URL', 'VINTED_TEST_DB_HOST', 'VINTED_SCENARIO_SCREENSHOT_DIR']) delete env[key];
  app = await electron.launch({ executablePath: executable, args: ['--user-data-dir=' + profile], env, timeout: 35_000 });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  report.version = await app.evaluate(({ app }) => app.getVersion());
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '连接线上数据' }).waitFor({ timeout: 25_000 });
  await page.getByRole('textbox', { name: '账号' }).fill(username);
  await page.getByLabel(/^密码/).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByLabel('邮箱账号', { exact: true }).waitFor({ timeout: 25_000 });
  return page;
}

const status = page => page.evaluate(() => window.desktop.serviceStatus());
const state = () => control('/state');
const screenshot = (page, name) => page.screenshot({ path: path.join(evidenceDirectory, `${name}.png`), timeout: 15_000 });
async function recorderProcessId() {
  const pid = Number(await app.evaluate(() => process.pid));
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const query = `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Where-Object { $_.ExecutablePath -eq $env:AV_FIXTURE_PYTHON -and $_.CommandLine -like '*recorder*local_service.py*' } | Select-Object -ExpandProperty ProcessId`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', query], { encoding: 'utf8', timeout: 10_000, windowsHide: true,
    env: { ...process.env, AV_FIXTURE_PYTHON: path.resolve(bundledPython) } });
  assert.equal(result.status, 0, result.stderr);
  return Number(result.stdout.trim());
}

async function verifyRecovery(page, bitPort, expectedRefreshRequests) {
  const mainPid = await app.evaluate(() => process.pid);
  const firstPid = await recorderProcessId();
  assert.ok(firstPid > 0, 'Managed Recorder must be a direct child of the actual Electron main process');
  process.kill(firstPid);
  await expect.poll(async () => (await status(page)).recorder.state, { timeout: 15_000 }).toBe('ready');
  await expect.poll(async () => {
    const current = await recorderProcessId();
    return current > 0 && current !== firstPid;
  }, { timeout: 15_000 }).toBe(true);
  const resumedPid = await recorderProcessId();
  const localCheck = `import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); print(db.execute('pragma integrity_check').fetchone()[0]); print(db.execute('select count(*) from test_runs').fetchone()[0])`;
  const [integrity, runs] = runPython(localCheck).split(/\r?\n/);
  assert.equal(integrity, 'ok');
  assert.ok(Number(runs) >= 4);
  await reportCheck('Killing the managed Recorder triggered recovery and preserved the local evidence database',
    { mainPid, firstPid, resumedPid, bundledPython: path.resolve(bundledPython), recorderScript: path.join(path.dirname(executable), 'resources', 'recorder', 'local_service.py'), runs: Number(runs) });
  await app.close();
  app = undefined;
  const restarted = await launch(bitPort);
  await expect.poll(async () => (await status(restarted)).recorder.state).toBe('ready');
  const accounts = await restarted.evaluate(async () => (await window.desktop.listEmailAccounts('GB')).emails.map(account => ({
    id: Number(account.id), status: account.fields.shop_status.value, confirmed: account.fields.registration_confirmed.value,
  })).sort((a, b) => a.id - b.id));
  assert.deepEqual(accounts, users.map(({ id }) => ({ id, status: '待验证手机号', confirmed: 'true' })));
  assert.equal(refreshRequests, expectedRefreshRequests);
  await restarted.getByLabel('邮箱账号', { exact: true }).click();
  await screenshot(restarted, '03-online-readback-after-restart');
  await reportCheck('Restarted installed app read both business results from the isolated online PostgreSQL database', { accounts });
}

try {
  const bitPort = await listen(bit);
  const socksPort = await listen(socks);
  const page = await launch(bitPort);
  await expect.poll(async () => {
    const services = await status(page);
    return [services.worker.state, services.online.state, services.recorder.state];
  }, { timeout: 30_000 }).toEqual(['ready', 'ready', 'ready']);
  if (mode === '--recovery-only') {
    const prior = await state();
    assert.deepEqual([prior.leases, prior.refreshes, prior.runs], [0, 2, 2]);
    assert.ok(prior.accounts.every(account => account.status === '待验证手机号' && account.registered === 'true'));
    await verifyRecovery(page, bitPort, 0);
  } else {
    const start = page.getByRole('button', { name: '启动队列', exact: true });
    await page.evaluate(pairs => window.desktop.setNetworkPairs(pairs, 'GB'), ['a', 'b'].map(suffix => ({
      refreshUrl: `http://127.0.0.1:${bitPort}/r/recorder-${suffix}`, socks5: `127.0.0.1:${socksPort}`, intervalMinutes: 1,
    })));
    await page.getByLabel('邮箱账号', { exact: true }).click();
    for (const user of users) await page.getByRole('checkbox', { name: `选择账号 ${user.id}`, exact: true }).check();
    await page.getByRole('button', { name: '加入队列', exact: true }).click();
    await page.getByLabel('工作台', { exact: true }).click();
    await expect(start).toBeEnabled({ timeout: 15_000 });
    const row = id => page.locator('.accounts-table tbody tr').filter({ has: page.getByRole('button', { name: `查看邮箱账号 ID ${id}` }) });

    unlock = await lockEvidenceDb();
    await expect.poll(async () => (await status(page)).recorder.state).toBe('unavailable');
    await start.click();
    await expect(page.locator('#queue-recorder-status[role="alert"]')).toContainText(/Recorder.*写入|无法连接本机 Recorder/);
    const blocked = await state();
    assert.deepEqual([refreshRequests, contexts.size, blocked.leases, blocked.refreshes, blocked.runs], [0, 0, 0, 0, 0]);
    assert.ok(blocked.accounts.every(account => account.window === null && account.status === '未注册'));
    await screenshot(page, '01-recorder-blocked-before-dispatch');
    await reportCheck('Recorder write lock blocked real queue entry before allocation, refresh or window creation', { accounts: users.map(user => user.id) });
    await unlock();
    unlock = undefined;
    await expect.poll(async () => (await status(page)).recorder.state).toBe('ready');
    await control('/arm', 'POST');
    await page.getByRole('combobox', { name: '并发上限' }).click();
    await page.getByRole('option', { name: '2', exact: true }).click();
    await start.click();
    await expect.poll(async () => (await state()).heldAfterCommit, { timeout: 80_000, intervals: [150] }).toBe(true);
    unlock = await lockEvidenceDb();
    await control('/release', 'POST');
    await expect(row(802).locator('.task-outcome').filter({ hasText: /证据\s*保存失败/ })).toBeVisible({ timeout: 25_000 });
    assert.equal((await state()).accounts.find(account => Number(account.id) === 802).status, '待验证手机号');
    const interruptionLines = await readFile(path.join(profile, 'recorder', 'interruptions.jsonl'), 'utf8');
    const interruption = interruptionLines.trim().split(/\r?\n/).map(JSON.parse).find(entry => entry.rows.some(id => Number(id) === 802));
    assert.ok(interruption?.recorderRunId && interruption?.workflowRunId && interruption.at && interruption.version);
    await unlock();
    unlock = undefined;
    await expect.poll(async () => (await state()).accounts.map(account => [account.status, account.registered]), { timeout: 45_000 })
      .toEqual([['待验证手机号', 'true'], ['待验证手机号', 'true']]);
    await expect.poll(async () => (await state()).leases, { timeout: 95_000 }).toBe(0);
    for (const { id } of users) await expect(row(id).locator('.task-outcome').filter({ hasText: /窗口\s*已关闭/ })).toBeVisible({ timeout: 15_000 });
    await expect(row(802).locator('.task-status-badge')).toHaveText('待验证手机号');
    assert.equal(peakOpen, 2);
    assert.equal(contexts.size, 0);
    assert.equal(refreshRequests, 2);
    assert.deepEqual(submitted.sort(), users.map(user => user.email));
    assert.deepEqual(fixtureErrors, []);
    await screenshot(page, '02-business-preserved-with-recording-failure');
    await reportCheck('Both fixture accounts persisted; workbench retained business status and reported evidence and window separately',
      { peakOpen, refreshRequests, simulatedSubmissions: submitted.length, affectedAccount: 802, workflowRunId: interruption.workflowRunId, recorderRunId: interruption.recorderRunId });

    await verifyRecovery(page, bitPort, 2);
  }
  report.status = 'passed';
} catch (error) {
  report.error = error.message;
  report.fixtureErrors = fixtureErrors;
  report.status = 'failed';
  if (app) {
    const page = await app.firstWindow().catch(() => undefined);
    if (page) await screenshot(page, mode ? 'recovery-failure' : 'failure').catch(() => {});
  }
  throw error;
} finally {
  await unlock?.();
  await app?.close().catch(() => {});
  await Promise.allSettled([...contexts.values()].map(context => context.close()));
  for (const socket of socksSockets) socket.destroy();
  socks.close();
  bit.closeAllConnections();
  bit.close();
  report.finishedUtc = new Date().toISOString();
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}
