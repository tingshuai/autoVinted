import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

const database = 'bit_ios_readback_' + randomUUID().replaceAll('-', '');
const admin = new pg.Client({ host: '127.0.0.1', port: 54329, database: 'postgres', user: 'autovinted' });
const profile = await mkdtemp('D:/CodexData/CodexDownloads/bit-ios-task-one/readback-');
let app;
let created = false;
try {
  await admin.connect();
  await admin.query('CREATE DATABASE ' + database);
  created = true;
  app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir=' + profile, '.'],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', VINTED_DESKTOP_DATABASE: database,
      AUTOVINTED_ACCEPTANCE_MODE: '1' }, cwd: process.cwd() });
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'iOS 启动' }).click();
  const inventory = await page.evaluate(() => window.desktop.getIosDevices());
  const device = inventory.devices.find(row => row.productType === 'iPhone12,1' && row.osVersion === '18.5');
  assert.ok(device);
  await page.getByRole('listitem').filter({ hasText: device.udid })
    .getByRole('button', { name: '读取任务一记录' }).click();
  const detail = page.getByRole('region', { name: '任务一 Recorder 回执' });
  await detail.getByText('任务一 · passed').waitFor({ timeout: 15000 });
  const receipt = await page.evaluate(udid => window.desktop.readIosTaskOne(udid), device.udid);
  assert.equal(receipt.run.status, 'passed');
  assert.equal(receipt.steps.length, 33);
  assert.equal(receipt.steps.filter(step => step.status === 'failed').length, 0);
  console.log(JSON.stringify({ readFromWorkbench: true, runId: receipt.run.id, steps: receipt.steps.length }));
} finally {
  if (app) await app.close();
  if (created) await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');
  await admin.end();
}
