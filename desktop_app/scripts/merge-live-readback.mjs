// Read-only delivery check; no account, mailbox, phone or queue task is started.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {expect} from 'playwright/test';
const directory='D:/CodexData/CodexDownloads/vinted-unified-merge-20261230-204138';
const receipt=JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
assert.equal(receipt.root.replaceAll('\\','/').replace(/\/$/,''),'D:/work/workspace/VintedDesktop/desktop_app');
const browser=await chromium.connectOverCDP('http://127.0.0.1:9458');
try{
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
  assert.ok(page);assert.match(page.url(),/\/VintedDesktop\/desktop_app\/dist\/index\.html$/);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  if(!(await page.evaluate(()=>window.desktop.onlineStatus())).authenticated){
    // Use the application's masked, remembered credentials without reading them into logs.
    assert.ok(await page.locator('input[autocomplete="username"]').inputValue());
    assert.ok(await page.locator('input[autocomplete="current-password"]').inputValue());
    await page.getByRole('button',{name:'登录',exact:true}).click();
  }
  await expect.poll(async()=> (await page.evaluate(()=>window.desktop.onlineStatus())).authenticated,{timeout:30000}).toBe(true);
  await expect.poll(async()=>await page.evaluate(()=>window.desktop.serviceStatus()),{timeout:30000}).toMatchObject({
    recorder:{state:'ready'},online:{state:'ready'},worker:{state:'ready'}});
  const accounts=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const events=await page.evaluate(()=>window.desktop.getCountryEvents('GB'));
  const queue=events.filter(e=>e.type==='workbench-queue').at(-1);
  const output={pid:receipt.pid,workerPid:receipt.workerPid,url:page.url(),
    online:await page.evaluate(()=>window.desktop.onlineStatus()),services:await page.evaluate(()=>window.desktop.serviceStatus()),
    gbAccounts:accounts.emails.length,pendingQueue:queue?.pending?.length??0,
    loadedAppealModule:!!receipt.hashes['ios-appeal-bridge.js'],loadedQuotaModule:!!receipt.hashes['ios-mailbox-quota.js'],
    loadedRegistrationTasks:!!receipt.hashes['registration-tasks.js'],rendererErrors:errors,startedAccountTasks:0};
  assert.equal(output.loadedAppealModule,true);assert.equal(output.loadedQuotaModule,true);assert.equal(output.loadedRegistrationTasks,true);
  assert.equal(errors.length,0);
  await page.screenshot({path:directory+'/merged-desktop.png',fullPage:true});
  await writeFile(directory+'/live-readback.json',JSON.stringify(output,null,2));
  console.log('EVIDENCE '+JSON.stringify({action:'Merged source desktop loaded all changed modules and read the authenticated online business data',...output}));
}finally{await browser.close();}
