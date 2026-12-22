import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import pg from 'pg';

const tempDir = 'D:/CodexData/CodexDownloads/autovinted-smoke';
const filename = `email-import-smoke-${Date.now()}.txt`;
const input = path.join(tempDir, filename);
await mkdir(tempDir, { recursive: true });
await writeFile(input, 'smoke-one@example.invalid----mail-pass-one----TOTP-ONE\nsmoke-two@example.invalid----mail-pass-two----TOTP-TWO\n');
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
const app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd(), timeout: 30000 });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: 'AutoVinted' }).waitFor();
  await page.getByLabel('邮箱账号').click();
  const before = await database.query('SELECT coalesce(sum(email_count),0)::int AS count FROM email_imports');
  await page.locator('input[type=file]').first().setInputFiles(input);
  await page.getByRole('cell', { name: 'smoke-one@example.invalid' }).first().waitFor();
  await page.getByRole('cell', { name: 'smoke-two@example.invalid' }).first().waitFor();
  const selector = page.getByRole('combobox', { name: '选择导入文件' });
  await selector.click();
  await page.getByRole('option', { name: '全部' }).first().waitFor();
  await page.getByRole('option', { name: '全部' }).first().click();
  await page.getByText(`${before.rows[0].count + 2} EMAILS`).waitFor();
  await selector.click();
  await page.getByRole('option', { name: `${filename} · 2 个账号` }).first().click();
  await page.getByText('第 1 / 1 页 · 每页 20 条').waitFor();
  const stored = await database.query("SELECT i.id, i.email_count, count(e.id)::int AS stored_count, bool_and(e.fields->'shop_email'->>'label'='店铺邮箱' AND e.fields->'shop_email'->>'value'=e.email AND e.fields->'shop_email_password'->>'value' IS NOT NULL AND e.fields->'two_factor_auth'->>'value' IS NOT NULL) AS structured FROM email_imports i JOIN email_accounts e ON e.import_id=i.id WHERE i.filename=$1 GROUP BY i.id ORDER BY i.id DESC LIMIT 1", [filename]);
  assert.equal(stored.rows[0]?.email_count, 2);
  assert.equal(stored.rows[0]?.stored_count, 2);
  assert.equal(stored.rows[0]?.structured, true);
  await database.query('DELETE FROM email_imports WHERE id=$1', [stored.rows[0].id]);
  console.log('All/files filtering and the per-file structured account records were verified in PostgreSQL.');
} finally {
  await app.close();
  await database.end();
  await rm(input, { force: true });
}
