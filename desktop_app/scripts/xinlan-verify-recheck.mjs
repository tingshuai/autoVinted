import assert from 'node:assert/strict';
import pg from 'pg';
import {chromium} from 'playwright';
import {readFile,writeFile} from 'node:fs/promises';
const dir='D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-verify';
const db=new pg.Client({host:'127.0.0.1',port:45432,user:'autovinted',database:'autovinted'});
await db.connect();
try{
 const {rows:[a]}=await db.query("SELECT * FROM email_accounts WHERE id=47 AND country_code='GB'");
 assert.equal(String(a.fields.registration_confirmed.value),'true');
 const[p,s]=(await readFile(`D:/bitbrowser-cache/${a.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 const b=await chromium.connectOverCDP(`ws://127.0.0.1:${p}${s}`);
 const page=b.contexts()[0].pages().find(p=>p.url().startsWith('https://www.vinted.co.uk/'));
 await page.goto('https://www.vinted.co.uk/',{waitUntil:'domcontentloaded',timeout:30000});
 await page.getByRole('heading',{name:'Your account is blocked',exact:true}).waitFor({timeout:15000});
 assert.equal(new URL(page.url()).pathname,'/main/banned');
 const evidence={id:47,email:a.email,window:a.bitbrowser_window_seq,url:page.url(),body:await page.locator('body').innerText(),checkedAt:new Date().toISOString(),codeSubmitted:false,registrationSubmitted:false};
 await page.screenshot({path:dir+'/47-confirmed-banned.png'});
 await writeFile(dir+'/47-blocked.json',JSON.stringify(evidence,null,2));
 console.log('EVIDENCE '+JSON.stringify({action:'重新访问官网确认第10条当前封禁，停止邮箱验证',...evidence}));
}finally{await db.end();}
process.exit();
