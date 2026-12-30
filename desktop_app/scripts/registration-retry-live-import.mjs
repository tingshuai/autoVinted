// Import the user-designated file through the actual desktop UI and read back
// the online batch. Credentials stay in memory and are never printed.
import assert from 'node:assert/strict';
import {mkdtemp, readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {_electron as electron} from 'playwright';
import electronPath from 'electron';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';

const file=process.argv[2];
assert.ok(file,'A user-designated source file is required');
const bytes=await readFile(file);
const profile=await mkdtemp('D:/CodexData/CodexDownloads/registration-retry-acceptance/live-profile-');
const login=await onlineLoginStore(process.env.APPDATA+'/autovinted','https://43.139.54.101/api/v1').read();
assert.ok(login.username&&login.password,'Saved desktop login is unavailable');
let app;
try {
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+profile,'.'],
    env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:'',AUTOVINTED_ACCEPTANCE_MODE:'1',
      VINTED_TEST_DB_URL:'http://127.0.0.1:8765'}});
  const page=await app.firstWindow();
  await page.locator('input[autocomplete="username"]').fill(login.username);
  await page.locator('input[autocomplete="current-password"]').fill(login.password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'iOS 启动',exact:true}).waitFor({timeout:60000});
  await page.getByLabel('邮箱账号',{exact:true}).click();
  await page.evaluate(()=>{window.__retryImportProgress=[];window.desktop.onImportProgress(p=>window.__retryImportProgress.push(p));});
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'导入 TXT',exact:true}).click();
  await (await chooser).setFiles(file);
  await page.waitForFunction(()=>window.__retryImportProgress.some(p=>p.step==='readback'&&p.status==='done') ||
    window.__retryImportProgress.some(p=>p.status==='failed'),null,{timeout:60000});
  const progress=await page.evaluate(()=>window.__retryImportProgress);
  assert.ok(!progress.some(p=>p.status==='failed'),'Online import failed');
  const inventory=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const group=inventory.imports.find(i=>i.filename===basename(file));
  const accounts=inventory.emails.filter(a=>String(a.import_id)===String(group?.id));
  console.log(JSON.stringify({country:'GB',sourceBytes:bytes.length,importId:group?.id??null,
    batchAccounts:accounts.map(a=>({id:a.id,status:a.fields.shop_status?.value,route:a.registration_route,
      hasStorePassword:!!a.fields.shop_password?.value,confirmed:a.fields.registration_confirmed?.value==='true'}))}));
} finally {await app?.close().catch(()=>{});}
