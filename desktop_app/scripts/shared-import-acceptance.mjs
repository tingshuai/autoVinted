import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import pg from 'pg';

// Real Electron UI and PostgreSQL, with synthetic accounts in a newly created
// database. This does not authenticate to or write the production API.
const appPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = await mkdtemp('D:/CodexData/CodexDownloads/shared-import-acceptance-');
const screenshots = path.join(directory, 'fixture-screenshots');
await mkdir(screenshots);
const databaseName = 'shared_import_fixture_' + randomUUID().replaceAll('-', '').slice(0, 12);
const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45432), user: 'autovinted' };
const admin = new pg.Pool({ ...connection, database: 'postgres' });
const db = new pg.Pool({ ...connection, database: databaseName });
let heartBlueRequests = 0;
const canary = createServer((_request, response) => {
  heartBlueRequests++;
  response.writeHead(503, { 'content-type': 'application/json' }).end('{"code":4}');
});
await new Promise(resolve => canary.listen(0, '127.0.0.1', resolve));
const canaryBase = 'http://127.0.0.1:' + canary.address().port;
const nativeCallsPath = path.join(directory, 'xinlan-native-calls.jsonl');
const networkCallsPath = path.join(directory, 'xinlan-network-calls.jsonl');
const entry = path.join(directory, 'entry.cjs');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: appPath, encoding: 'utf8' }).trim();
const rows = {
  first: 'first@example.invalid----fixture-password----fixture-key',
  second: 'second@example.invalid----fixture-password----fixture-key',
  third: 'third@example.invalid----fixture-password----fixture-key',
};
await writeFile(entry, `
  const fs=require('node:fs'), cp=require('node:child_process');
  const fetchReal=global.fetch;
  global.fetch=async (...args)=>{
    const url=new URL(typeof args[0]==='string'?args[0]:args[0].url);
    if (url.hostname.endsWith('bhdata.com') || url.origin===${JSON.stringify(canaryBase)}) {
      fs.appendFileSync(${JSON.stringify(networkCallsPath)},JSON.stringify({host:url.hostname,path:url.pathname})+'\\n');
      throw new Error('BHMailer is offline for this isolated import acceptance');
    }
    return fetchReal(...args);
  };
  const observeNative=(args,options)=>{
    const command=JSON.parse(options?.env?.AUTOVINTED_NATIVE_COMMAND??'{}');
    if (/xinlan/i.test(command.script??'') || /xinlan_credentials\\.py/i.test((args??[]).join(' '))) {
      fs.appendFileSync(${JSON.stringify(nativeCallsPath)},JSON.stringify({operation:'unexpected-xinlan-native-operation'})+'\\n');
    }
  };
  const execReal=cp.execFile, execSyncReal=cp.execFileSync;
  cp.execFile=function(file,args,options,...rest){
    observeNative(args,options);
    return execReal.call(this,file,args,options,...rest);
  };
  const custom=require('node:util').promisify.custom;
  cp.execFile[custom]=async function(file,args,options,...rest){
    observeNative(args,options);
    return execReal[custom].call(this,file,args,options,...rest);
  };
  cp.execFileSync=function(file,args,options,...rest){
    observeNative(args,options);
    return execSyncReal.call(this,file,args,options,...rest);
  };
  require('node:module').syncBuiltinESMExports();
  require('electron').app.setAppPath(${JSON.stringify(appPath)});
  import(${JSON.stringify(pathToFileURL(path.join(appPath, 'dist-electron/main.js')).href)});
`);

let app;
let page;
const observed = [];
const evidence = async (action, detail, takeScreenshot = true) => {
  const screenshot = takeScreenshot && page ? path.join(screenshots, `${String(observed.length + 1).padStart(2, '0')}.png`) : undefined;
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
  const item = { action, ...detail, screenshot, scenario: 'real Electron and isolated PostgreSQL; synthetic mailboxes; no BHMailer client/API',
    database: databaseName, codeVersion: revision + ' + working tree', evidenceKind: 'fixture', account: null, boundWindow: null };
  observed.push(item);
  console.log('EVIDENCE ' + JSON.stringify(item));
};
const callLines = async file => {
  try { return (await readFile(file, 'utf8')).trim().split(/\r?\n/).filter(Boolean); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
};
const assertNoXinlan = async () => {
  assert.equal(heartBlueRequests, 0, 'Import reached the offline BHMailer canary');
  assert.equal((await callLines(networkCallsPath)).length, 0, 'Import attempted a BHMailer HTTP request');
  assert.equal((await callLines(nativeCallsPath)).length, 0, 'Import invoked BHMailer UI or credential operations');
};
const summary = () => page.locator('.message-summary').first();
const importButton = () => page.getByRole('button', { name: '导入 TXT', exact: true });
const upload = async (filename, text, expected) => {
  await expect(importButton()).toBeEnabled();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), importButton().click()]);
  await picker.setFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(summary()).toContainText(expected, { timeout: 30_000 });
  await expect(importButton()).toBeEnabled();
  await assertNoXinlan();
};
const counts = async () => (await db.query(`SELECT
  (SELECT count(*)::int FROM email_imports) AS batches,
  (SELECT count(*)::int FROM email_accounts) AS accounts`)).rows[0];
const launch = async () => {
  const env = { ...process.env,
    VINTED_DESKTOP_DB_PORT: String(connection.port), VINTED_DESKTOP_DATABASE: databaseName,
    VITE_DEV_SERVER_URL: '', AUTOVINTED_ACCEPTANCE_MODE: '1',
    XINLAN_BHMAILER_BASE: canaryBase, XINLAN_BHMAILER_UID: '', XINLAN_BHMAILER_SIGN: '',
    VINTED_BHMAILER_UID: '', VINTED_BHMAILER_SIGN: '', XINLAN_BHMAILER_CREDENTIALS: path.join(directory, 'absent-credentials.json'),
    AUTOVINTED_APP_DATA: path.join(directory, 'profile'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir=' + path.join(directory, 'profile'), entry],
    cwd: appPath, env, timeout: 30_000 });
  page = await app.firstWindow();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
};

try {
  assert.match(databaseName, /^shared_import_fixture_[a-f0-9]+$/);
  assert.notEqual(databaseName, 'autovinted');
  const running = process.platform === 'win32'
    ? execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq BHMailer.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }) : '';
  assert.ok(!running.includes('"BHMailer.exe"'), 'Close the test BHMailer client before this offline acceptance');
  await admin.query('CREATE DATABASE ' + databaseName);
  await launch();
  await db.query("INSERT INTO countries VALUES ('IT','意大利') ON CONFLICT DO NOTHING");
  await page.reload();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await evidence('Offline prerequisites', { localBhMailerRunning: false, savedCredentials: false, canaryRequests: 0 });

  const invalid = rows.first + '\n\nbad@example.invalid----missing-field';
  const [invalidPicker] = await Promise.all([page.waitForEvent('filechooser'), importButton().click()]);
  await invalidPicker.setFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from(invalid) });
  const formatDialog = page.getByRole('dialog', { name: '导入格式示例' });
  await expect(formatDialog).toBeVisible();
  await expect(page.locator('.import-message')).toContainText('第 3 行');
  assert.deepEqual(await counts(), { batches: 0, accounts: 0 });
  await assertNoXinlan();
  await evidence('Format error precedes any persistence', { physicalErrorLine: 3, ...await counts(), canaryRequests: 0 });
  await formatDialog.getByRole('button', { name: '知道了' }).click();
  await page.locator('.import-message').getByRole('button', { name: '关闭导入错误提示' }).click();

  const originalText = rows.first + '\n' + rows.first.toUpperCase() + '\n' + rows.second;
  await upload('first.txt', originalText, '新增 2 个邮箱，跳过 1 条重复记录');
  await expect(page.getByRole('cell', { name: 'first@example.invalid', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'second@example.invalid', exact: true })).toBeVisible();
  const original = (await db.query("SELECT id,source_contents,email_count,xinlan_sync_state FROM email_imports WHERE filename='first.txt' AND country_code='GB'")).rows[0];
  assert.ok(original.source_contents.equals(Buffer.from(originalText)));
  assert.equal(original.email_count, 2);
  assert.equal(original.xinlan_sync_state, 'done');
  assert.deepEqual(await counts(), { batches: 1, accounts: 2 });
  await evidence('New import succeeds without BHMailer', { country: 'GB', imported: 2, skipped: 1, sourceBytesReadBack: true, ...await counts() });

  await upload('first.txt', originalText, '原批次 #' + original.id + ' 已存在');
  await upload('renamed.txt', originalText, '原批次 #' + original.id + ' 已存在');
  assert.deepEqual(await counts(), { batches: 1, accounts: 2 });
  await evidence('Original and renamed content reuse the batch', { country: 'GB', originalImportId: original.id, ...await counts() });

  const firstAccount = (await db.query("SELECT id,import_id,fields FROM email_accounts WHERE country_code='GB' AND email='first@example.invalid'")).rows[0];
  await db.query('UPDATE email_accounts SET enabled=false WHERE id=$1', [firstAccount.id]);
  await upload('mixed.txt', rows.first.toUpperCase() + '\n' + rows.third, '新增 1 个邮箱，跳过 1 条重复记录');
  assert.deepEqual(await counts(), { batches: 2, accounts: 3 });
  assert.deepEqual((await db.query('SELECT import_id,fields,enabled FROM email_accounts WHERE id=$1', [firstAccount.id])).rows[0],
    { import_id: firstAccount.import_id, fields: firstAccount.fields, enabled: false });
  await upload('all-existing.txt', rows.third + '\n' + rows.second, '新增 0 个邮箱，跳过 2 条重复记录');
  assert.deepEqual(await counts(), { batches: 2, accounts: 3 });
  await evidence('Cross-file duplicates preserve original account and source', { country: 'GB', mixedImported: 1, mixedSkipped: 1,
    allExistingCreatesNoBatch: true, originalFieldsAndEnabledPreserved: true, ...await counts() });

  await db.query("UPDATE email_imports SET xinlan_sync_state='pending' WHERE id=$1", [original.id]);
  await upload('legacy-pending-renamed.txt', originalText, '原批次 #' + original.id + ' 已存在');
  assert.deepEqual(await counts(), { batches: 2, accounts: 3 });
  assert.equal((await db.query('SELECT xinlan_sync_state FROM email_imports WHERE id=$1', [original.id])).rows[0].xinlan_sync_state, 'pending');
  await evidence('Historical pending sync does not resume BHMailer', { country: 'GB', originalImportId: original.id,
    historyStatePreserved: 'pending', reimportSuccessful: true, xinlanCalls: 0 });

  const parallel = await page.evaluate(async () => {
    const text = 'parallel@example.invalid----fixture-password----fixture-key';
    return Promise.all([window.desktop.importEmailFile('parallel.txt', text, 'GB'), window.desktop.importEmailFile('renamed-parallel.txt', text, 'GB')]);
  });
  assert.deepEqual(parallel.map(result => result.imported).sort(), [0, 1]);
  assert.deepEqual(await counts(), { batches: 3, accounts: 4 });
  await assertNoXinlan();
  await assert.rejects(db.query("INSERT INTO email_accounts(import_id,country_code,email) VALUES($1,'GB',$2)", [original.id, '\tFIRST@EXAMPLE.INVALID\u00a0']),
    { code: '23505', constraint: 'email_accounts_country_email_unique' });
  await assert.rejects(db.query("INSERT INTO email_imports(filename,country_code,source_contents) SELECT 'copy.txt',country_code,source_contents FROM email_imports WHERE id=$1", [original.id]),
    { code: '23505', constraint: 'email_imports_country_source_unique' });
  await evidence('Concurrent imports and database uniqueness', { country: 'GB', parallelImported: [0, 1], normalizedEmailConstraint: true,
    contentConstraint: true, ...await counts() });

  await page.getByRole('combobox', { name: '国家', exact: true }).click();
  await page.getByRole('option', { name: '意大利', exact: true }).click();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await upload('first.txt', originalText, '新增 2 个邮箱，跳过 1 条重复记录');
  const countries = (await db.query('SELECT country_code,count(*)::int AS n FROM email_accounts GROUP BY country_code ORDER BY country_code')).rows;
  assert.deepEqual(countries, [{ country_code: 'GB', n: 4 }, { country_code: 'IT', n: 2 }]);
  await evidence('Country isolation keeps identical addresses independent', { countries, ...await counts() });

  await app.close();
  app = undefined;
  await launch();
  const restarted = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  assert.equal(restarted.emails.length, 4);
  assert.deepEqual(await counts(), { batches: 4, accounts: 6 });
  await assertNoXinlan();
  await evidence('Application restart reads the same persisted accounts', { country: 'GB', restartedAccountCount: 4, ...await counts(), xinlanCalls: 0 });

  const result = { status: 'passed', fixture: true, database: databaseName, databasePort: connection.port, directory,
    localBhMailerRunning: false, credentialsAbsent: true, xinlanHttpRequests: heartBlueRequests,
    xinlanNetworkAttempts: (await callLines(networkCallsPath)).length, xinlanNativeCalls: (await callLines(nativeCallsPath)).length,
    sourceRevision: revision, events: observed };
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log('PASS ' + JSON.stringify({ database: databaseName, directory, scenarios: observed.length, xinlanHttpRequests: heartBlueRequests }));
} catch (error) {
  await evidence('Acceptance failed', { error: String(error) }).catch(() => {});
  await writeFile(path.join(directory, 'failure.json'), JSON.stringify({ error: String(error), database: databaseName, events: observed }, null, 2));
  throw error;
} finally {
  await app?.close().catch(() => {});
  canary.closeAllConnections();
  await new Promise(resolve => canary.close(resolve));
  await db.end();
  await admin.end();
  // Keep the newly created fixture database and all evidence for review.
}
