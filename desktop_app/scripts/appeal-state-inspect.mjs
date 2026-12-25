import { chromium } from 'playwright';
import { scenarioScreenshot } from '../dist-electron/registration-evidence.js';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9337');
const page = browser.contexts()[0].pages().find(p => p.url().startsWith('file:'));
const state = await page.evaluate(async () => ({ events: await window.desktop.getCountryEvents('GB'), accounts: await window.desktop.listEmailAccounts('GB') }));
const events = state.events.filter(e => ['queue','account','appeal-error'].includes(e.type));
const buttons = await page.locator('.mail-accounts-table tbody tr').evaluateAll(rows => rows.map(row => ({status: row.querySelector('[aria-label$=" 店铺状态"]')?.textContent, buttons: [...row.querySelectorAll('button')].filter(b => ['打开','申诉'].includes(b.textContent)).map(b => ({name:b.textContent,disabled:b.disabled,loading:b.dataset.loading}))})));
console.log('EVIDENCE '+JSON.stringify({action:'Inspect real appeal button and queue state',events,buttons,accounts:state.accounts.emails.filter(a=>Number(a.import_id)===42).map(a=>({id:a.id,status:a.fields.shop_status?.value,window:a.bitbrowser_window_seq,hasAttempt:!!a.fields.appeal_attempt})),...await scenarioScreenshot(page,{action:'Appeal disabled by queue state'},'appeal-queue-disabled')}));
process.exit();
