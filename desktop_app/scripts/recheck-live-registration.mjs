import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { registerEmail } from '../dist-electron/registration.js';
const row = Number(process.env.VINTED_LIVE_ACCOUNT_ID);
assert.ok(Number.isSafeInteger(row) && row > 0);
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
let browser;
try {
  const { rows: [account] } = await database.query("SELECT fields,bitbrowser_window_id FROM email_accounts WHERE id=$1 AND country_code='GB'", [row]);
  const attempt = account.fields.registration_attempt?.value;
  assert.ok(attempt, 'Only recheck an existing submitted registration');
  const [port, socket] = (await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
  browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
  const page = browser.contexts()[0].pages().find(page => page.url().startsWith('https://www.vinted.co.uk/'));
  assert.ok(page);
  const result = await registerEmail(page, { country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: account.fields.shop_email.value, password: account.fields.shop_email_password.value, attemptedUsername: attempt }, async (name, operation) => { console.log(name); return operation(); }, async () => { throw new Error('Read-only result inspection must not submit'); });
  assert.equal(result.status, '待验证手机号');
  assert.match(result.remark, /等待手机验证/);
  const { rowCount } = await database.query(`UPDATE email_accounts SET fields=fields || $1::jsonb
    WHERE id=$2 AND country_code='GB' AND bitbrowser_window_id=$3 AND fields->'registration_attempt'->>'value'=$4
    AND fields->'shop_status'->>'value' IN ('未知','注册失败','待验证手机号')`, [JSON.stringify({ shop_status: { label: '店铺状态', value: result.status }, registration_remark: { label: '备注', value: result.remark } }), row, account.bitbrowser_window_id, attempt]);
  assert.equal(rowCount, 1);
  console.log(JSON.stringify({ row, status: result.status, remark: result.remark, submittedAgain: false }));
} finally { await browser?.close(); await database.end(); }
