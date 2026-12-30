import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import pg from 'pg';
import { sortRemarkEntriesNewestFirst } from '../src/remark-order.ts';
const profile = await mkdtemp('D:/CodexData/CodexDownloads/vinted-test-evidence/remark-fixture-');
const databaseName = 'remark_fixture_' + randomUUID().replaceAll('-', '');
const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329), user: 'autovinted' };
const admin = new pg.Pool({ ...connection, database: 'postgres' });
let app, db, created = false;
try {
  await admin.query('CREATE DATABASE ' + databaseName); created = true;
  db = new pg.Pool({ ...connection, database: databaseName });
  app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir=' + profile, '.'], env: {
    ...process.env, VITE_DEV_SERVER_URL: '', VINTED_DESKTOP_DATABASE: databaseName,
    VINTED_DESKTOP_DB_PORT: String(connection.port), AUTOVINTED_ACCEPTANCE_MODE: '1',
  } });
  const page = await app.firstWindow();
  await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  const { rows: [batch] } = await db.query("INSERT INTO email_imports(filename,email_count,country_code) VALUES('remark-fixture.txt',3,'GB') RETURNING id");
  for (let index = 1; index <= 3; index++) {
    const email = `remark-${index}@example.invalid`;
    await db.query('INSERT INTO email_accounts(import_id,email,country_code,fields) VALUES($1,$2,$3,$4)',
      [batch.id, email, 'GB', { shop_email: { value: email }, shop_status: { value: '未注册' },
        registration_remark: { value: `[2026-12-29 16:00:00 UTC] 测试旧记录 ${index}\n多行现场\n[2026-12-30 01:00:00] 测试新记录 ${index}` } }]);
  }
  await page.reload();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  const remarks = page.locator('.mail-remark');
  await remarks.first().waitFor();
  const accounts = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  const expectedRemarks = new Set(accounts.emails.map(account => account.fields?.registration_remark?.value).filter(Boolean).map(sortRemarkEntriesNewestFirst));
  assert.ok([...expectedRemarks].some(value => (value.match(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]/g) ?? []).length > 1), 'Need a fixture with multiple timestamped remarks');
  for (const index of [0, 1, await remarks.count() - 1]) {
    const remark = remarks.nth(index);
    const expected = await remark.textContent();
    assert.ok(expected);
    assert.ok(expectedRemarks.has(expected), 'Account preview must display stored remarks newest first');
    await remark.hover();
    const tooltip = page.getByRole('tooltip');
    await tooltip.waitFor();
    assert.equal((await tooltip.locator('.remark-line').allTextContents()).join('\n'), expected);
    assert.ok(await tooltip.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 13));
    await page.mouse.move(5, 5);
    await tooltip.waitFor({ state: 'hidden' });
  }
  await remarks.first().focus();
  await page.getByRole('tooltip').waitFor();
  assert.equal((await page.getByRole('tooltip').locator('.remark-line').allTextContents()).join('\n'), await remarks.first().textContent());
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
  await page.screenshot({path: profile + '/remark-tooltip.png', fullPage: true});
  console.log('PASS isolated fixture remarks: descending time, full hover text, keyboard focus, minimum 13px, fixed page layout');
} finally {
  await app?.close();
  await db?.end();
  if (created) await admin.query('DROP DATABASE ' + databaseName + ' WITH (FORCE)');
  await admin.end();
}
