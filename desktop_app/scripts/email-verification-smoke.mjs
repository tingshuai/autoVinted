import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { verifyRegistrationEmail, authenticatorCode } from '../dist-electron/email-verification.js';
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
 await app.firstWindow();
 const opened=app.waitForEvent('window');
 await app.evaluate(({BrowserWindow})=>{const win=new BrowserWindow({show:false});void win.loadURL('about:blank');});
 const page=await opened;
 assert.equal(authenticatorCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',59000),'287082');
 let scenario='valid', submissions=0;
 const mailOpened=app.waitForEvent('window');
 await app.evaluate(({BrowserWindow})=>{const win=new BrowserWindow({show:false});void win.loadURL('about:blank');});
 const mailbox=await mailOpened;
 await page.context().route('https://**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.hostname==='outlook.live.com'){
   const stamp=scenario==='stale'?new Date(Date.now()-3600000):new Date();
   const sender=scenario==='sender'?'attacker@example.invalid':'no-reply@vinted.co.uk';
   const email=scenario==='mailbox'?'other@example.invalid':'fixture@outlook.com';
   return route.fulfill({contentType:'text/html',body:`<p>${email}</p><button onclick="document.querySelector('#message').hidden=false">Verify your email</button><section id="message" hidden><p>${sender}</p><time datetime="${stamp.toISOString()}"></time><div role="document">Use this code to verify your email address on Vinted: 123456</div></section>`});
  }
  if(url.hostname==='www.vinted.co.uk'){
   if(url.pathname==='/users/verification/phone'){submissions++;return route.fulfill({contentType:'text/html',body:'<h1>Add phone number</h1>'});}
   return route.fulfill({contentType:'text/html',body:'<p>fixture@outlook.com</p><input><button onclick="location.href=\'/users/verification/phone\'">Verify</button>'});
  }
  return route.abort();
 });
 const run=()=>verifyRegistrationEmail(page,{email:'fixture@outlook.com',mailPassword:'fixture-only',platformUrl:'https://www.vinted.co.uk/',timeoutMs:2500},async(_name,operation)=>operation());
 await mailbox.goto('https://outlook.live.com/mail/0/');
 await page.goto('https://www.vinted.co.uk/users/verification/email');
 await run(); assert.equal(submissions,1);assert.equal(new URL(page.url()).pathname,'/users/verification/phone');
 for(const failure of ['stale','sender','mailbox']){
  scenario=failure;await mailbox.reload();await page.goto('https://www.vinted.co.uk/users/verification/email');
  if(failure==='mailbox') await page.locator('p').evaluate(el=>el.textContent='other@example.invalid');
  await assert.rejects(run);assert.equal(submissions,1,'Invalid mailbox/message must never submit a code');
 }
 console.log('PASS email verification valid, stale, sender, mailbox and single submission');
}finally{await app.close();}
