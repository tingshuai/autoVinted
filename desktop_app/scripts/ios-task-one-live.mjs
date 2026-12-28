import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

const database = 'bit_ios_task_one_' + randomUUID().replaceAll('-', '');
const root = 'D:/CodexData/CodexDownloads/bit-ios-task-one';
const profile = await mkdtemp(path.join(root, 'profile-'));
const admin = new pg.Client({ host: '127.0.0.1', port: 54329, database: 'postgres', user: 'autovinted' });
let app;
let created = false;
try {
  await admin.connect();
  await admin.query('CREATE DATABASE ' + database);
  created = true;
  app = await electron.launch({ executablePath: electronPath,
    args: ['--user-data-dir=' + profile, '.'], cwd: process.cwd(),
    env: { ...process.env, VITE_DEV_SERVER_URL: '', VINTED_DESKTOP_DATABASE: database,
      AUTOVINTED_ACCEPTANCE_MODE: '1' } });
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'iOS 启动' }).click();
  const inventory = await page.evaluate(() => window.desktop.getIosDevices());
  const candidates = inventory.devices.filter(device =>
    device.productType === 'iPhone12,1' && device.osVersion === '18.5');
  assert.equal(candidates.length, 1, 'Exactly one connected iPhone 11 with iOS 18.5 is required');
  const udid = candidates[0].udid;
  const button = page.getByRole('button', { name: '执行任务一 · 重装 Vinted' });
  await button.click();
  await page.getByRole('region', { name: '任务一 Recorder 回执' }).waitFor({ timeout: 120000 });
  const deadline = Date.now() + 35 * 60 * 1000;
  let receipt;
  while (Date.now() < deadline) {
    receipt = await page.evaluate(id => window.desktop.readIosTaskOne(id), udid);
    if (receipt && receipt.run.status !== 'running') break;
    await page.waitForTimeout(3000);
  }
  assert.ok(receipt, 'Task one Recorder run was not readable from the workbench');
  console.log(JSON.stringify({ runId: receipt.run.id, status: receipt.run.status,
    steps: receipt.steps.length, failedSteps: receipt.steps.filter(step => step.status === 'failed').length }));
  assert.equal(receipt.run.status, 'passed', receipt.run.summary);
  assert.ok(receipt.steps.length > 5);
  await page.getByText('任务一 · passed').waitFor({ timeout: 10000 });
} finally {
  if (app) await app.close();
  if (created) await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');
  await admin.end();
}
