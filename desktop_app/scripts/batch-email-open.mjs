import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {afterScheduledReview} from './batch-email-dispatch.mjs';
import {BitBrowserApi} from '../dist-electron/adapters.js';
import {closeAccountWindow} from '../dist-electron/window-cleanup.js';
import {waitForAccountAppeal} from './batch-email-await-appeal.mjs';
const id=Number(process.argv[2]);assert.ok(id>=98);const country=process.env.BATCH_EMAIL_COUNTRY??'GB';
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const expected=await page.evaluate(async ([country,id])=>(await window.desktop.listEmailAccounts(country)).emails.find(a=>Number(a.id)===id),[country,id]);
assert.ok(expected);
const source=await page.evaluate(async ([country,id])=>(await window.desktop.listEmailAccounts(country)).imports.find(a=>Number(a.id)===id),[country,Number(expected.import_id)]);
assert.equal(source?.filename,expected.filename);
try {
const countryPicker=page.getByRole('combobox',{name:'国家',exact:true});
if(await countryPicker.inputValue()!==(country==='GB'?'英国':country)){await countryPicker.click();await page.getByRole('option',{name:country==='GB'?'英国':country,exact:true}).click();}
await afterScheduledReview(page,()=>page.evaluate(([country,id])=>window.desktop.openBoundWindow(id,country),[country,id]),(action,data)=>console.log('EVIDENCE '+JSON.stringify({action,id,...data})));
const a=await page.evaluate(async ([country,id])=>(await window.desktop.listEmailAccounts(country)).emails.find(a=>Number(a.id)===id),[country,id]);
console.log('EVIDENCE '+JSON.stringify({action:'Production Open recheck without registration',id,email:a.email,status:a.fields.shop_status?.value,remark:a.fields.registration_remark?.value,confirmed:a.fields.registration_confirmed?.value,hasShopPassword:!!a.fields.shop_password?.value}));
if(process.argv.includes('--verify')&&a.fields.shop_status?.value==='待验证邮箱') {
 const result=spawnSync(process.execPath,['scripts/batch-email-verify.mjs',String(id)],{stdio:'inherit',timeout:300000});
 if(result.status!==0)throw new Error('Independent verification failed; see recorded child output');
}
} finally {
 if((process.argv.includes('--verify')||process.argv.includes('--ai-close'))&&expected.bitbrowser_window_id) {
  await waitForAccountAppeal(id,(action,data)=>console.log('EVIDENCE '+JSON.stringify({action,...data})));
  await closeAccountWindow(new BitBrowserApi(),expected.bitbrowser_window_id);
  console.log('EVIDENCE '+JSON.stringify({action:'Close automatic recovery test on every terminal outcome',id,window:expected.bitbrowser_window_seq}));
 }
}
process.exit();
