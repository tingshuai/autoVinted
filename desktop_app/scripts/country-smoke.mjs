import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import pg from 'pg';
import { workflowStages, migrateCountries } from '../dist-electron/countries.js';

const name = 'autovinted_country_acceptance_' + process.pid;
const connection = { host: '127.0.0.1', port: 54329, user: 'autovinted' };
const admin = new pg.Pool({ ...connection, database: 'autovinted' });
const database = new pg.Pool({ ...connection, database: name });
const profile = 'D:/CodexData/CodexDownloads/' + name;
let app;
let releaseWorker;
const workerGate = new Promise(resolve => { releaseWorker = resolve; });
const bitBrowser = createServer(async (request, response) => {
  if (request.url !== '/browser/list') {
    response.writeHead(404).end();
    return;
  }
  await workerGate;
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ success: true, data: { list: [] } }));
});
bitBrowser.listen(0, '127.0.0.1');
await once(bitBrowser, 'listening');
async function closeTestApp() {
  if (!app) return;
  const current = app;
  app = undefined;
  const pid = await current.evaluate(() => process.pid).catch(() => null);
  const closed = await Promise.race([
    current.close().then(() => true, () => false),
    new Promise(resolve => setTimeout(() => resolve(false), 4000).unref()),
  ]);
  if (!closed && pid) {
    try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); }
    catch (error) { if (error.status !== 128) throw error; }
  }
}

await admin.query('CREATE DATABASE ' + name);
try {
  await database.query(`
    CREATE TABLE email_imports (id BIGSERIAL PRIMARY KEY, filename TEXT NOT NULL,
      imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), email_count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE email_accounts (id BIGSERIAL PRIMARY KEY, import_id BIGINT REFERENCES email_imports(id),
      email TEXT NOT NULL, UNIQUE(import_id,email));
    INSERT INTO email_imports(filename,email_count) VALUES ('legacy.txt',1);
    INSERT INTO email_accounts(import_id,email) VALUES (1,'legacy@example.invalid');
  `);
  const migration = await database.connect();
  try {
    await migration.query('BEGIN');
    await migrateCountries(migration, { refreshUrl: 'https://legacy.invalid', socks5: 'legacy.invalid:1080' });
    await migration.query('ROLLBACK');
    assert.equal((await migration.query("SELECT to_regclass('countries') AS name")).rows[0].name, null);
    assert.equal((await migration.query('SELECT count(*)::int AS count FROM email_accounts')).rows[0].count, 1);
    await migration.query('BEGIN');
    await migrateCountries(migration, { refreshUrl: 'https://legacy.invalid', socks5: 'legacy.invalid:1080' });
    await migration.query('COMMIT');
  } finally {
    migration.release();
  }
  const launch = () => electron.launch({
    executablePath: electronPath,
    args: ['--user-data-dir=' + profile, '.'],
    cwd: process.cwd(),
    env: { ...process.env, VINTED_DESKTOP_DATABASE: name, VITE_DEV_SERVER_URL: '',
      BITBROWSER_API_URL: 'http://127.0.0.1:' + bitBrowser.address().port },
  });
  app = await launch();
  let page = await app.firstWindow();
  const countries = await page.evaluate(() => window.desktop.listCountries());
  assert.deepEqual(countries, [{ code: 'GB', name: '英国' }]);
  const legacy = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  assert.equal(legacy.emails[0].email, 'legacy@example.invalid');
  assert.equal(legacy.imports[0].filename, 'legacy.txt');
  assert.equal((await page.evaluate(() => window.desktop.getSystemConfig('GB'))).refreshUrl, 'https://legacy.invalid');
  assert.equal((await database.query("SELECT source_contents FROM email_imports WHERE filename='legacy.txt'")).rows[0].source_contents, null);
  await database.query("INSERT INTO countries VALUES ('IT','意大利')");
  await database.query("INSERT INTO country_workflows VALUES ('IT',1,$1)", [JSON.stringify(workflowStages)]);
  await page.reload();
  const selector = page.locator('input[aria-label="国家"]');
  await page.getByText('全部国家统计 · 待接入').waitFor();
  const select = async label => {
    await selector.click();
    await page.getByRole('option', { name: label }).click();
  };
  await select('意大利');
  await page.getByLabel('邮箱账号').click();
  assert.equal(await page.getByRole('cell', { name: 'legacy@example.invalid', exact: true }).count(), 0);
  const contents = Buffer.from('shared@example.invalid\r\n');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'shared.txt', mimeType: 'text/plain', buffer: contents });
  await page.getByRole('cell', { name: 'shared@example.invalid', exact: true }).waitFor();
  await select('英国');
  await page.getByLabel('邮箱账号').click();
  await page.getByRole('cell', { name: 'legacy@example.invalid', exact: true }).waitFor();
  assert.equal(await page.getByRole('cell', { name: 'shared@example.invalid', exact: true }).count(), 0);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'shared.txt', mimeType: 'text/plain', buffer: contents });
  await page.getByRole('cell', { name: 'shared@example.invalid', exact: true }).waitFor();
  await page.evaluate(async () => {
    await window.desktop.setSystemConfig({ refreshUrl: '', socks5: '' }, 'GB');
    await window.desktop.setSystemConfig({ refreshUrl: 'https://italy.invalid', socks5: 'italy.invalid:1080' }, 'IT');
  });
  const imported = (await database.query(`SELECT a.id, i.id AS import_id, i.country_code, i.source_contents
    FROM email_accounts a JOIN email_imports i ON i.id=a.import_id
    WHERE i.filename='shared.txt' ORDER BY i.country_code`)).rows;
  assert.deepEqual(imported.map(row => row.country_code), ['GB', 'IT']);
  assert.ok(imported.every(row => row.source_contents.equals(contents)));
  const gb = imported[0];
  await assert.rejects(database.query("INSERT INTO email_accounts(import_id,email,country_code) VALUES($1,'wrong@example.invalid','IT')", [gb.import_id]), { code: '23503' });
  for (const [method, args] of [
    ['setEmailEnabled', [gb.id, false]], ['setShopStatus', [gb.id, '已注册']],
    ['updateRefreshUrl', [gb.id, 'https://invalid.example']], ['deleteEmailAccount', [gb.id]], ['openBoundWindow', [gb.id]],
    ['start', [[{ row: gb.id }], 1]], ['startRegistration', [{ row: gb.id }]], ['stop', []],
  ]) {
    await assert.rejects(page.evaluate(({ method, args }) => window.desktop[method](...args, 'IT'), { method, args }));
  }
  await assert.rejects(page.evaluate(() => window.desktop.listEmailAccounts('ZZ')));
  await page.getByLabel('工作台').click();
  await page.evaluate(id => window.desktop.start([{ row: id }], 1, 'GB'), gb.id);
  await page.getByRole('button', { name: '停止调度' }).isEnabled().then(assert.ok);
  await select('意大利');
  assert.equal(await page.getByRole('button', { name: '停止调度' }).isEnabled(), false);
  await assert.rejects(page.evaluate(() => window.desktop.stop('IT')));
  releaseWorker();
  let runs;
  for (let attempt = 0; attempt < 50; attempt++) {
    runs = (await database.query('SELECT country_code,version,stage,status FROM country_workflow_runs')).rows;
    if (runs[0]?.status !== 'dispatched') break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.deepEqual(runs, [{ country_code: 'GB', version: 1, stage: 'prepare', status: 'failed' }]);
  assert.equal(await page.getByText(/请先为该邮箱账号配置 IP 刷新链接/).count(), 0);
  await select('英国');
  await page.getByText(/请先为该邮箱账号配置 IP 刷新链接/).waitFor();
  await closeTestApp();
  app = await launch();
  page = await app.firstWindow();
  const restarted = await page.evaluate(async () => ({
    countries: await window.desktop.listCountries(),
    gb: await window.desktop.getSystemConfig('GB'),
    it: await window.desktop.getSystemConfig('IT'),
    emails: await window.desktop.listEmailAccounts('IT'),
  }));
  assert.equal(restarted.countries.length, 2);
  assert.equal(restarted.gb.refreshUrl, '');
  assert.equal(restarted.it.refreshUrl, 'https://italy.invalid');
  assert.equal(restarted.emails.emails[0].email, 'shared@example.invalid');
  const workflows = (await database.query('SELECT country_code,version,stages FROM country_workflows ORDER BY country_code')).rows;
  assert.deepEqual(workflows.map(row => row.country_code), ['GB', 'IT']);
  assert.ok(workflows.every(row => row.version === 1 && row.stages.prepare.length === 8 && row.stages.registration.length === 5));
  console.log('PASS UK/Italy migration rollback, restart persistence, original bytes, country UI, event filtering, and cross-country rejection');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  releaseWorker();
  bitBrowser.closeAllConnections();
  await new Promise(resolve => bitBrowser.close(resolve));
  await closeTestApp();
  await database.end();
  await admin.query('DROP DATABASE ' + name + ' WITH (FORCE)');
  await admin.end();
}

process.exit(process.exitCode ?? 0);
