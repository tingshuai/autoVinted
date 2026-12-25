import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright';
import electronPath from 'electron';
import {mkdtemp} from 'node:fs/promises';
import {appealAccount,englishAppeals} from '../dist-electron/appeal.js';
const profile=await mkdtemp('D:/CodexData/CodexDownloads/appeal-receipt-fixture-');
process.env.VINTED_SCENARIO_SCREENSHOT_DIR=profile+'/screenshots';
const app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+profile,'scripts/browser-fixture.cjs']});
try {
 const page=await app.firstWindow();
 const attempt={decision:'/inbox/ban',body:englishAppeals[0],template:1};
 let posts=0,writes=[];
 await page.route('**/*',async route=>{
  if(route.request().method()==='POST')posts++;
  await route.fulfill({contentType:'text/html; charset=utf-8',body:`<html lang="en"><h1>Vinted support</h1><p>${attempt.body}</p><p>This is an automated response.</p><p>Our team is working on your request. Please allow up to 5 days for us to reply.</p><p>You don’t need to create another ticket for this issue in the meantime.</p><p>Team Vinted</p></html>`});
 });
 await page.goto('https://www.vinted.co.uk/inbox/support');
 await appealAccount(page,'https://www.vinted.co.uk/','GB',async(name,fn)=>fn(),attempt,async(saved,confirmed)=>writes.push({saved,confirmed}));
 assert.equal(posts,0);assert.deepEqual(writes,[{saved:attempt,confirmed:true}]);
 console.log('EVIDENCE '+JSON.stringify({action:'Recover observed delayed-support acknowledgement with matching saved body',posts,confirmed:true,fixture:true}));
}finally{await app.close();}
