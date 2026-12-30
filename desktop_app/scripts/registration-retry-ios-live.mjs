// Run a single user-authorized account through its real iOS row action.
// Record only identifiers and status, never mailbox or store credentials.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {_electron as electron} from 'playwright';
import electronPath from 'electron';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {classifyRegistrationRetry} from '../dist-electron/registration-retry.js';

const accountId=Number(process.argv[2]);
assert.ok(Number.isSafeInteger(accountId)&&accountId>0);
const base='D:/CodexData/CodexDownloads/registration-retry-acceptance';
const profile=await mkdtemp(base+'/ios-live-profile-');
const receiptPath=base+'/ios-live-'+accountId+'-'+Date.now()+'.json';
const receipt={accountId,country:'GB',startedAt:new Date().toISOString(),entry:'邮箱账号行 iOS 启动'};
const save=()=>writeFile(receiptPath,JSON.stringify(receipt,null,2));
const login=await onlineLoginStore(process.env.APPDATA+'/autovinted','https://43.139.54.101/api/v1').read();
assert.ok(login.username&&login.password,'Saved desktop login is unavailable');
let app;
try {
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+profile,'.'],
    env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:'',AUTOVINTED_ACCEPTANCE_MODE:'1',
      VINTED_TEST_DB_URL:''}});
  const page=await app.firstWindow();
  await page.locator('input[autocomplete="username"]').fill(login.username);
  await page.locator('input[autocomplete="current-password"]').fill(login.password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'iOS 启动',exact:true}).waitFor({timeout:60000});
  const inventory=await page.evaluate(()=>window.desktop.getIosDevices());
  const devices=inventory.devices.filter(d=>!d.occupied);
  assert.ok(devices.length,'No connected, free iPhone is available');
  const previous=await page.evaluate(async ds=>Object.fromEntries(await Promise.all(ds.map(async d=>[d,await window.desktop.lastIosTaskThree(d,'GB')]))),devices.map(d=>d.udid));
  const data=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const item=data.emails.find(a=>Number(a.id)===accountId);
  assert.ok(item?.enabled&&classifyRegistrationRetry(item.fields)==='eligible','Account is no longer eligible');
  await page.getByLabel('邮箱账号',{exact:true}).click();
  await page.evaluate(()=>{
    window.__retryNotices=[];
    new MutationObserver(()=>{const text=document.querySelector('.notice-notification')?.textContent?.trim();
      if(text&&!window.__retryNotices.includes(text))window.__retryNotices.push(text);}).observe(document.body,{subtree:true,childList:true,characterData:true});
  });
  const row=page.locator('.mail-accounts-table tbody tr').filter({has:page.getByRole('checkbox',{name:'选择账号 '+accountId,exact:true})});
  await row.getByRole('button',{name:'启动',exact:true}).click();
  await page.getByRole('menuitem',{name:'iOS 启动',exact:true}).click();
  const deadline=Date.now()+120000;
  let jobId,udid;
  while(Date.now()<deadline&&!jobId) {
    const notices=await page.evaluate(()=>window.__retryNotices);
    if(notices.length)throw new Error('iOS 启动提示：'+notices.join('；'));
    for(const device of devices) {
      const id=await page.evaluate(d=>window.desktop.lastIosTaskThree(d,'GB'),device.udid);
      if(!id||id===previous[device.udid])continue;
      const task=await page.evaluate(i=>window.desktop.readIosTaskThree(i),id);
      if(Number(task.job.account_id)===accountId){jobId=id;udid=device.udid;break;}
    }
    if(!jobId)await page.waitForTimeout(2000);
  }
  assert.ok(jobId,'No iOS job was created for the selected account');
  Object.assign(receipt,{jobId,udid});await save();
  let last='';
  for(;;) {
    const task=await page.evaluate(i=>window.desktop.readIosTaskThree(i),jobId);
    const state={status:task.job.status,phase:task.job.phase,network:task.job.network_state,
      stages:Object.fromEntries(Object.entries(task.runs).map(([name,r])=>[name,{status:r.run.status,
        result:r.run.result_code,steps:r.steps.length,recorderRunId:r.run.id}]))};
    if(JSON.stringify(state)!==last){last=JSON.stringify(state);receipt.state=state;await save();console.log(last);}
    if(task.job.status!=='running'&&['released','blocked'].includes(task.job.network_state))break;
    await page.waitForTimeout(3000);
  }
  const saved=(await page.evaluate(()=>window.desktop.listEmailAccounts('GB'))).emails.find(a=>Number(a.id)===accountId);
  receipt.account={status:saved?.fields.shop_status?.value,confirmed:saved?.fields.registration_confirmed?.value,
    route:saved?.registration_route,hasStorePassword:!!saved?.fields.shop_password?.value};
  receipt.endedAt=new Date().toISOString();await save();
  console.log(JSON.stringify({terminal:true,accountId,receiptPath,account:receipt.account}));
} catch(error) {
  receipt.error=String(error);await save();console.error(error);process.exitCode=1;
} finally {if(app)await app.close();}
