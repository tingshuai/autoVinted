// Real Electron queue entry, eligible online accounts and actual USB phones.
// Never substitutes mock stages, reuses historical success or resubmits an
// accepted registration. Long-running process is polled by its live shell handle.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import electronPath from 'electron';
import {_electron as electron} from 'playwright';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {registrationEligibility} from '../dist-electron/registration-eligibility.js';

const directory='D:/CodexData/CodexDownloads/ios-network-evidence';
await mkdir(directory,{recursive:true});
const profile=await mkdtemp(directory+'/full-profile-');
const endpoint='https://43.139.54.101/api/v1';
const login=await onlineLoginStore(process.env.APPDATA+'/autovinted',endpoint).read();
assert.ok(login.username&&login.password,'Existing authorized desktop login is required');
const phoneCount=Number(process.env.AUTOVINTED_IOS_LIVE_PHONE_COUNT??2);
assert.ok([1,2].includes(phoneCount));
const devices=(process.env.AUTOVINTED_IOS_LIVE_DEVICES?.split(',')??['00008030-00192D4402D9802E','00008101-000A4D4C116A001E']).slice(0,phoneCount);
assert.equal(devices.length,phoneCount);
const trial=new Date().toISOString().replaceAll(/[:.]/g,'-');
let app,page;
const receipt={profile,startedAt:new Date().toISOString(),entry:'workbench iOS 启动',
  devices,peakRunning:0,twoPhoneRealConcurrencyTested:false,tasks:{}};
const save=()=>writeFile(directory+'/full-live-'+trial+'.json',JSON.stringify(receipt,null,2));
try{
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+profile,'.'],cwd:process.cwd(),
    env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:'',AUTOVINTED_ACCEPTANCE_MODE:'1',
      VINTED_TEST_DB_URL:'http://127.0.0.1:8765'}});
  page=await app.firstWindow();
  await page.locator('input[autocomplete="username"]').fill(login.username);
  await page.locator('input[autocomplete="current-password"]').fill(login.password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'iOS 启动',exact:true}).waitFor({timeout:60000});
  const inventory=await page.evaluate(()=>window.desktop.getIosDevices());
  for(const udid of devices)assert.ok(inventory.devices.some(d=>d.udid===udid&&!d.occupied),'Required phone must be connected and free: '+udid);
  const {emails}=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const eligible=emails.filter(a=>a.enabled&&!a.bitbrowser_window_id&&[null,'ios'].includes(a.registration_route)&&registrationEligibility(a.fields)==='eligible');
  const requested=(process.env.AUTOVINTED_IOS_LIVE_ACCOUNT_IDS??process.env.AUTOVINTED_IOS_LIVE_ACCOUNT_ID??'').split(',').filter(Boolean).map(Number);
  const selected=requested.length?requested.map(id=>eligible.find(a=>Number(a.id)===id)):eligible.slice(0,phoneCount);
  assert.ok(selected.length===phoneCount&&selected.every(Boolean),'Explicitly unregistered eligible accounts are required');
  const accountIds=selected.map(a=>Number(a.id));receipt.accountIds=accountIds;
  const previousIds=await page.evaluate(async ds=>Promise.all(ds.map(d=>window.desktop.lastIosTaskThree(d,'GB'))),devices);
  receipt.previousIds=previousIds;
  if(process.env.AUTOVINTED_IOS_LIVE_EXPLICIT_DEVICE==='1'){
    assert.equal(phoneCount,1);
    receipt.entry='desktop complete iOS start IPC for explicitly selected test device';
    await page.evaluate(({udid,id})=>window.desktop.startIosTaskThree(udid,id,'GB'),{udid:devices[0],id:accountIds[0]});
  }else{
  const added=await page.evaluate(ids=>window.desktop.addToWorkbenchQueue(ids.map(String),'GB'),accountIds);
  assert.equal(added.added,phoneCount,'All selected accounts must enter the actual workbench queue');
  await page.getByRole('combobox',{name:'并发上限',exact:true}).click();
  await page.getByRole('option',{name:String(phoneCount),exact:true}).click();
  await page.getByRole('button',{name:'iOS 启动',exact:true}).click();
  }
  await save();console.log(JSON.stringify({started:true,accountIds,devices,profile,trial}));
  let previous='';
  while(true){
    for(const udid of devices){
      const jobId=await page.evaluate(d=>window.desktop.lastIosTaskThree(d,'GB'),udid);
      if(!jobId||previousIds.includes(jobId))continue;
      const task=await page.evaluate(id=>window.desktop.readIosTaskThree(id),jobId);
      if(task&&accountIds.includes(Number(task.job.account_id)))receipt.tasks[udid]={jobId,...task};
    }
    const tasks=Object.values(receipt.tasks);
    receipt.peakRunning=Math.max(receipt.peakRunning,tasks.filter(t=>t.job.status==='running').length);
    receipt.twoPhoneRealConcurrencyTested=receipt.peakRunning>=2;
    {
      const state=JSON.stringify(tasks.map(t=>({id:t.jobId,status:t.job.status,phase:t.job.phase,network:t.job.network_state,
        stages:Object.fromEntries(Object.entries(t.runs).map(([phase,r])=>[phase,{status:r.run.status,steps:r.steps.length}]))})));
      if(state!==previous){console.log(state);previous=state;await save();}
      if(tasks.length===phoneCount&&tasks.every(t=>t.job.status!=='running'&&['released','blocked'].includes(t.job.network_state))){
        receipt.endedAt=new Date().toISOString();
        receipt.networkReleased=tasks.every(t=>t.job.network_state==='released');
        receipt.fullFlowPassed=tasks.every(t=>t.job.status==='passed'&&['task-one','task-two','task-three'].every(p=>t.runs[p]?.run.status==='passed'))&&receipt.networkReleased;
        receipt.onlineAccounts=(await page.evaluate(()=>window.desktop.listEmailAccounts('GB'))).emails
          .filter(a=>accountIds.includes(Number(a.id))).map(a=>({id:a.id,registration_route:a.registration_route,ios_device_udid:a.ios_device_udid,
            network_config_row:a.network_config_row,registration_confirmed:a.fields?.registration_confirmed?.value,shop_status:a.fields?.shop_status?.value}));
        receipt.phoneGatePassed=receipt.fullFlowPassed&&receipt.onlineAccounts.every(a=>a.shop_status==='待验证手机号'
          &&a.registration_confirmed==='true'&&devices.includes(a.ios_device_udid));
        receipt.bannedOutcomeHandled=tasks.some(t=>t.runs['task-three']?.run.result_code==='account_ban_handled');
        await page.screenshot({path:directory+'/full-live-'+trial+'-terminal.png',fullPage:true});await save();
        console.log(JSON.stringify({terminal:true,accountIds,peakRunning:receipt.peakRunning,fullFlowPassed:receipt.fullFlowPassed}));
        break;
      }
    }
    await page.waitForTimeout(3000);
  }
  await app.close();app=undefined;
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+profile,'.'],cwd:process.cwd(),
    env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:'',AUTOVINTED_ACCEPTANCE_MODE:'1',
      VINTED_TEST_DB_URL:'http://127.0.0.1:8765'}});
  page=await app.firstWindow();
  await page.locator('input[autocomplete="username"]').fill(login.username);
  await page.locator('input[autocomplete="current-password"]').fill(login.password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'iOS 启动',exact:true}).waitFor({timeout:60000});
  receipt.restartReadback=[];
  for(const task of Object.values(receipt.tasks)){
    const after=await page.evaluate(id=>window.desktop.readIosTaskThree(id),task.jobId);
    assert.equal(after.job.status,task.job.status);
    assert.equal(after.job.network_state,task.job.network_state);
    assert.deepEqual(after.job.recorder_runs,task.job.recorder_runs);
    receipt.restartReadback.push({id:task.jobId,status:after.job.status,network_state:after.job.network_state,recorder_runs:after.job.recorder_runs});
  }
  receipt.restartVerified=true;await save();
  console.log(JSON.stringify({restartVerified:true,trial}));
}catch(error){receipt.error=String(error);if(page)await page.screenshot({path:directory+'/full-live-'+trial+'-error.png',fullPage:true}).catch(()=>{});await save();console.error(error);process.exitCode=1;}
finally{
  // app.close performs the product drain. Never kill an active phone job to turn
  // an observation timeout into a terminal result.
  if(app)await app.close();
}
