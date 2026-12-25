import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BitBrowserApi} from '../dist-electron/adapters.js';
import {closeAccountWindow} from '../dist-electron/window-cleanup.js';
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const rows=await page.evaluate(async()=>(await window.desktop.listEmailAccounts('GB')).emails.filter(a=>Number(a.import_id)===42&&Number(a.id)>=98&&Number(a.id)<=116));
const api=new BitBrowserApi();
for(const a of rows){
 const evidence=JSON.parse(await readFile(`D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email/${a.id}-final.json`,'utf8'));
 assert.equal(evidence.windowId,a.bitbrowser_window_id);
 assert.equal(Number(evidence.id),Number(a.id));
 await new Promise(resolve=>setTimeout(resolve,350));
 await closeAccountWindow(api,a.bitbrowser_window_id);
 const saved=await page.evaluate(async id=>(await window.desktop.listEmailAccounts('GB')).emails.find(a=>a.id===id),a.id);
 assert.equal(saved.bitbrowser_window_id,a.bitbrowser_window_id);
 assert.deepEqual(saved.fields,a.fields);
 console.log('EVIDENCE '+JSON.stringify({action:'Release completed test browser while retaining account and profile',id:a.id,window:a.bitbrowser_window_seq,status:saved.fields.shop_status.value}));
}
process.exit();
