import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
if(process.argv.includes('--picker')) {
 assert.equal(await page.evaluate(()=>/license=|[?&]sign=/i.test(document.body.innerText)),false);
 console.log('EVIDENCE '+JSON.stringify({action:'Record file-picker UI locator diagnosis',...await scenarioScreenshot(page,{action:'combobox and listbox share a label'},'desktop-file-picker')}));process.exit();
}
if(process.argv.includes('--cooldown')) {
 const refresh=await page.evaluate(async()=>(await window.desktop.getCountryEvents('GB'))
   .find(event=>event.type==='ip-refresh'&&event.status.phase==='cooldown'));
 assert.ok(refresh,'Expected a refresh waiting for cooldown');
 await page.getByLabel('工作台',{exact:true}).click();
 const expand=page.getByRole('button',{name:'展开消息栏'});
 if(await expand.isVisible())await expand.click();
 await page.getByRole('tab',{name:/^刷新 IP/}).click();
 const entry=page.getByRole('button',{name:new RegExp(`配置对 ${refresh.pairRow} · 账号行 ${refresh.row} 等待冷却`)});
 if(await entry.getAttribute('aria-expanded')!=='true')await entry.click();
 assert.equal(await page.evaluate(()=>/license=|[?&]sign=/i.test(document.body.innerText)),false,'Do not record service authorization URLs');
 const capture=await scenarioScreenshot(page,{action:'IP refresh cooldown',readyAt:refresh.status.readyAt,account_row:refresh.row,workflow_run_id:refresh.runId},'ip-refresh-cooldown');
 console.log('EVIDENCE '+JSON.stringify({action:'Capture service cooldown without duplicate screenshots',...capture}));
 process.exit();
}
const flows=['Production Worker module load','Vinted email registration','Vinted bound account login check','申述','Automatic flow window cleanup'];
const runs=(await Promise.all(flows.map(async flow=>await (await fetch('http://127.0.0.1:8765/runs?flow_name='+encodeURIComponent(flow)+'&limit=500')).json()))).flat().sort((a,b)=>b.started_at.localeCompare(a.started_at));
const manifest=JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
const latest=new Map();
for(const r of runs){
 if(r.flow_version!=='desktop-email-v5')continue;
 const m=typeof r.metadata_json==='string'?JSON.parse(r.metadata_json):r.metadata_json;
 if(!m?.module_hashes||!Object.entries(m.module_hashes).every(([file,hash])=>manifest.hashes[file]===hash))continue;
 if(!latest.has(r.flow_name))latest.set(r.flow_name,{run:r,metadata:m});
}
const candidate=latest.get('Production Worker module load');
assert.ok(candidate,'No Worker startup handshake was recorded by the current runtime');
const {run,metadata:meta}=candidate;
assert.equal(Number(meta.pid)>0,true);
for(const [file,hash] of Object.entries(meta.module_hashes)) {
 assert.equal(manifest.hashes[file],hash,'Loaded module differs from restart manifest: '+file);
 assert.equal(hash,createHash('sha256').update(await readFile('dist-electron/'+file)).digest('hex'),'Loaded module differs from current build: '+file);
}
await page.getByLabel('邮箱账号',{exact:true}).click();
const picker=page.getByRole('combobox',{name:'选择导入文件',exact:true});
const selectedLabel='邮箱批次01_20条.txt · 20 个账号';
if(await picker.inputValue()!==selectedLabel) {
 await picker.click();
 await page.getByRole('option',{name:selectedLabel,exact:true}).click();
}
assert.equal(await picker.inputValue(),selectedLabel,'Source filter must stay selected');
await page.getByRole('button',{name:'刷新',exact:true}).click();
assert.equal(await picker.inputValue(),selectedLabel,'Refresh must retain the selected source');
const state=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
const rows=state.emails.filter(a=>Number(a.import_id)===42);assert.equal(rows.length,20);
const summary=[];
for(const a of rows){
 const badge=page.getByLabel(a.email+' 店铺状态',{exact:true});
 await badge.waitFor();assert.equal((await badge.innerText()).trim(),a.fields.shop_status.value);
 const tr=page.locator('.mail-accounts-table tbody tr').filter({has:page.getByText(a.email,{exact:true})});
 if(a.fields.registration_confirmed?.value==='true') {
  assert.equal(await tr.getByRole('button',{name:'启动',exact:true}).isDisabled(),true);
  assert.equal(await tr.getByRole('button',{name:'邮箱注册',exact:true}).isDisabled(),true);
 }
 summary.push({id:a.id,email:a.email,status:a.fields.shop_status.value,confirmed:a.fields.registration_confirmed?.value,window:a.bitbrowser_window_seq,hasShopPassword:!!a.fields.shop_password?.value,remark:a.fields.registration_remark?.value});
}
const evidence={checkedAt:new Date().toISOString(),restartPid:manifest.pid,restartedAt:manifest.restartedAt,workerPid:meta.pid,loadedAt:meta.loadedAt,loadedRun:run.id,loadedFlow:run.flow_name,moduleHashes:meta.module_hashes,rows:summary};
if(process.argv.includes('--closed')){
 const {BitBrowserApi}=await import('../dist-electron/adapters.js');
 const alive=await new BitBrowserApi().post('/browser/pids/alive',{ids:rows.map(a=>a.bitbrowser_window_id)});
 assert.equal(Object.values(alive.data??{}).filter(Boolean).length,0,'Completed automatic test profiles must be closed');
 evidence.allTestWindowsClosed=true;
}
await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email/production-audit.json',JSON.stringify(evidence,null,2));
console.log('EVIDENCE '+JSON.stringify({action:'Verify actual production modules and batch account UI',...evidence}));
process.exit();
