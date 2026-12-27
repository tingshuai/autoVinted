import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import pg from 'pg';

const directory = await mkdtemp('D:/CodexData/CodexDownloads/email-import-identity-fixture-');
const name = 'email_identity_fixture_' + randomUUID().slice(0, 8);
const connection = { host:'127.0.0.1', port:Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45432), user:'autovinted' };
const admin = new pg.Pool({ ...connection, database:'postgres' });
const db = new pg.Pool({ ...connection, database:name });
const groups = ['[GB] first.txt','[GB] mixed.csv','[IT] first.txt','[GB] concurrent.txt','[GB] renamed-concurrent.txt']
  .map((name, index) => ({ id:index+1, name, parentId:0 }));
const accounts = new Map();
const writes = [];
let apiRequests = 0;
let allowSecond = false;
let nativeDesktopFailure = true;
const api = createServer(async (request,response) => {
  apiRequests++;
  const url = new URL(request.url,'http://127.0.0.1');
  const params = url.searchParams;
  let code = 0;
  let values = [];
  switch (url.pathname) {
    case '/accountList': values = [...accounts.values()]; break;
    case '/groupList': values = groups; break;
    case '/accountSet': {
      const email = params.get('email');
      const setGroups = params.get('groups');
      if (setGroups) {
        accounts.get(email).groups = setGroups.split('|').map(name => groups.find(group => group.name === name).id);
        writes.push(['group',email]);
      } else if (email === 'second@example.invalid' && !allowSecond) {
        code = 7;
      } else {
        accounts.set(email,{email,groups:[],username:email});
        writes.push(['account',email]);
      }
      break;
    }
    case '/native-desktop':
      code = nativeDesktopFailure ? 7 : 0;
      nativeDesktopFailure = false;
      break;
    default: response.writeHead(404).end(); return;
  }
  response.setHeader('content-type','application/json');
  response.end(JSON.stringify({code,data:{total:values.length,value:values}}));
});
await new Promise(resolve => api.listen(0,'127.0.0.1',resolve));
const base = 'http://127.0.0.1:' + api.address().port;
const entry = path.join(directory,'native-fixture.cjs');
const appPath = process.cwd();
const fixtureClient = path.join(directory, 'BHMailer.exe');
await writeFile(fixtureClient, '');
await writeFile(entry,`
  const cp=require('node:child_process'), fs=require('node:fs/promises'), {promisify}=require('node:util');
  const real=promisify(cp.execFile);
  const mocked=(...args)=>cp.spawn(...args);
  mocked[promisify.custom]=async (file,args,options)=>{
    const command = JSON.parse(options?.env?.AUTOVINTED_NATIVE_COMMAND ?? '{}');
    if(command.script?.endsWith('find-windows-client.ps1')) {
      return { stdout: JSON.stringify({ running: [${JSON.stringify(fixtureClient)}], installed: [] }) };
    }
    if(!command.script?.endsWith('run-xinlan-settings.ps1')) return real(file,args,options);
    const request=command.parameters.VerifyGroupRequest;
    let receipt;
    if(request){
      const sample=JSON.parse(await fs.readFile(request,'utf8'));
      const response=await fetch(${JSON.stringify(base+'/native-desktop')});
      const {code}=await response.json();
      receipt={ok:code===0,source:'live-group-controls',actionMethod:'win32-background',
        group:sample.group,displayPreferenceRestored:true,matched:code===0,groupCount:sample.members.length,listCount:sample.members.length};
    } else {
      const enabled=['chkAutoSetAux','chkAutoVerifyEmail','chkAutoFindAuxEmail'];
      const disabled=['chkSkipSetProofEmail','chkAutoSetPhone','chkAutoVerifySMS','chkAutoFindPhone','chkOpenPOPIMAP','chkGetProfile'];
      receipt={ok:true,source:'live-controls',checklist:[...enabled.map(id=>({id,checked:1})),...disabled.map(id=>({id,checked:0}))],
        forwarding:'不处理',keepForward:{enabled:false},httpApiEnabled:true};
    }
    await fs.writeFile(command.parameters.Result,JSON.stringify(receipt));
    return {stdout:'',stderr:''};
  };
  cp.execFile=mocked;
  require('node:module').syncBuiltinESMExports();
  require('electron').app.setAppPath(${JSON.stringify(appPath)});
  import(${JSON.stringify(pathToFileURL(path.join(appPath,'dist-electron/main.js')).href)});
`);
let app;
let created = false;
try {
  await admin.query('CREATE DATABASE '+name);
  created = true;
  app = await electron.launch({executablePath:electronPath,args:['--user-data-dir='+path.join(directory,'profile'),entry],
    env:{...process.env,VINTED_DESKTOP_DB_PORT:String(connection.port),VINTED_DESKTOP_DATABASE:name,VITE_DEV_SERVER_URL:'',
      AUTOVINTED_ACCEPTANCE_MODE:'1',
      VINTED_XINLAN_UI_RECEIPT_DIR:path.join(directory,'native-fixture-receipts'),
      AUTOVINTED_XINLAN_UI_PYTHON:process.execPath,
      XINLAN_BHMAILER_BASE:base,XINLAN_BHMAILER_UID:'fixture',XINLAN_BHMAILER_SIGN:'fixture'}});
  const page=await app.firstWindow();
  await page.getByLabel('邮箱账号',{exact:true}).click();
  await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  await db.query("INSERT INTO countries VALUES ('IT','意大利')");
  await page.reload();
  await page.getByLabel('邮箱账号',{exact:true}).click();
  const good='first@example.invalid----fixture-pass----fixture-key';
  const second='second@example.invalid----fixture-pass----fixture-key';
  const first=good+'\n'+good.toUpperCase()+'\n'+second;
  const selector=page.getByRole('button',{name:'导入 TXT',exact:true});
  const dropTarget=page.locator('.mail-accounts-table');
  const dropFiles=async (files, outcome='drop') => {
    const dataTransfer=await page.evaluateHandle(files => {
      const transfer=new DataTransfer();
      for (const {name, text} of files) transfer.items.add(new File([text],name));
      return transfer;
    },files);
    try {
      await dropTarget.dispatchEvent('dragenter',{dataTransfer});
      await expect(page.getByText('松开文件开始导入',{exact:true})).toBeVisible();
      await dropTarget.getByRole('columnheader').first().dispatchEvent('dragenter',{dataTransfer});
      await dropTarget.dispatchEvent('dragleave',{dataTransfer});
      await expect(page.getByText('松开文件开始导入',{exact:true})).toBeVisible();
      await dropTarget.getByRole('columnheader').first().dispatchEvent(outcome,{dataTransfer});
      await expect(page.locator('.mail-drop-overlay')).toHaveCount(0);
    } finally {
      await dataTransfer.dispose();
    }
  };
  const chooseFile=async (name, text) => {
    await expect(selector).toBeEnabled();
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),selector.click()]);
    await picker.setFiles({name,mimeType:'text/plain',buffer:Buffer.from(text)});
  };
  const upload=async (name, text, summary) => {
    await chooseFile(name,text);
    await expect(page.locator('.message-summary')).toContainText(summary,{timeout:30_000});
    await expect(selector).toBeEnabled();
  };
  const formatDialog=page.getByRole('dialog',{name:'导入格式示例'});
  const importError=page.locator('.import-message');
  const revision=execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim();
  const evidence=async (action, outcome) => {
    const screenshot=path.join(directory,action+'.png');
    await page.screenshot({path:screenshot});
    console.log('EVIDENCE '+JSON.stringify({action, outcome, screenshot, country:'GB', codeVersion:revision+' + working tree',
      scenario:'isolated Electron UI with simulated Xinlan', account:null, boundWindow:null}));
  };
  const closeImportError=async () => {
    await formatDialog.getByRole('button',{name:'知道了'}).click();
    await expect(formatDialog).toHaveCount(0);
    await importError.getByRole('button',{name:'关闭导入错误提示'}).click();
  };
  const invalidText=good+'\n\nbad@example.invalid----missing-field';
  await page.setViewportSize({width:1100,height:740});
  await page.getByRole('button',{name:'格式示例',exact:true}).click();
  await expect(formatDialog.getByText(/demo@example.com----/)).toBeVisible();
  await expect(formatDialog.getByText(/demo@example.com,"Example,Pass123"/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(formatDialog).toHaveCount(0);
  await dropFiles([{name:'left.txt',text:good}],'dragleave');
  await dropFiles([{name:'one.txt',text:good},{name:'two.txt',text:second}]);
  await expect(importError).toContainText('每次只能导入一个文件');
  await evidence('multiple-files', 'Multiple files rejected and drag highlight cleared');
  await importError.getByRole('button',{name:'关闭导入错误提示'}).click();
  await dropFiles([{name:'renamed.xlsx',text:good}]);
  await expect(importError).toContainText('文件类型不支持');
  await expect(formatDialog).toBeVisible();
  await evidence('unsupported-file', 'Unsupported extension shows a top message and examples');
  await closeImportError();
  await dropFiles([{name:'bad.txt',text:invalidText}]);
  await expect(importError).toContainText('第 3 行');
  const dropError=await importError.locator('span').innerText();
  await expect(formatDialog).toBeVisible();
  await evidence('invalid-row', 'Drop rejects the entire file and reports physical line 3');
  await closeImportError();
  await chooseFile('bad.txt',invalidText);
  await expect(importError.locator('span')).toHaveText(dropError);
  await expect(formatDialog).toBeVisible();
  await closeImportError();
  await chooseFile('bad.txt',invalidText);
  await expect(formatDialog).toBeVisible();
  await closeImportError();
  await assert.rejects(page.evaluate(text => window.desktop.importEmailFile('bad.txt',text,'GB'),invalidText), /第 3 行/);
  assert.equal(apiRequests,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM email_imports')).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM email_accounts')).rows[0].n,0);
  await expect(page.locator('.message-summary')).toHaveCount(0);
  await evidence('validation-before-import', 'Picker and drop reported the same row, reselect worked, and no requests or database rows were created');
  const batch=async ()=>(await db.query("SELECT id,email_count,xinlan_sync_state FROM email_imports WHERE filename='first.txt' AND country_code='GB'")).rows[0];
  await upload('first.txt',first,'新增 2 个邮箱，跳过 1 条重复记录，续同步 0 个邮箱');
  const original=await batch();
  assert.equal(original.xinlan_sync_state,'pending');
  const firstId=(await db.query("SELECT id FROM email_accounts WHERE email='first@example.invalid'")).rows[0].id;
  await db.query("UPDATE email_accounts SET enabled=false WHERE id=$1",[firstId]);
  allowSecond=true;
  nativeDesktopFailure=true;
  await upload('renamed.txt',first,'续同步 2 个邮箱');
  assert.equal((await batch()).xinlan_sync_state,'api-verified');
  const previousWrites=writes.slice();
  await upload('renamed-again.txt',first,'桌面分组已核对 2 个');
  assert.deepEqual(writes,previousWrites);
  assert.deepEqual(await batch(),{...original,xinlan_sync_state:'done'});
  await upload('renamed-complete.txt',first,'原批次 #'+original.id+' 已存在');
  assert.deepEqual(writes,previousWrites);
  await upload('all-existing.txt',second+'\n'+good,'新增 0 个邮箱，跳过 2 条重复记录');
  assert.deepEqual(writes,previousWrites);
  const csvFile=path.join(directory,'mixed.csv');
  await writeFile(csvFile,'FIRST@EXAMPLE.INVALID,fixture-pass,fixture-key\nthird@example.invalid,"fixture,pass",fixture-key');
  const cdp=await app.context().newCDPSession(page);
  try {
    const bounds=await dropTarget.getByRole('columnheader').first().boundingBox();
    assert.ok(bounds);
    const coordinates={x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};
    const data={items:[],files:[csvFile],dragOperationsMask:1};
    await cdp.send('Input.dispatchDragEvent',{type:'dragEnter',...coordinates,data});
    await cdp.send('Input.dispatchDragEvent',{type:'dragOver',...coordinates,data});
    await expect(page.getByText('松开文件开始导入',{exact:true})).toBeVisible();
    await evidence('file-drag-highlight', 'Chromium file drag over the table activates the full account area');
    await cdp.send('Input.dispatchDragEvent',{type:'drop',...coordinates,data});
    await expect(page.locator('.mail-drop-overlay')).toHaveCount(0);
  } finally {
    await cdp.detach();
  }
  await expect(page.locator('.message-summary')).toContainText('新增 1 个邮箱，跳过 1 条重复记录',{timeout:30_000});
  await expect(selector).toBeEnabled();
  const third=(await db.query("SELECT fields->'shop_email_password'->>'value' AS password FROM email_accounts WHERE email='third@example.invalid'")).rows[0];
  assert.equal(third.password,'fixture,pass');
  await expect(page.getByRole('cell',{name:'third@example.invalid',exact:true})).toBeVisible();
  await evidence('csv-drop-completed', 'CSV dropped onto the table, deduplicated, archived, synced and read back');
  assert.deepEqual((await db.query("SELECT id,enabled FROM email_accounts WHERE email='first@example.invalid'")).rows,[{id:firstId,enabled:false}]);
  assert.deepEqual(accounts.get('first@example.invalid').groups,[1]);
  assert.equal((await db.query('SELECT count(*)::int n FROM email_imports')).rows[0].n,2);
  await assert.rejects(db.query("INSERT INTO email_accounts(import_id,country_code,email) VALUES($1,'GB',$2)",[original.id,'\tFIRST@EXAMPLE.INVALID\u00A0']),
    {code:'23505',constraint:'email_accounts_country_email_unique'});
  await assert.rejects(db.query("INSERT INTO email_imports(filename,country_code,source_contents) SELECT 'copy.txt',country_code,source_contents FROM email_imports WHERE id=$1",[original.id]),
    {code:'23505',constraint:'email_imports_country_source_unique'});
  const parallel=await page.evaluate(async ()=>{
    const text='parallel@example.invalid----fixture-pass----fixture-key';
    return Promise.all([window.desktop.importEmailFile('concurrent.txt',text,'GB'),window.desktop.importEmailFile('renamed-concurrent.txt',text,'GB')]);
  });
  assert.deepEqual(parallel.map(r=>r.imported).sort(),[0,1]);
  assert.equal(writes.filter(([method,email])=>method==='account'&&email==='parallel@example.invalid').length,1);
  await page.getByRole('combobox',{name:'国家',exact:true}).click();
  await page.getByRole('option',{name:'意大利',exact:true}).click();
  await page.getByLabel('邮箱账号',{exact:true}).click();
  await upload('first.txt',first,'新增 2 个邮箱，跳过 1 条重复记录');
  assert.deepEqual((await db.query("SELECT country_code,count(*)::int n FROM email_accounts GROUP BY country_code ORDER BY country_code")).rows,
    [{country_code:'GB',n:4},{country_code:'IT',n:2}]);
  assert.ok(writes.filter(([method])=>method==='account').length===4);
  const screenshot=path.join(directory,'complete.png');
  await page.screenshot({path:screenshot});
  console.log('PASS actual desktop import entry with isolated database and Xinlan fixture',screenshot);
} finally {
  await app?.close().catch(()=>{});
  api.closeAllConnections();
  api.close();
  await db.end();
  if(created) await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
  await admin.end();
}
