import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const events=await page.evaluate(()=>window.desktop.getCountryEvents('GB'));
assert.ok(!events.some(e=>e.type==='queue'&&e.status==='running'),'Do not restart during a task');
await page.evaluate(()=>window.desktop.restartWorker('GB'));
console.log('EVIDENCE '+JSON.stringify({action:'Restart idle production Worker for new window cleanup module'}));
await browser.close();
