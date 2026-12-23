import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
try {
 const page = browser.contexts()[0].pages().find(p => !p.url().startsWith('devtools:'));
 await page.waitForFunction(() => !!window.desktop);
 await page.getByLabel('邮箱账号', { exact: true }).click();
 const account = await page.evaluate(async () => (await window.desktop.listEmailAccounts('GB')).emails.find(a => Number(a.id) === 47));
 assert.equal(account.bitbrowser_window_seq, '2251');
 assert.equal(account.fields.shop_status.value, '待验证邮箱');
 assert.equal(account.fields.payment_method.value, 'VintedPay');
 await page.locator('.mail-accounts-table tbody tr').nth(8).getByText('VintedPay', {exact:true}).waitFor();
 const restarted = JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
 for (const file of ['worker.js','wallet-enrichment.js']) assert.equal(restarted.hashes[file],createHash('sha256').update(await readFile(`dist-electron/${file}`)).digest('hex'));
 const evidence = { account:47, window:'2251', status:account.fields.shop_status.value, paymentMethod:account.fields.payment_method.value, productionPid:restarted.pid, hashes:restarted.hashes, verifiedAt:new Date().toISOString() };
 await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/wallet-enrichment-production.json',JSON.stringify(evidence,null,2));
 console.log(JSON.stringify({account:47,window:'2251',status:evidence.status,paymentMethod:evidence.paymentMethod,productionPid:restarted.pid,uiVerified:true,compiledHashesVerified:true}));
} finally { await browser.close(); }
