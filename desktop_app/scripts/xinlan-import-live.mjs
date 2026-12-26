import assert from 'node:assert/strict';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { chromium } from 'playwright';
import { BhMailerApi, parseMailboxOAuth } from '../dist-electron/bhmailer-api.js';
import { parseTxt, toStructuredAccount } from '../dist-electron/shared.js';
import { xinlanSourceGroup } from '../dist-electron/xinlan-groups.js';

const file = process.argv[2];
const verifyOnly = process.argv.includes('--verify-only');
assert.ok(file, 'Specify the explicitly authorized first split file');
const source = await readFile(file);
const filename = path.basename(file);
const parsed = parseTxt(source.toString('utf8'));
assert.equal(parsed.errors.length, 0);
assert.equal(parsed.rows.length, 20);
const accounts = parsed.rows.map(row => toStructuredAccount({...row.fields,country:'GB'}));
const addresses = accounts.map(a => a.shop_email.value.toLowerCase());
assert.equal(new Set(addresses).size, 20);
const db = new pg.Client({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45432),database:'autovinted',user:'autovinted'});
await db.connect();
const browser = await chromium.connectOverCDP('http://127.0.0.1:9337');
const report = {filename, country:'GB', steps:[]};
function evidence(action, value) { report.steps.push({action,...value}); console.log('EVIDENCE '+JSON.stringify({action,...value})); }
try {
  assert.equal((await db.query('SELECT count(*)::int AS n FROM email_imports WHERE country_code=$1 AND filename=$2',['GB',filename])).rows[0].n,verifyOnly?1:0,'Do not duplicate a live batch');
  if (!verifyOnly) {
    const processList = execFileSync('tasklist.exe',['/FI','IMAGENAME eq BHMailer.exe','/FO','CSV','/NH'],{encoding:'utf8',windowsHide:true});
    assert.equal(/^"BHMailer\.exe",/im.test(processList),false,'Cold-start acceptance requires Xinlan closed normally');
  }
  const pages = [];
  for(const context of browser.contexts()) for(const candidate of context.pages()) {
    if(await candidate.evaluate(()=>typeof window.desktop?.importEmailFile==='function').catch(()=>false))pages.push(candidate);
  }
  assert.equal(pages.length,1);
  const page=pages[0];
  await page.getByLabel('邮箱账号',{exact:true}).click();
  const before = (await db.query('SELECT count(*)::int AS n FROM email_accounts')).rows[0].n;
  const started=Date.now();
  let receipt;
  if (!verifyOnly) {
  evidence('Select the specified 20-mailbox file from the real import page',{count:20,clientInitiallyClosed:true});
  await page.locator('input[type=file]').setInputFiles(file);
  const notice=page.locator('.message-summary').filter({hasText:/已存档 20 个邮箱|心蓝设置确认失败/});
  await notice.waitFor({timeout:180000});
  const message=await notice.innerText();
  assert.match(message,/心蓝已核实 20 个/);
  assert.match(message,/分组已核实 20 个/);
  assert.match(message,/桌面分组已核对 20 个/);
  assert.equal(await page.locator('.message-steps [data-step="desktopGroup"]').getAttribute('data-status'),'done');
  const receiptDir='D:/CodexData/CodexDownloads/desktop-automation/xinlan-settings-receipts';
  const receipts=[];
  for(const name of await readdir(receiptDir)) {
    const full=path.join(receiptDir,name); const info=await stat(full);
    if(info.mtimeMs<started || !name.endsWith('.json')) continue;
    const body=JSON.parse(await readFile(full,'utf8'));
    if(body.source==='live-controls') receipts.push({full,time:info.mtimeMs,body});
  }
  assert.ok(receipts.length>=1 && receipts.length<=2,'Settings preflight and optional missing-group creation');
  assert.ok(receipts.every(r=>r.body.ok===true));
  receipt=receipts.sort((a,b)=>b.time-a.time)[0];
  assert.equal(receipt.body.ok,true);
  assert.equal(receipt.body.source,'live-controls');
  evidence('Open Xinlan and verify actual plugin controls before import',{pid:receipt.body.pid,receipt:receipt.full,checked:receipt.body.checklist.filter(r=>r.checked===1).length,nativeSteps:receipt.body.steps});
  }
  const batch=(await db.query('SELECT * FROM email_imports WHERE country_code=$1 AND filename=$2',['GB',filename])).rows[0];
  if (receipt) assert.ok(batch.imported_at.getTime()>=receipt.time-1000,'Settings must precede archive');
  assert.deepEqual(batch.source_contents,source);
  const rows=(await db.query('SELECT * FROM email_accounts WHERE country_code=$1 AND import_id=$2 ORDER BY id',['GB',batch.id])).rows;
  assert.equal(rows.length,20);
  for(let i=0;i<20;i++) {
    assert.equal(rows[i].email.toLowerCase(),addresses[i]);
    assert.deepEqual(rows[i].fields,accounts[i],'All source fields and GB country must be preserved');
    assert.equal(rows[i].xinlan_inventory_confirmed,true);
    assert.equal(rows[i].xinlan_verified_group,xinlanSourceGroup('GB',filename));
    assert.equal(rows[i].bitbrowser_window_id,null);
  }
  assert.equal((await db.query('SELECT count(*)::int AS n FROM email_accounts')).rows[0].n,before+(verifyOnly?0:20));
  evidence('Verify archived source and all account fields',{batchId:batch.id,count:20,sourceBytesUnchanged:true,allFieldsMatched:true,noBrowserWindowsCreated:true});
  const api=BhMailerApi.fromEnv(); assert.ok(api);
  const inventory=await api.accountRecords();
  let optionalFieldMatches=0;
  for(const account of accounts) {
    const record=inventory.get(account.shop_email.value.toLowerCase());
    assert.ok(record,'Every address must be read back from the official API');
    const oauth=parseMailboxOAuth(account.login_credentials.value);
    for(const [key,value] of Object.entries({proofEmail:account.recovery_email.value,OtpSecurityKey:account.two_factor_auth.value,OAuthClientId:oauth.clientid,RefreshToken:oauth.refreshtoken})) {
      if(value) { assert.equal(record[key],value,'API read-back field '+key+' differs'); optionalFieldMatches++; }
    }
  }
  evidence('Read back imported mailbox data using the official API',{confirmed:20,optionalFieldMatches,totalInventory:inventory.size});
  const groupName=xinlanSourceGroup('GB',filename);
  const groups=(await api.groups()).filter(group=>group.name===groupName);
  assert.equal(groups.length,1);
  assert.equal(groups[0].parentId,0);
  const groupMembers=[...inventory].filter(([,row])=>row.groups.includes(groups[0].id)).map(([email])=>email);
  assert.deepEqual(groupMembers.sort(),[...addresses].sort());
  evidence('Verify exact source-file group membership',{name:groupName,id:groups[0].id,count:groupMembers.length});
  await page.reload();
  await page.getByLabel('邮箱账号',{exact:true}).click();
  const ui=await page.evaluate(async name=>{
    const data=await window.desktop.listEmailAccounts('GB');
    const rows=data.emails.filter(row=>row.filename===name);
    return {count:rows.length,confirmed:rows.filter(row=>row.xinlan_imported).length,unregistered:rows.filter(row=>row.fields.shop_status.value==='未注册').length};
  },filename);
  assert.deepEqual(ui,{count:20,confirmed:20,unregistered:20});
  evidence('Refresh the real desktop and confirm synchronized data',ui);
  report.passed=true;
} finally {
  await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-import-'+(verifyOnly?'verify-':'cold-')+filename+'.json',JSON.stringify(report,null,2));
  await browser.close();
  await db.end();
}
