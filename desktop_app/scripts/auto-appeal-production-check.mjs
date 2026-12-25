import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { scenarioScreenshot } from '../dist-electron/registration-evidence.js';
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const ui=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
const events=await ui.evaluate(()=>window.desktop.getCountryEvents('GB'));
const queue=events.find(e=>e.type==='queue');
if(process.argv.includes('--before')){
 console.log('EVIDENCE '+JSON.stringify({action:'Inspect production before safe restart',queue,accounts:events.filter(e=>e.type==='account').map(e=>e.account)}));process.exit();
}
assert.ok(!['running','stopping'].includes(queue?.status),'Must not interrupt an active account workflow');
const manifest=JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
for(const file of ['main.js','worker.js','account-locks.js','auto-appeal.js','ban-review-page.js'])assert.equal(manifest.hashes[file],createHash('sha256').update(await readFile('dist-electron/'+file)).digest('hex'));
const html=await readFile('dist/index.html','utf8');
const asset=html.match(/src="([^"]+\.js)"/)[1];
assert.ok((await ui.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('src')))).includes(asset));
const db=new pg.Pool({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted',database:'autovinted'});
try{
 const version=(await db.query("SELECT version,stages FROM country_workflows WHERE country_code='GB' ORDER BY version DESC LIMIT 1")).rows[0];
 assert.match(JSON.stringify(version.stages.appeal),/每次检测封禁核查申诉记录/);
 const jobs=(await db.query('SELECT state,count(*)::int n FROM desktop_auto_appeals GROUP BY state')).rows;
 await ui.getByLabel('邮箱账号',{exact:true}).click();
 await ui.getByRole('combobox',{name:'选择导入文件',exact:true}).click();
 await ui.getByRole('option',{name:'邮箱批次01_20条.txt · 20 个账号',exact:true}).click();
 await ui.getByRole('button',{name:'刷新',exact:true}).click();
 const accounts=(await ui.evaluate(()=>window.desktop.listEmailAccounts('GB'))).emails.filter(a=>Number(a.import_id)===42);
 const checked=[];
 for(const a of accounts){
  const row=ui.locator('tbody tr').filter({has:ui.getByText(a.email,{exact:true})});
  const btn=row.getByRole('button',{name:'申诉',exact:true});
  const eligible=a.fields.shop_status.value==='已封禁'&&!!a.bitbrowser_window_id;
  assert.equal(await btn.isEnabled(),eligible);
  assert.equal(await row.getByRole('button',{name:'打开',exact:true}).isEnabled(),!!a.bitbrowser_window_id);
  assert.equal(await row.locator('button[data-loading]').count(),0);
  checked.push({id:a.id,window:a.bitbrowser_window_seq,status:a.fields.shop_status.value,appealEnabled:eligible});
 }
 await ui.locator('.mail-accounts-table').evaluate(table=>{const p=table.closest('[data-scrollbars]')??table.parentElement;const cell=table.querySelector('.shop-status-badge')?.closest('td');if(cell)p.scrollLeft+=cell.getBoundingClientRect().left-p.getBoundingClientRect().left-530;});
 const layout=await ui.evaluate(()=>({pageScrolls:document.documentElement.scrollHeight>innerHeight+1,minButtonFont:Math.min(...[...document.querySelectorAll('.mail-actions button')].map(b=>parseFloat(getComputedStyle(b).fontSize)))}));
 assert.equal(layout.pageScrolls,false);assert.ok(layout.minButtonFont>=13);
 const capture=await scenarioScreenshot(ui,{action:'First-ban appeal production ready',pid:manifest.pid,version:version.version},'account-isolated-production-ready');
 const evidence={pid:manifest.pid,version:version.version,asset,hashes:manifest.hashes,jobs,checked,layout,...capture};
 await writeFile('D:/CodexData/CodexDownloads/vinted-account-isolation/production.json',JSON.stringify(evidence,null,2));
 await writeFile('D:/CodexData/CodexDownloads/vinted-auto-appeal/production.json',JSON.stringify(evidence,null,2));
 console.log('EVIDENCE '+JSON.stringify({action:'Verify production modules, migration, actual appeal buttons and layout',...evidence}));
}finally{await db.end();}
process.exit();
