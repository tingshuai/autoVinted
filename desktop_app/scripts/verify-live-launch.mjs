import assert from 'node:assert/strict';
import pg from 'pg';
import { chromium } from 'playwright';
import { BitBrowserApi } from '../dist-electron/adapters.js';
import { readFile } from 'node:fs/promises';
import { paymentProviderFromDisclosure } from '../dist-electron/wallet-provider.js';

const ids = (process.env.VINTED_LIVE_ACCOUNT_IDS ?? '').split(',').map(Number);
assert.ok(ids.length && ids.every(id => Number.isSafeInteger(id) && id > 0), 'Explicit account IDs required');
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
const api = new BitBrowserApi();
try {
  const { rows } = await database.query(`SELECT e.id,e.fields,e.bitbrowser_window_id,e.bitbrowser_window_seq,g.group_id
    FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
    JOIN email_import_groups g ON (g.country_code,g.filename)=(e.country_code,i.filename)
    WHERE e.country_code='GB' AND e.id=ANY($1::bigint[]) ORDER BY e.id`, [ids]);
  assert.equal(rows.length, ids.length);
  assert.equal(new Set(rows.map(row => row.bitbrowser_window_id)).size, rows.length);
  for (const row of rows) {
    const status = row.fields.shop_status.value;
    assert.ok(['已申诉', '待验证手机号'].includes(status));
    assert.ok(row.fields.shop_name.value || row.fields.registration_attempt?.value);
    assert.equal(row.fields.ad_phone_number.value, row.bitbrowser_window_seq);
    const detail = await api.detail(row.bitbrowser_window_id);
    assert.equal(String(detail.groupId), String(row.group_id));
    assert.equal(detail.platform, 'https://www.vinted.co.uk/');
    assert.equal(detail.platformIcon, 'other');
    assert.equal(String(detail.isSynOpen), '0');
    let endpoint;
    try { const opened = await api.open(row.bitbrowser_window_id); endpoint = opened.data.ws ?? opened.data.http; }
    catch {
      const [port, socket] = (await readFile(`D:/bitbrowser-cache/${row.bitbrowser_window_id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
      endpoint = `ws://127.0.0.1:${port}${socket}`;
    }
    const browser = await chromium.connectOverCDP(endpoint);
    try {
      if (status === '待验证手机号') {
        assert.match(row.fields.registration_remark.value, /等待手机验证/);
        assert.ok(!row.fields.shop_verification_phone.value);
        const page = browser.contexts()[0].pages().find(page => page.url().startsWith('https://www.vinted.co.uk/wallet/setup'));
        assert.ok(page, 'Wallet disclosure must remain available');
        assert.equal(paymentProviderFromDisclosure(await page.locator('body').innerText()), row.fields.payment_method.value);
        console.log(JSON.stringify({ account: row.id, number: row.bitbrowser_window_seq, status, emailVerified: true, phoneRequired: true }));
        continue;
      }
      const page = browser.contexts()[0].pages().find(page => /^https:\/\/www\.vinted\.co\.uk\/inbox\//.test(page.url()));
      assert.ok(page, 'Support receipt page must remain available');
      await page.getByText(/^Vinted support$/i).filter({ visible: true }).first().waitFor({ timeout: 10000 });
      await page.getByText(row.fields.appeal_attempt.body, { exact: true }).filter({ visible: true }).waitFor({ timeout: 10000 });
      console.log(JSON.stringify({ account: row.id, number: row.bitbrowser_window_seq, status: row.fields.shop_status.value, receipt: true }));
    } finally { await browser.close(); }
  }
} finally { await database.end(); }
