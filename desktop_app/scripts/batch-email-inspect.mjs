import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readFile,mkdir} from 'node:fs/promises';
import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';
const id=Number(process.argv[2]); assert.ok(id>=98 && id<=117);
const app=await chromium.connectOverCDP('http://127.0.0.1:9337');
const ui=app.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const a=await ui.evaluate(async id=>(await window.desktop.listEmailAccounts('GB')).emails.find(a=>Number(a.id)===id),id);
const [port,socket]=(await readFile(`D:/bitbrowser-cache/${a.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
await mkdir('D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email',{recursive:true});
for(const p of browser.contexts()[0].pages()) {
 if(!p.url().startsWith('https://www.vinted.co.uk/'))continue;
 const data={id,email:a.email,status:a.fields.shop_status?.value,remark:a.fields.registration_remark?.value,path:new URL(p.url()).pathname,body:(await p.locator('body').innerText()).slice(0,10000),headerTests:await p.locator('header [data-testid]').evaluateAll(es=>es.map(e=>({tag:e.tagName,testId:e.getAttribute('data-testid'),visible:!!(e.offsetWidth||e.offsetHeight)}))),inputs:await p.locator('input').evaluateAll(es=>es.map(e=>({name:e.name,type:e.type,visible:!!(e.offsetWidth||e.offsetHeight)})))};
 console.log('EVIDENCE '+JSON.stringify({action:'Inspect bound page without submitting',...data}));
 if(process.argv.includes('--screenshot')) console.log('EVIDENCE '+JSON.stringify({action:'Capture complete scenario screenshot or reuse existing',id,...await scenarioScreenshot(p,{account_row:id,action:'live-diagnosis'})}));
}
process.exit();
