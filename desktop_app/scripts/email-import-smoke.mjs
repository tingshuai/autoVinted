import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import pg from 'pg';

const tempDir = 'D:/CodexData/CodexDownloads/autovinted-smoke';
const input = path.join(tempDir, 'email-import-smoke.txt');
await mkdir(tempDir, { recursive: true });
await writeFile(input, 'smoke-one@example.invalid\nsmoke-two@example.invalid\n');
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
const app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd(), timeout: 30000 });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: 'AutoVinted' }).waitFor();
  await page.getByLabel('邮箱账号').click();
  await page.locator('input[type=file]').setInputFiles(input);
  await page.getByText('smoke-one@example.invalid').waitFor();
  await page.getByText('smoke-two@example.invalid').waitFor();
  const stored = await database.query("SELECT i.id, i.email_count, count(e.id)::int AS stored_count FROM email_imports i JOIN email_accounts e ON e.import_id=i.id WHERE i.filename='email-import-smoke.txt' GROUP BY i.id ORDER BY i.id DESC LIMIT 1");
  assert.equal(stored.rows[0]?.email_count, 2);
  assert.equal(stored.rows[0]?.stored_count, 2);
  await database.query('DELETE FROM email_imports WHERE id=$1', [stored.rows[0].id]);
  console.log('Email file import rendered both addresses and persisted the import and two records in PostgreSQL.');
} finally {
  await app.close();
  await database.end();
  await rm(input, { force: true });
}
