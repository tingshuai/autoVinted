// Observe the already running acceptance app; never starts/stops phone jobs.
import {readFile,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const [profile,destination]=process.argv.slice(2);
const port=(await readFile(profile+'/DevToolsActivePort','utf8')).split(/\r?\n/)[0];
const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
try{
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
  assert.ok(page);
  const tab=page.getByRole('tab',{name:/^iOS 设备/});
  if(!await tab.count())await page.getByRole('button',{name:/^(?:展开)?消息栏$/}).click();
  await tab.click();
  const inventory=page.getByRole('region',{name:'本机 iOS 设备'});
  await inventory.waitFor();
  await page.waitForTimeout(3500);
  const text=await inventory.innerText();
  assert.match(text,/802E/);assert.match(text,/001E/);
  await inventory.screenshot({path:destination+'.png'});
  await writeFile(destination+'.json',JSON.stringify({capturedAt:new Date().toISOString(),text},null,2));
  console.log(JSON.stringify({captured:true,destination,text}));
}finally{await browser.close();}
