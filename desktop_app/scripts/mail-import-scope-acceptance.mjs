import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import pg from 'pg';

const directory = await mkdtemp('D:/CodexData/CodexDownloads/mail-import-scope-');
const database = 'mail_scope_' + randomUUID().replaceAll('-', '');
const connection = { host: '127.0.0.1', port: 45432, user: 'autovinted' };
const admin = new pg.Client({ ...connection, database: 'postgres' });
const db = new pg.Client({ ...connection, database });
let app, page, created = false;
const checks = [];
const scope = () => page.getByRole('radiogroup', { name: '账号导入范围' });
const choose = label => scope().getByText(label, { exact: true }).click();
const stats = () => page.locator('.mail-stats');
const upload = async (name, users, message) => {
  const button = page.getByRole('button', { name: '导入 TXT', exact: true });
  const chooser = page.waitForEvent('filechooser');
  await button.click();
  await (await chooser).setFiles({ name, mimeType: 'text/plain',
    buffer: Buffer.from(users.map(user => user + '@example.invalid----fixture-password----fixture-key').join('\n')) });
  await expect(page.locator('.message-summary').first()).toContainText(message, { timeout: 20000 });
  await expect(button).toBeEnabled();
};
async function open(profile) {
  if (app) await app.close();
  app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir=' + path.join(directory, profile), '.'],
    env: { ...process.env, VITE_DEV_SERVER_URL: '', VINTED_DESKTOP_DATABASE: database,
      VINTED_DESKTOP_DB_PORT: String(connection.port), AUTOVINTED_ACCEPTANCE_MODE: '1' } });
  page = await app.firstWindow();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  await expect(scope().getByRole('radio', { name: '全部' })).toBeChecked();
}
async function jump(id, expectedScope) {
  await page.getByLabel('工作台', { exact: true }).click();
  await page.getByRole('button', { name: '查看邮箱账号 ID ' + id, exact: true }).click();
  await expect(scope().getByRole('radio', { name: expectedScope })).toBeChecked();
  await expect(page.getByRole('textbox', { name: '邮箱账号 ID' })).toHaveValue(id);
  await expect(page.locator('.mail-accounts-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.mail-accounts-table tbody td.mail-id')).toHaveText(id);
}
try {
  await admin.connect();
  await admin.query('CREATE DATABASE ' + database);
  created = true;
  await db.connect();
  await open('A');
  await choose('本机');
  await expect(page.getByText('当前国家暂无本机导入的邮箱账号。')).toBeVisible();
  await upload('A.txt', ['a', 'b'], '新增 2 个邮箱');
  await expect(stats()).toContainText('邮箱总数 2');
  await open('B');
  await upload('renamed.txt', ['a', 'b'], '跳过 2 条重复记录');
  await upload('B.txt', ['b', 'c'], '新增 1 个邮箱');
  await expect(stats()).toContainText('邮箱总数 3');
  await choose('本机');
  await expect(stats()).toContainText('邮箱总数 1');
  await expect(page.locator('.mail-accounts-table tbody tr')).toContainText(['c@example.invalid']);
  checks.push('A and B imported overlapping files. B sees only its newly added account.');

  const ids = Object.fromEntries((await db.query('SELECT id,email FROM email_accounts')).rows.map(row => [row.email.split('@')[0], row.id]));
  const sourceIds = (await db.query('SELECT import_device_id FROM email_imports ORDER BY id')).rows.map(row => row.import_device_id);
  assert.notEqual(sourceIds[0], sourceIds[1]);
  for (const [i, profile] of ['A', 'B'].entries())
    assert.equal(sourceIds[i], (await readFile(path.join(directory, profile, 'device-id'), 'utf8')).trim());
  const legacy = (await db.query("INSERT INTO email_imports(filename,country_code,email_count) VALUES('old.txt','GB',1) RETURNING id")).rows[0];
  const old = (await db.query("INSERT INTO email_accounts(import_id,email,country_code,fields) VALUES($1,'old@example.invalid','GB','{}') RETURNING id", [legacy.id])).rows[0];
  await db.query("INSERT INTO countries VALUES ('IT','意大利') ON CONFLICT DO NOTHING");
  await open('A');
  await expect(stats()).toContainText('邮箱总数 4');
  const source = page.getByRole('combobox', { name: '选择导入文件' });
  await page.getByRole('checkbox', { name: '选择账号 ' + ids.c, exact: true }).check();
  await source.click();
  await page.getByRole('option', { name: /B\.txt/ }).click();
  await choose('本机');
  await expect(stats()).toContainText('邮箱总数 2');
  await expect(stats()).toContainText('导入批次 1');
  await expect(page.locator('.mail-accounts-table tbody tr')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '加入队列' })).toBeDisabled();
  await source.click();
  await expect(page.getByRole('option', { name: /A\.txt/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /B\.txt|old\.txt/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: path.join(directory, 'local-fixture.png') });
  checks.push('Restart retained ownership. Local totals, file options and hidden selections agree.');
  await choose('全部');
  await expect(page.getByRole('checkbox', { name: '选择账号 ' + ids.c, exact: true })).not.toBeChecked();
  await page.evaluate(ids => window.desktop.addToWorkbenchQueue(ids, 'GB'), [ids.a, ids.c, old.id]);
  await choose('本机');
  await jump(ids.a, '本机');
  await jump(ids.c, '全部');
  await jump(ids.a, '全部');
  await choose('本机');
  await jump(old.id, '全部');
  checks.push('Workbench lookup preserved local and all selections, and widened local for remote and unknown imports.');
  // Simulate an account arriving after A's last list read.
  const late = (await db.query(`INSERT INTO email_accounts(import_id,email,country_code,fields)
    SELECT id,'late@example.invalid','GB','{"shop_status":{"value":"未注册"}}' FROM email_imports WHERE filename='A.txt' RETURNING id`)).rows[0];
  await db.query("UPDATE email_imports SET email_count=email_count+1 WHERE filename='A.txt'");
  assert.equal((await page.evaluate(id => window.desktop.addToWorkbenchQueue([id], 'GB'), late.id)).added, 1);
  await choose('本机');
  await jump(late.id, '本机');
  checks.push('A task missing from the cached list was looked up and kept its verified local scope.');
  await page.getByRole('combobox', { name: '国家', exact: true }).click();
  await page.getByRole('option', { name: '意大利', exact: true }).click();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await upload('A.txt', ['a', 'b'], '新增 2 个邮箱');
  await choose('本机');
  await expect(stats()).toContainText('邮箱总数 2');
  await expect(stats()).toContainText('导入批次 1');
  checks.push('The same source imported independently in a second country.');
  await upload('more.txt', Array.from({length: 21}, (_, index) => 'more' + index), '新增 21 个邮箱');
  await expect(stats()).toContainText('邮箱总数 23');
  await page.getByRole('button', {name: '下一页'}).click();
  await expect(page.locator('.pagination')).toContainText('第 2 / 2 页');
  await choose('全部');
  await expect(page.locator('.pagination')).toContainText('第 1 / 2 页');
  checks.push('Changing scope returned a paginated result to page one.');
  await writeFile(path.join(directory, 'result.json'), JSON.stringify({ database, checks }, null, 2));
  console.log('PASS', checks.length, 'scenario groups;', directory);
} finally {
  if (app) await app.close();
  await db.end();
  if (created) await admin.query('DROP DATABASE ' + database);
  await admin.end();
}
