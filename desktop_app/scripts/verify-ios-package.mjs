import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { onlineLoginStore } from '../dist-electron/online-login-store.js';
import { RecorderService } from '../dist-electron/recorder-service.js';
import runtime from './python-runtime.cjs';

const executable = process.env.AUTOVINTED_PACKAGED_EXE;
const output = process.env.AUTOVINTED_EVIDENCE_DIR;
assert.ok(executable && output, 'Set AUTOVINTED_PACKAGED_EXE and AUTOVINTED_EVIDENCE_DIR');
const base = path.dirname(executable);
const resources = path.join(base, 'resources');
const iosTools = path.join(resources, 'ios-tools');
execFileSync(path.join(iosTools, 'node.exe'), [path.resolve('scripts/packaged-xcuitest.cjs'), iosTools],
  { windowsHide: true, env: { ...process.env, APPIUM_HOME: path.join(iosTools, 'appium-home') } });
await fs.mkdir(output, { recursive: true });
const asar = createRequire(import.meta.url)('@electron/asar');
const { patchWindowsTunnel } = createRequire(import.meta.url)('./ios-windows-tunnel.cjs');
const archive = path.join(resources, 'app.asar');
const expected = JSON.parse(await fs.readFile('package.json', 'utf8')).version;
assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, expected);
let modules = 0;
for (const file of await fs.readdir('dist-electron')) {
  if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
  assert.deepEqual(asar.extractFile(archive, 'dist-electron/' + file), await fs.readFile(path.join('dist-electron', file)));
  modules++;
}
assert.equal(await runtime.digest(path.join(resources, 'python')), (await fs.readFile(runtime.receipt, 'utf8')).trim());
const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
assert.equal(await hash(path.join(resources, 'ios-tools', 'ios.exe')),
  await hash(process.env.AUTOVINTED_GO_IOS || 'D:/CodexData/CodexDownloads/go-ios-1.3.2/bin/ios.exe'));
for (const [source, target] of [
  ['scripts/ios-connection.ps1', 'ios-connection.ps1'],
  ['scripts/ios-apple-usb.ps1', 'ios-apple-usb.ps1'],
  ['scripts/ios-connection-host.py', 'ios-connection-host.py'],
  ['scripts/start-remotexpc.mjs', 'ios-tools/start-remotexpc.mjs'],
  ['scripts/go-ios.LICENSE', 'ios-tools/go-ios.LICENSE'],
]) assert.equal(await hash(source), await hash(path.join(resources, target)));
execFileSync(path.join(resources, 'ios-tools', 'node.exe'), [path.join(resources, 'ios-tools', 'start-remotexpc.mjs'), '--check-tools'], { windowsHide: true });
const windowsBackend = await fs.readFile(path.join(resources, 'ios-tools', 'appium-home', 'node_modules', 'appium-xcuitest-driver',
  'node_modules', 'appium-ios-tuntap', 'lib', 'src', 'platform', 'windows.js'), 'utf8');
assert.equal(patchWindowsTunnel(windowsBackend), windowsBackend);
assert.ok(windowsBackend.includes('// AutoVinted: process-owned point-to-point TUN only'));

const recorder = new RecorderService({ python: path.join(resources, 'python', 'python.exe'),
  database: path.join(output, 'acceptance.sqlite3'), script: path.join(resources, 'recorder', 'local_service.py') });
await recorder.checkWritable();
const runId = randomUUID();
const run = { id: runId, project: 'AutoVinted-bit-ios', flow_name: 'iOS 安装包连接组件验收',
  flow_version: expected, status: 'running', started_at: new Date().toISOString() };
await recorder.request('POST', '/runs', run);
let app;
try {
  const check = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(resources, 'ios-connection.ps1'), '-Action', 'Check'], { encoding: 'utf8', windowsHide: true }));
  assert.equal(check.appleService, 'running');
  const saved = await onlineLoginStore(path.join(process.env.APPDATA, 'autovinted'), 'https://43.139.54.101/api/v1').read();
  assert.ok(saved.username && saved.password, 'Saved authorized login is unavailable');
  app = await electron.launch({ executablePath: executable, args: ['--user-data-dir=' + path.join(output, 'profile')],
    env: { ...process.env, AUTOVINTED_ACCEPTANCE_MODE: '1', VITE_DEV_SERVER_URL: '', VINTED_DESKTOP_DATABASE: '', VINTED_TEST_DB_URL: '' } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('input[autocomplete="username"]').fill(saved.username);
  await page.locator('input[autocomplete="current-password"]').fill(saved.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '系统配置', exact: true }).waitFor({ timeout: 25000 });
  const accounts = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  const inventory = await page.evaluate(() => window.desktop.getIosDevices());
  assert.equal(inventory.status, 'ok');
  assert.equal(inventory.host.appleService, 'running');
  if (await page.getByRole('button', { name: '展开消息栏', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '展开消息栏', exact: true }).click();
  }
  await page.getByRole('tab', { name: 'iOS 设备', exact: true }).click();
  await page.getByRole('button', { name: '重新检测', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.ios-connection-actions button')]
    .some(button => !button.disabled && !button.hasAttribute('data-loading')));
  const inspections = [];
  for (const device of inventory.devices) {
    const receipt = await page.evaluate(udid => window.desktop.inspectIosDevice(udid), device.udid);
    assert.equal(receipt.status, 'passed');
    inspections.push(receipt.id);
  }
  await page.screenshot({ path: path.join(output, 'packaged-ios-connection.png') });
  const version = await app.evaluate(({ app }) => ({ version: app.getVersion(), packaged: app.isPackaged }));
  assert.equal(version.version, expected);
  const health = await page.evaluate(() => window.desktop.serviceStatus());
  assert.equal(health.recorder.state, 'ready');
  assert.equal(health.online.state, 'ready');
  assert.deepEqual(errors, []);
  const result = { ...version, modules, gbAccounts: accounts.emails.length, inventory, inspections, health, runId };
  await fs.writeFile(path.join(output, 'package-result.json'), JSON.stringify(result, null, 2));
  await recorder.request('POST', '/steps', { id: randomUUID(), run_id: runId, seq: 1, action: '安装包实际启动及 USB 读回',
    status: 'passed', started_at: run.started_at, ended_at: new Date().toISOString(), evidence_json: result });
  await recorder.request('PATCH', '/runs/' + runId, { status: 'passed', ended_at: new Date().toISOString(), summary: '包内文件一致，线上登录和 USB 读回通过' });
  assert.equal((await recorder.request('GET', '/runs/' + runId)).status, 'passed');
  console.log(JSON.stringify(result));
} catch (error) {
  await recorder.request('PATCH', '/runs/' + runId, { status: 'failed', ended_at: new Date().toISOString(), summary: error.message });
  throw error;
} finally {
  await app?.close();
  await recorder.stop();
}
