import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
const row = Number(process.env.VINTED_LIVE_ACCOUNT_ID);
assert.ok(Number.isSafeInteger(row) && row > 0);
const db = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
let browser, page;
try {
  const { rows: [account] } = await db.query("SELECT bitbrowser_window_id,fields->'shop_status'->>'value' AS status,fields->'payment_method'->>'value' AS provider FROM email_accounts WHERE country_code='GB' AND id=$1", [row]);
  const [port, socket] = (await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
  browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
  const context = browser.contexts()[0];
  const paths = context.pages().filter(page => page.url().startsWith('https://www.vinted.co.uk/')).map(page => new URL(page.url()).pathname);
  page = await context.newPage();
  await page.goto('https://www.vinted.co.uk/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2500);
  const evidence = { row, savedStatus: account.status, provider: account.provider, openPaths: paths, freshPath: new URL(page.url()).pathname, text: (await page.locator('body').innerText()).slice(0, 5000) };
  await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/registration-v4-session.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally { await page?.close(); await browser?.close(); await db.end(); }
