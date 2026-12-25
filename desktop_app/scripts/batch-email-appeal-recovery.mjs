import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {BitBrowserApi} from '../dist-electron/adapters.js';
import {closeAccountWindow} from '../dist-electron/window-cleanup.js';
const id=Number(process.argv[2]);assert.equal(id,117,'Only the observed saved appeal is authorized here');
const app=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=app.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const get=()=>page.evaluate(async id=>(await window.desktop.listEmailAccounts('GB')).emails.find(a=>Number(a.id)===id),id);
const before=await get();assert.equal(Number(before.import_id),42);assert.equal(before.fields.shop_status.value,'已封禁');
assert.ok(before.fields.appeal_attempt?.body,'Never create a second submission in receipt recovery');
await page.evaluate(()=>{window.recoveryEvents=[];window.desktop.onEvent(e=>window.recoveryEvents.push(e));});
await page.getByLabel('邮箱账号',{exact:true}).click();
const picker=page.getByRole('combobox',{name:'选择导入文件',exact:true}),label='邮箱批次01_20条.txt · 20 个账号';
if(await picker.inputValue()!==label){await picker.click();await page.getByRole('option',{name:label,exact:true}).click();}
await page.getByRole('button',{name:'刷新',exact:true}).click();
const row=page.locator('.mail-accounts-table tbody tr').filter({has:page.getByText(before.email,{exact:true})});
const startedAt=new Date().toISOString();
console.log('EVIDENCE '+JSON.stringify({action:'Click appeal recovery for the already-persisted attempt',id,decision:before.fields.appeal_attempt.decision}));
await row.getByRole('button',{name:'申诉',exact:true}).click({timeout:180000});
await page.waitForFunction(id=>window.recoveryEvents.some(e=>e.type==='appeal-complete')||window.recoveryEvents.some(e=>e.type==='task-state'&&Number(e.row)===id&&e.action==='appeal'&&!e.active),id,{timeout:120000});
try {
 const after=await get();
 const runs=await(await fetch('http://127.0.0.1:8765/runs?flow_name='+encodeURIComponent('申述')+'&limit=30')).json();
 const run=runs.find(r=>r.started_at>=startedAt&&Number((typeof r.metadata_json==='string'?JSON.parse(r.metadata_json):r.metadata_json)?.account_row)===id);
 assert.ok(run);
 const steps=await(await fetch('http://127.0.0.1:8765/steps?run_id='+run.id)).json();
 assert.ok(steps.some(s=>s.action==='恢复并核对已尝试提交的申诉'));
 assert.equal(steps.some(s=>s.action==='提交申诉'),false);
 assert.deepEqual(after.fields.appeal_attempt,before.fields.appeal_attempt);
 console.log('EVIDENCE '+JSON.stringify({action:'Read official saved-appeal recovery and no duplicate submission',id,status:after.fields.shop_status.value,runId:run.id,steps:steps.map(s=>({action:s.action,status:s.status,error:s.error_message}))}));
 assert.equal(after.fields.shop_status.value,'已申诉');
 assert.equal(await new BitBrowserApi().pids(before.bitbrowser_window_id),null,'Automatic appeal must close its window');
} finally {
 await closeAccountWindow(new BitBrowserApi(),before.bitbrowser_window_id);
}
await app.close();
