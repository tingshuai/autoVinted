import { chromium } from 'playwright';
import pg from 'pg';
import { readFile, writeFile } from 'node:fs/promises';
import { BitBrowserApi } from '../dist-electron/adapters.js';
const row = Number(process.env.VINTED_LIVE_ACCOUNT_ID);
if (!Number.isSafeInteger(row) || row < 1) throw new Error('Explicit account required');
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
let browser;
try {
  const { rows: [account] } = await database.query("SELECT bitbrowser_window_id FROM email_accounts WHERE country_code='GB' AND id=$1", [row]);
  if (!account?.bitbrowser_window_id) throw new Error('No bound window');
  const [port, socket] = (await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
  if (!/^\d+$/.test(port) || !socket.startsWith('/devtools/browser/')) throw new Error('No verified local CDP endpoint');
  const endpoint = `ws://127.0.0.1:${port}${socket}`;
  browser = await chromium.connectOverCDP(endpoint);
  for (const page of browser.contexts()[0].pages()) {
    if (!page.url().startsWith('https://www.vinted.co.uk/')) continue;
    const evidence = { tabs: browser.contexts()[0].pages().map(tab => ({url: tab.url().split('?')[0]})), controls: await page.locator('header button, header a, [data-testid*=user], [data-testid*=profile]').evaluateAll(items => items.map(item=>({testid:item.getAttribute('data-testid'),aria:item.getAttribute('aria-label'),text:item.textContent,href:item.getAttribute('href')}))), path: new URL(page.url()).pathname, text: (await page.locator('body').innerText()).slice(0, 16000), links: await page.locator('a:visible').evaluateAll(items => items.map(item => ({ text: item.textContent, href: new URL(item.href).pathname }))) };
    await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/launch-appeal-page.json', JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence));
    await page.screenshot({ path: 'D:/CodexData/CodexDownloads/vinted-test-evidence/launch-appeal-error.png' });
  }
} finally { await browser?.close(); await database.end(); }
