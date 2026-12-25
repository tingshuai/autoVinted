// Explicit account 47 acceptance: request + read only. Does not fill/submit verification.
import assert from 'node:assert/strict';
import pg from 'pg';
import { chromium } from 'playwright';
import { readFile,writeFile } from 'node:fs/promises';
import { requestVintedEmailCode } from '../dist-electron/email-verification.js';
import { XinlanMailbox } from '../dist-electron/adapters.js';
const evidenceDir='D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-code';
const emit=(action,data)=>console.log('EVIDENCE '+JSON.stringify({action,...data}));
const db=new pg.Client({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted',database:'autovinted'});
await db.connect();
let page;
try {
 const {rows:[account]}=await db.query("SELECT * FROM email_accounts WHERE id=47 AND country_code='GB'");
 assert.equal(String(account.fields.registration_confirmed.value),'true');
 assert.equal(account.fields.shop_status.value,'待验证邮箱');
 const [port,socket]=(await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
 page=await browser.contexts()[0].newPage();
 await page.goto('https://www.vinted.co.uk/settings/account',{waitUntil:'domcontentloaded'});
 await page.getByText(account.email,{exact:false}).first().waitFor();
 assert.ok((await page.locator('body').innerText()).includes("haven't confirmed your email"));
 emit('核对第10条账号归属及未验证状态',{id:47,email:account.email,window:account.bitbrowser_window_seq});
 let requestedAfter;
 try {requestedAfter=await requestVintedEmailCode(page,account.email,'https://www.vinted.co.uk/');}
 catch(error){emit('请求验证码失败',{error:String(error),url:page.url(),body:await page.locator('body').innerText()});throw error;}
 emit('通过正式共享函数请求一次数字验证码',{id:47,requestedAfter,url:page.url()});
 const mailbox=XinlanMailbox.fromEnv();assert.ok(mailbox);
 let code;
 for(let attempt=1;attempt<=3;attempt++){
  try {code=await mailbox.codeFor(account.email,{}, {platformUrl:'https://www.vinted.co.uk/',requestedAfter});break;}
  catch(error){emit('心蓝查询结果',{attempt,error:String(error)});if(attempt===3)throw error;await page.waitForTimeout(3000);}
 }
 assert.match(code,/^\d{6}$/);
 assert.equal(await page.locator('input[name="code"]').inputValue(),'');
 const evidence={id:47,email:account.email,code,requestedAfter,verifiedAt:new Date().toISOString(),submitted:false};
 await writeFile(`${evidenceDir}/47-code-acceptance.json`,JSON.stringify(evidence,null,2));
 emit('正式共享取码函数收到当前账号本次六位验证码，未填写或提交',evidence);
} finally {await db.end();}
process.exit(0);
