import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

// A scratch database and app profile. Never select the normal business database.
const database = 'bit_ios_ui_' + randomUUID().replaceAll('-', '');
const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT || 54329), user: 'autovinted' };
const admin = new pg.Client({ ...connection, database: 'postgres' });
const profile = await mkdtemp(path.join(tmpdir(), 'bit-ios-workbench-'));
const udid = '00000000-0000000000000001';
let created = false;
let app;
let fixture;

async function openDesktop() {
  app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir=' + profile, '.'],
    env: { ...process.env, AUTOVINTED_ACCEPTANCE_MODE: '1', VINTED_DESKTOP_DATABASE: database,
      VINTED_DESKTOP_DB_PORT: String(connection.port), VITE_DEV_SERVER_URL: '', BITBROWSER_API_URL: 'http://127.0.0.1:1' } });
  const page = await app.firstWindow();
  await page.getByRole('button', { name: '比特启动', exact: true }).waitFor();
  await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  return page;
}

try {
  await admin.connect();
  await admin.query('CREATE DATABASE ' + database);
  created = true;
  let page = await openDesktop();
  fixture = new pg.Client({ ...connection, database });
  await fixture.connect();
  const batch = await fixture.query("INSERT INTO email_imports(filename,country_code) VALUES('fixture.txt','GB') RETURNING id");
  const email = 'device-fixture@example.invalid';
  const fields = { shop_email: { value: email }, shop_status: { value: '未注册' } };
  const account = await fixture.query(`INSERT INTO email_accounts
    (import_id,email,country_code,registration_route,ios_device_udid,fields)
    VALUES ($1,$2,'GB','ios',$3,$4) RETURNING id`, [batch.rows[0].id, email, udid, fields]);
  const id = account.rows[0].id;

  // Seeded directly in PostgreSQL while the first renderer was already mounted.
  await page.reload();
  await page.getByRole('button', { name: 'iOS 启动', exact: true }).click();
  await page.getByRole('tab', { name: /iOS 设备/ }).waitFor();
  const snapshot = await page.evaluate(() => window.desktop.getIosDevices());
  assert.ok(['ok', 'unavailable'].includes(snapshot.status));
  assert.ok(Number.isFinite(Date.parse(snapshot.checkedAt)));
  if (snapshot.status === 'ok') {
    assert.equal(new Set(snapshot.devices.map(device => device.udid)).size, snapshot.devices.length);
    console.log('USB enumeration:', snapshot.devices.length, 'connected;', snapshot.devices.map(device => device.osVersion || 'unknown OS').join(', '));
  } else {
    console.log('USB enumeration unavailable:', snapshot.detail);
  }
  await page.getByLabel('邮箱账号', { exact: true }).click();
  const row = page.locator('tbody tr').filter({ hasText: email });
  await row.getByText('iOS', { exact: true }).waitFor();
  await row.getByText(udid, { exact: true }).waitFor();
  assert.equal(await row.getByRole('button', { name: '邮箱注册' }).count(), 0);
  const addition = await page.evaluate(id => window.desktop.addToWorkbenchQueue([id], 'GB'), id);
  assert.equal(addition.added, 0);

  await app.close();
  app = undefined;
  page = await openDesktop();
  const result = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  assert.equal(result.emails.length, 1);
  assert.equal(String(result.emails[0].id), String(id));
  assert.equal(result.emails[0].registration_route, 'ios');
  assert.equal(result.emails[0].ios_device_udid, udid);
  console.log('Electron/IPC/PostgreSQL: route, device identifier, queue exclusion and restart readback passed.');
} finally {
  try {
    if (app) await app.close();
    if (fixture) await fixture.end();
  } finally {
    if (created) await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');
    await admin.end();
  }
}
