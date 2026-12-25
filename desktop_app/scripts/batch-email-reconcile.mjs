// Reconcile the three observed outcomes through shared production field rules.
import pg from 'pg';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import {recoverAcceptedRegistration,registrationFieldPatch,registrationFormRejection} from '../dist-electron/registration-result.js';
const db=new pg.Client({host:'127.0.0.1',port:45432,user:'autovinted',database:'autovinted'});await db.connect();
try{for(const id of [98,99,100]){
 const {rows:[a]}=await db.query("SELECT * FROM email_accounts WHERE id=$1 AND import_id=42 AND country_code='GB'",[id]);
 const flat=Object.fromEntries(Object.entries(a.fields).map(([k,v])=>[k,v.value]));
 const [port,socket]=(await readFile(`D:/bitbrowser-cache/${a.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
 const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('https://www.vinted.co.uk/'));
 let result;
 if(id===100){
  assert.equal(new URL(page.url()).pathname,'/member/register/email');
  const text=await page.locator('body').innerText();assert.match(text,/This email is already registered on Vinted/);
  result=registrationFormRejection(text);
 }else{
  assert.equal(flat.registration_confirmed,'true');assert.equal(flat.shop_status,'已封禁');
  assert.equal(new URL(page.url()).pathname,'/main/banned');
  await page.getByRole('heading',{name:'Your account is blocked',exact:true}).waitFor();
  result=recoverAcceptedRegistration({status:'已封禁',remark:flat.registration_remark??''},flat);
 }
 const fields=registrationFieldPatch(result);
 const saved=await db.query("UPDATE email_accounts SET fields=fields||$1::jsonb WHERE id=$2 AND country_code='GB' AND import_id=42 AND bitbrowser_window_id=$3 RETURNING fields",[JSON.stringify(fields),id,a.bitbrowser_window_id]);
 assert.equal(saved.rowCount,1);
 if(id===100)assert.equal(saved.rows[0].fields.shop_password?.value??'',flat.shop_password??'');
 else assert.equal(saved.rows[0].fields.shop_password.value,flat.shop_password||flat.registration_password_attempt);
 console.log('EVIDENCE '+JSON.stringify({action:'Read back observed outcome and accepted-password preservation',id,status:result.status,confirmed:saved.rows[0].fields.registration_confirmed.value,hasShopPassword:!!saved.rows[0].fields.shop_password?.value,rejected:saved.rows[0].fields.registration_rejected?.value,submissionTimePreserved:saved.rows[0].fields.registration_submitted_at?.value===flat.registration_submitted_at}));
}}finally{await db.end();}process.exit();
