import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { registerEmail } from '../dist-electron/registration.js';
import { appealAccount } from '../dist-electron/appeal.js';
import { collectWalletPaymentProvider } from '../dist-electron/wallet-provider.js';
const row = Number(process.env.VINTED_LIVE_ACCOUNT_ID);
assert.ok(Number.isSafeInteger(row) && row > 0);
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
let browser;
try {
  const { rows: [account] } = await database.query("SELECT fields,bitbrowser_window_id FROM email_accounts WHERE id=$1 AND country_code='GB'", [row]);
  assert.ok(account.fields.registration_attempt?.value);
  const [port, socket] = (await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
  browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
  const pages = browser.contexts()[0].pages();
  const mailbox = pages.find(page => page.url().startsWith('https://outlook.live.com/mail/'));
  const page = pages.find(page => page.url().startsWith('https://www.vinted.co.uk/'));
  assert.ok(mailbox && page);
  const mail = await mailbox.locator('body').innerText();
  assert.ok(mail.includes(account.fields.shop_email.value) && mail.includes('no-reply@vinted.co.uk'));
  const codes = [...mail.matchAll(/Use this code to verify your email address on Vinted:\s*(\d{6})\b/g)];
  assert.equal(codes.length, 1, 'Require a unique verification code in the selected official email');
  if (new URL(page.url()).pathname === '/users/verification/email') {
    if (process.env.VINTED_VERIFICATION_SUBMITTED !== '1') {
      assert.ok((await page.locator('body').innerText()).includes(account.fields.shop_email.value));
      const input = page.locator('input:visible').filter({ visible: true });
      assert.equal(await input.count(), 1, 'Require one visible verification input');
      await input.fill(codes[0][1]);
      assert.equal(await input.inputValue(), codes[0][1]);
      await page.getByRole('button', { name: /^Verify$/i }).click({ timeout: 10000 });
    }
    await page.waitForURL(url => url.pathname !== '/users/verification/email', { timeout: 20000, waitUntil: 'domcontentloaded' });
  }
  const step = async (name, operation) => { console.log(name); return operation(); };
  const result = await registerEmail(page, { country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: account.fields.shop_email.value, password: account.fields.shop_email_password.value, attemptedUsername: account.fields.registration_attempt.value }, step, async () => { throw new Error('Existing registration must not submit again'); });
  assert.ok(['正常', '已封禁', '待验证手机号'].includes(result.status), result.remark);
  const update = { shop_status: { label: '店铺状态', value: result.status }, shop_name: { label: '店铺名', value: account.fields.registration_attempt.value }, registration_remark: { label: '备注', value: result.remark } };
  if (result.status === '待验证手机号') update.payment_method = { label: '支付方式', value: await collectWalletPaymentProvider(page, 'https://www.vinted.co.uk/') };
  const write = await database.query("UPDATE email_accounts SET fields=fields || $1::jsonb WHERE country_code='GB' AND id=$2 AND bitbrowser_window_id=$3 AND fields->'registration_attempt'->>'value'=$4", [JSON.stringify(update), row, account.bitbrowser_window_id, account.fields.registration_attempt.value]);
  assert.equal(write.rowCount, 1);
  if (result.status === '已封禁') {
    await appealAccount(page, 'https://www.vinted.co.uk/', 'GB', step, undefined, async (attempt, confirmed) => {
      const update = confirmed ? { shop_status: { label: '店铺状态', value: '已申诉' } } : { appeal_attempt: attempt };
      const saved = await database.query("UPDATE email_accounts SET fields=fields || $1::jsonb WHERE country_code='GB' AND id=$2 AND bitbrowser_window_id=$3 AND fields->'shop_status'->>'value'='已封禁' AND (CASE WHEN $4 THEN fields->'appeal_attempt'=$5::jsonb ELSE fields->'appeal_attempt' IS NULL END)", [JSON.stringify(update), row, account.bitbrowser_window_id, confirmed, JSON.stringify(attempt)]);
      assert.equal(saved.rowCount, 1);
    });
  }
  console.log(JSON.stringify({ row, emailVerified: true, status: result.status === '已封禁' ? '已申诉' : result.status, registrationResubmitted: false }));
} finally { await browser?.close(); await database.end(); }
