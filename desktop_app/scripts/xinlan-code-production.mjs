import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const restarted=JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
for(const file of ['worker.js','adapters.js','email-verification.js','vinted-mail.js']) assert.equal(restarted.hashes[file],createHash('sha256').update(await readFile('dist-electron/'+file)).digest('hex'));
const browser=await chromium.connectOverCDP('http://127.0.0.1:'+(process.env.VINTED_RESTART_DEBUG_PORT??9337));
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
assert.ok(page);
await page.getByLabel('邮箱账号',{exact:true}).click();
// Use the existing Open flow to persist real ban evidence and its timing, without appeal.
await page.evaluate(()=>window.desktop.openBoundWindow(45,'GB'));
const state=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
const rows=state.emails.filter(x=>[45,47].includes(Number(x.id)));
assert.equal(rows.length,2);
const summary=[];
for(const row of rows){
 assert.equal(String(row.fields.registration_confirmed.value),'true');
 assert.equal(row.fields.shop_status.value,Number(row.id)===45?'已封禁':'待验证邮箱');
 const index=state.emails.findIndex(x=>x.id===row.id);
 const tableRow=page.locator('.mail-accounts-table tbody tr').nth(index);
 assert.equal(await tableRow.getByRole('button',{name:'邮箱注册',exact:true}).isDisabled(),true);
 assert.equal(await tableRow.getByRole('button',{name:'启动',exact:true}).isDisabled(),true);
 await tableRow.getByText(row.fields.shop_status.value,{exact:true}).waitFor();
 summary.push({position:index+1,id:row.id,status:row.fields.shop_status.value,registrationConfirmed:row.fields.registration_confirmed.value,banInterval:row.fields.ban_interval?.value});
}
const evidence={pid:restarted.pid,verifiedAt:new Date().toISOString(),rows:summary,hashes:restarted.hashes};
await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-code/production.json',JSON.stringify(evidence,null,2));
console.log('EVIDENCE '+JSON.stringify({action:'重启后实际桌面、注册事实及第8条封禁落库核验',...evidence}));
process.exit();
