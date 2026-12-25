// Invoke through record-command.py: actual account-list Start, exactly once.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {writeFile,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {registrationEligibility} from '../dist-electron/registration-eligibility.js';
import {confirmVerifiedEmail} from '../dist-electron/email-verification.js';
import {BitBrowserApi} from '../dist-electron/adapters.js';
import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';
import {closeAccountWindow} from '../dist-electron/window-cleanup.js';
import {waitForAccountAppeal} from './batch-email-await-appeal.mjs';
const id=Number(process.argv[2]);
assert.ok(Number.isSafeInteger(id)&&id>=98);
assert.equal(process.argv[3],undefined,'Only complete account-list Start is supported');
const dir='D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email';
assert.equal(existsSync(`${dir}/runtime-reload.lock`),false,'Runtime maintenance; no account action started');
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const emit=(action,data={})=>console.log('EVIDENCE '+JSON.stringify({action,id,...data}));
const country=process.env.BATCH_EMAIL_COUNTRY??'GB';
const account=()=>page.evaluate(async ([country,id])=>(await window.desktop.listEmailAccounts(country)).emails.find(a=>Number(a.id)===id),[country,id]);
const summary=a=>({email:a.email,status:a.fields.shop_status?.value,remark:a.fields.registration_remark?.value,confirmed:a.fields.registration_confirmed?.value,submittedAt:a.fields.registration_submitted_at?.value,windowId:a.bitbrowser_window_id,windowSeq:a.bitbrowser_window_seq,paymentMethod:a.fields.payment_method?.value});
const original=await account();
assert.ok(original,'Target account no longer exists in the selected country');
const source=await page.evaluate(async ([country,id])=>(await window.desktop.listEmailAccounts(country)).imports.find(i=>Number(i.id)===id),[country,Number(original.import_id)]);
assert.ok(source,'Target import batch is not present in the selected country');
assert.equal(source.filename,original.filename);
assert.equal(original.fields.country.value,country);assert.ok(original.enabled);
assert.equal(registrationEligibility(original.fields),'eligible');
emit('Confirm country, batch, and registration eligibility for complete row Start',{...summary(original),country,importId:original.import_id,filename:original.filename});
const countryPicker=page.getByRole('combobox',{name:'国家',exact:true});
if(await countryPicker.inputValue()!== (country==='GB'?'英国':country)){await countryPicker.click();await page.getByRole('option',{name:country==='GB'?'英国':country,exact:true}).click();}
await page.getByLabel('邮箱账号',{exact:true}).click();
const picker=page.getByRole('combobox',{name:'选择导入文件',exact:true});
const label=`${source.filename} · ${source.email_count} 个账号`;
if(await picker.inputValue()!==label){await picker.click();await page.getByRole('option',{name:label,exact:true}).click();}
const row=page.locator('.mail-accounts-table tbody tr').filter({has:page.getByText(original.email,{exact:true})});
assert.equal(await row.count(),1);
const button=row.getByRole('button',{name:'启动',exact:true});
await button.waitFor({state:'visible'});
const deadline=Date.now()+180000;
while(await button.isDisabled()){
 assert.equal(registrationEligibility((await account()).fields),'eligible');
 if(Date.now()>deadline)throw new Error('Start remained busy before dispatch');
 await new Promise(resolve=>setTimeout(resolve,1000));
}
await page.evaluate(()=>{window.batchUnsubscribe?.();window.batchEvents=[];window.batchUnsubscribe=window.desktop.onEvent(e=>window.batchEvents.push(e));});
const startedAt=new Date().toISOString();
let clicked=false;
try {
emit('Click actual account-list Start once',{entry:'account-list/启动',keepWindowOpen:true,startedAt});
clicked=true;
await button.click();
await page.waitForFunction(id=>window.batchEvents.some(e=>e.type==='task-state'&&Number(e.row)===id&&e.active)||window.batchEvents.some(e=>e.type==='account'&&Number(e.account?.row)===id),id,{timeout:15000});
await page.waitForFunction(id=>{
 const start=window.batchEvents.find(e=>e.type==='task-state'&&Number(e.row)===id&&e.action==='launch'&&e.active);
 return start?window.batchEvents.some(e=>e.type==='task-state'&&e.runId===start.runId&&Number(e.row)===id&&!e.active):window.batchEvents.some(e=>e.type==='queue'&&['completed','stopped'].includes(e.status));
},id,{timeout:1200000});
const current=await account();
const events=await page.evaluate(()=>window.batchEvents.filter(e=>['queue','account','registration-complete'].includes(e.type)).map(e=>({type:e.type,status:e.status,row:e.account?.row,accountStatus:e.account?.status,detail:e.account?.detail})));
const runs=[];
for(const flow of ['BitBrowser account window startup and binding','Vinted email registration','申述','Automatic flow window cleanup']){
 const list=await(await fetch('http://127.0.0.1:8765/runs?flow_name='+encodeURIComponent(flow)+'&limit=100')).json();
 for(const run of list){
  const meta=typeof run.metadata_json==='string'?JSON.parse(run.metadata_json):run.metadata_json;
  if(Number(meta?.account_row)===id&&run.started_at>=startedAt){
   runs.push({id:run.id,flow:run.flow_name,status:run.status,steps:await(await fetch('http://127.0.0.1:8765/steps?run_id='+run.id)).json()});
  }
 }
}
const completedEmail=runs.some(r=>r.steps.some(s=>s.action==='记录邮箱验证完成及后续待验证状态'&&s.status==='passed'));
const api=new BitBrowserApi();
const pid=current.bitbrowser_window_id?await api.pids(current.bitbrowser_window_id):null;
if(current.bitbrowser_window_id)assert.ok(pid,'Manual Start must retain its window on terminal branches');
let screenshot,confirmation;
if(pid){
 const [port,socket]=(await readFile(`D:/bitbrowser-cache/${current.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 const bound=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`,{timeout:15000});
 const p=bound.contexts()[0].pages().find(p=>p.url().startsWith('https://www.vinted.co.uk/'));
 screenshot=await scenarioScreenshot(p,{account_row:id,action:'complete-account-row-start'});
 if(completedEmail){
  confirmation=await confirmVerifiedEmail(p,current.email,'https://www.vinted.co.uk/');
  await writeFile(`${dir}/${id}-verified.json`,JSON.stringify({id,...summary(current),confirmation,runs:runs.map(r=>r.id)},null,2));
 }
 await bound.close(); // CDP disconnect leaves the actual profile process running.
 assert.ok(await api.pids(current.bitbrowser_window_id));
}
const result={id,...summary(current),entry:'actual-account-list-start',startedAt,events,runs,completedEmail,windowRetained:!!pid,screenshot,confirmation};
await writeFile(`${dir}/${id}-final.json`,JSON.stringify(result,null,2));
emit('Complete account-list Start, reached branches and retained window',result);
} finally {
 const taskRunning=await page.evaluate(id=>{
  const owned=window.batchEvents.filter(e=>e.type==='task-state'&&Number(e.row)===id&&e.action==='launch');
  return owned.length?owned.at(-1).active:window.batchEvents.filter(e=>e.type==='queue').at(-1)?.status==='running';
 },id);
 if(clicked&&taskRunning) {
  emit('Flow still running; retain profile until its actual terminal event');
 } else if(clicked) {
 const final=await account();
  await waitForAccountAppeal(id,emit);
  if(final.bitbrowser_window_id){
  await closeAccountWindow(new BitBrowserApi(),final.bitbrowser_window_id);
   emit('Close agent-executed complete flow after evidence, retain account and profile',{window:final.bitbrowser_window_seq,closed:true});
  }
 }
}
process.exit();
