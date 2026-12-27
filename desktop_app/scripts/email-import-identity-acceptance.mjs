import assert from 'node:assert/strict';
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
const groups = ['[GB] first.txt','[GB] mixed.txt','[IT] first.txt','[GB] concurrent.txt','[GB] renamed-concurrent.txt']
  .map((name, index) => ({ id:index+1, name, parentId:0 }));
const accounts = new Map();
const writes = [];
let allowSecond = false;
let nativeDesktopFailure = true;
const api = createServer(async (request,response) => {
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
  const upload=async (name, text, summary) => {
    const selector=page.getByRole('button',{name:'导入 TXT',exact:true});
    await expect(selector).toBeEnabled();
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),selector.click()]);
    await picker.setFiles({name,mimeType:'text/plain',buffer:Buffer.from(text)});
    await expect(page.locator('.message-summary')).toContainText(summary,{timeout:30_000});
    await expect(selector).toBeEnabled();
  };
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
  await upload('mixed.txt',good.toUpperCase()+'\nthird@example.invalid----fixture-pass----fixture-key',
    '新增 1 个邮箱，跳过 1 条重复记录');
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
