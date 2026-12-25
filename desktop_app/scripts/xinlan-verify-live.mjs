// User-authorized completion of existing GB account 47 only; never registers.
import assert from 'node:assert/strict';
import pg from 'pg';
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { verifyRegistrationEmail } from '../dist-electron/email-verification.js';
import { inspectAccountSession } from '../dist-electron/login.js';
const dir='D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-verify';
await mkdir(dir,{recursive:true});
const emit=(action,data)=>console.log('EVIDENCE '+JSON.stringify({action,...data}));
const db=new pg.Client({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted',database:'autovinted'});
await db.connect();
let page;
try {
 const {rows}=await db.query("SELECT e.* FROM email_accounts e JOIN email_imports i ON i.id=e.import_id WHERE e.country_code='GB' ORDER BY i.imported_at DESC,e.id");
 const account=rows[9];assert.equal(Number(account.id),47);assert.equal(String(account.fields.registration_confirmed.value),'true');
 assert.equal(account.fields.shop_status.value,'待验证邮箱');
 const [port,socket]=(await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
 page=await browser.contexts()[0].newPage();
 let registrationRequests=0;
 await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if (/\/member\/(register|signup)/.test(url.pathname) || (route.request().method()==='POST' && /^\/api\/v\d+\/users\/?$/.test(url.pathname))) {registrationRequests++;return route.abort();}
   return route.continue();
 });
 await page.goto('https://www.vinted.co.uk/',{waitUntil:'domcontentloaded'});
 const current=await inspectAccountSession(page,'https://www.vinted.co.uk/',account.email);
 assert.equal(current?.status,'待验证邮箱','Current official session must be unbanned and pending email verification');
 await page.goto('https://www.vinted.co.uk/settings/account',{waitUntil:'domcontentloaded'});
 await page.getByText(account.email,{exact:false}).first().waitFor({timeout:15000});
 const before=await page.locator('body').innerText();
 assert.ok(before.includes("haven't confirmed your email"));
 emit('核对第10条已注册账号及邮箱未验证证据',{id:47,email:account.email,window:account.bitbrowser_window_seq,before});
 await writeFile(dir+'/47-before.json',JSON.stringify({fields:account.fields,windowId:account.bitbrowser_window_id}));
 const step=async(action,operation)=>{
   emit('开始：'+action,{url:page.url()});
   try{const result=await operation();emit('完成：'+action,{url:page.url(),...(typeof result==='string'?{codeLength:result.length}:{})});return result;}
   catch(error){emit('失败：'+action,{error:String(error),url:page.url(),body:await page.locator('body').innerText()});throw error;}
 };
 await verifyRegistrationEmail(page,{email:account.email,platformUrl:'https://www.vinted.co.uk/',openFromConfirmedSettings:true},step);
 emit('验证码提交后页面',{url:page.url(),body:await page.locator('body').innerText()});
 const result=await inspectAccountSession(page,'https://www.vinted.co.uk/',account.email);
 await page.goto('https://www.vinted.co.uk/settings/account',{waitUntil:'domcontentloaded'});
 await page.getByText(account.email,{exact:false}).first().waitFor({timeout:15000});
 const after=await page.locator('body').innerText();
 assert.ok(!/haven.t confirmed your email|confirm email\./i.test(after),'Email remains unverified');
 assert.equal(await page.getByRole('button',{name:/^Confirm email$/i}).count(),0);
 assert.ok(result && ['正常','待验证手机号','待验证身份ID'].includes(result.status));
 assert.equal(registrationRequests,0);
 const evidence={id:47,email:account.email,result,after,registrationRequests,completedAt:new Date().toISOString()};
 await writeFile(dir+'/47-complete.json',JSON.stringify(evidence,null,2));
 emit('受保护设置确认邮箱验证完成且未重新注册',evidence);
}catch(error){
 if(page){await page.screenshot({path:dir+'/47-failure.png'}).catch(()=>{});}
 throw error;
}finally{await db.end();}
process.exit();
