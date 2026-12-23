import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { registrationEligibility } from '../dist-electron/registration-eligibility.js';
const restarted = JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json', 'utf8'));
for (const file of ['registration-eligibility.js', 'shared.js', 'registration-result.js', 'main.js']) {
  assert.equal(restarted.hashes[file], createHash('sha256').update(await readFile(`dist-electron/${file}`)).digest('hex'));
}
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.VINTED_RESTART_DEBUG_PORT || '9337'}`);
const page = browser.contexts()[0].pages().find(page => page.url().startsWith('file:'));
assert.ok(page, 'Restarted production renderer must load local built assets');
await page.getByLabel('邮箱账号', { exact: true }).click();
const data = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
const enabled = [];
for (let index = 0; index < Math.min(20, data.emails.length); index++) {
  const item = data.emails[index];
  const row = page.locator('.mail-accounts-table tbody tr').nth(index);
  const actual = await row.getByRole('button', { name: '邮箱注册', exact: true }).isEnabled();
  assert.equal(actual, registrationEligibility(item.fields) === 'eligible' && !!item.bitbrowser_window_id);
  enabled.push(actual);
}
const db = new pg.Pool({ host: '127.0.0.1', port: 54329, user: 'autovinted', database: 'autovinted' });
try {
  const { rows } = await db.query(`SELECT fields FROM email_accounts WHERE country_code='GB' AND id=47`);
  assert.equal(rows[0].fields.registration_confirmed.value, 'true');
  await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/registration-eligibility-production.json', JSON.stringify({ pid: restarted.pid, verifiedAt: new Date().toISOString(), enabled }, null, 2));
  console.log(`PASS final production PID ${restarted.pid}: ${enabled.length} rendered buttons match unified eligibility after restart`);
} finally { await db.end(); }
// Drop only this test client's transport, leaving the production app running.
process.exit(0);
