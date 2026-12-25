import assert from 'node:assert/strict';
import pg from 'pg';
import {chromium} from 'playwright';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {verifyRegistrationEmail} from '../dist-electron/email-verification.js';
import {inspectAccountSession} from '../dist-electron/login.js';
import {registrationFieldPatch} from '../dist-electron/registration-result.js';
import {collectBanTiming} from '../dist-electron/ban-timing.js';
import {cancelBanReviews} from '../dist-electron/ban-review.js';
import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';
import {BitBrowserApi} from '../dist-electron/adapters.js';
import {closeAccountWindow} from '../dist-electron/window-cleanup.js';
const id=Number(process.argv[2]);assert.ok(id>=98);const country=process.env.BATCH_EMAIL_COUNTRY??'GB';
const dir='D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email';await mkdir(dir,{recursive:true});
const db=new pg.Client({host:'127.0.0.1',port:45432,user:'autovinted',database:'autovinted'});await db.connect();
const emit=(action,data={})=>console.log('EVIDENCE '+JSON.stringify({action,id,...data}));
let page,ownedWindow;
try{
 const {rows:[a]}=await db.query('SELECT * FROM email_accounts WHERE id=$1 AND country_code=$2',[id,country]);
 assert.equal(a.fields.registration_confirmed?.value,'true');
 assert.equal(a.fields.shop_status?.value,'待验证邮箱');
 ownedWindow=a.bitbrowser_window_id;
 const [port,socket]=(await readFile(`D:/bitbrowser-cache/${a.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
 page=browser.contexts()[0].pages().find(p=>p.url().startsWith('https://www.vinted.co.uk/'));
 assert.ok(page);
 let registrationRequests=0,codeSubmissions=0;
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  if(/\/member\/(register|signup)/.test(url.pathname)||(request.method()==='POST'&&/^\/api\/v\d+\/users\/?$/.test(url.pathname))){registrationRequests++;return route.abort();}
  if(request.method()==='POST'&&/verification/.test(url.pathname)) codeSubmissions++;
  return route.continue();
 });
 const step=async(action,operation,evidence={})=>{
  emit('开始：'+action,evidence);
  try{const value=await operation();emit('完成：'+action,{path:new URL(page.url()).pathname,...evidence});return value;}
  catch(error){emit('失败：'+action,{error:error instanceof Error?error.message:String(error),path:new URL(page.url()).pathname});throw error;}
 };
 const save=async result=>{
  await db.query('BEGIN');
  try{
   const updated=await db.query('UPDATE email_accounts SET fields=fields||$1::jsonb WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 RETURNING id',[JSON.stringify(registrationFieldPatch(result)),id,country,a.bitbrowser_window_id]);
   assert.equal(updated.rowCount,1);
   if(result.status==='已封禁') await cancelBanReviews(db,country,id);
   await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');throw error;}
 };
 await step('重新请求官网并核实当前账号状态',()=>page.goto('https://www.vinted.co.uk/',{waitUntil:'domcontentloaded',timeout:25000}));
 let result=await inspectAccountSession(page,'https://www.vinted.co.uk/',a.email,step);
 emit('核对账号归属及当前状态',{email:a.email,result});
 if(result?.status==='已封禁'){
  result=await collectBanTiming(page,'https://www.vinted.co.uk/',Object.fromEntries(Object.entries(a.fields).map(([k,v])=>[k,v.value])),result);
  await save(result);emit('封禁账号正常结束，不请求验证码',{result});
 }else{
  assert.equal(result?.status,'待验证邮箱');
  await verifyRegistrationEmail(page,{email:a.email,mailPassword:a.fields.shop_email_password?.value,twoFactorAuth:a.fields.two_factor_auth?.value,loginCredentials:a.fields.login_credentials?.value,recoveryEmail:a.fields.recovery_email?.value,platformUrl:'https://www.vinted.co.uk/',openFromConfirmedSettings:true},step);
  result=await inspectAccountSession(page,'https://www.vinted.co.uk/',a.email,step);
  assert.ok(result&&['正常','待验证手机号','待验证身份ID'].includes(result.status));
  assert.equal(registrationRequests,0);
  await save(result);
  const final={id,email:a.email,window:a.bitbrowser_window_seq,result,registrationRequests,verificationPostRequests:codeSubmissions,completedAt:new Date().toISOString()};
  await writeFile(`${dir}/${id}-verified.json`,JSON.stringify(final,null,2));emit('完整邮箱验证通过并保存后续状态',final);
 }
}catch(error){emit('保存独立邮箱验证失败场景',{error:String(error),...await scenarioScreenshot(page,{account_row:id,action:'standalone-email-verification-failed'})});throw error;}
finally{
 if(page&&!page.isClosed()) {
  let timer;
  try{await Promise.race([page.unrouteAll({behavior:'ignoreErrors'}),new Promise(resolve=>{timer=setTimeout(resolve,3000);})]);}
  catch{}finally{clearTimeout(timer);}
 }
 try {
  if(ownedWindow){await closeAccountWindow(new BitBrowserApi(),ownedWindow);emit('独立自动验证结束关闭绑定窗口',{closed:true});}
 } finally {await db.end();}
}
process.exit();
