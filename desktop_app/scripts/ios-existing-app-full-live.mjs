// Observe the real complete iOS start in an already signed-in source app.
// All phone work belongs to the product worker; this harness issues no phone
// controls and never re-logins, re-registers, or closes the user's application.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {registrationEligibility} from '../dist-electron/registration-eligibility.js';
const accountId=Number(process.argv[2]);assert.ok(Number.isSafeInteger(accountId)&&accountId>0);
const udid='00008101-000A4D4C116A001E',country='GB';
const root='D:/CodexData/CodexDownloads/ios-network-evidence';
const trial=new Date().toISOString().replaceAll(/[:.]/g,'-');
const receipt={trial,startedAt:new Date().toISOString(),accountId,udid,country,
  entry:'already-signed-in source app complete iOS start IPC',managedRecorder:true,
  harnessPhoneControls:0,task:null};
const save=()=>writeFile(root+'/existing-app-full-'+trial+'.json',JSON.stringify(receipt,null,2));
const browser=await chromium.connectOverCDP(process.env.AUTOVINTED_IOS_LIVE_CDP??'http://127.0.0.1:9457');
let page;
try{
  page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));assert.ok(page);
  assert.equal((await page.evaluate(()=>window.desktop.onlineStatus())).authenticated,true,
    'An already-signed-in source app is required');
  const inventory=await page.evaluate(()=>window.desktop.getIosDevices());
  assert.ok(inventory.devices.some(d=>d.udid===udid&&!d.occupied),'The second phone must be connected and actually free');
  const {emails}=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const account=emails.find(a=>Number(a.id)===accountId);
  assert.ok(account?.enabled&&!account.bitbrowser_window_id&&[null,'ios'].includes(account.registration_route)
    &&registrationEligibility(account.fields)==='eligible','A conclusively unregistered eligible account is required');
  receipt.previousJobId=await page.evaluate(d=>window.desktop.lastIosTaskThree(d,'GB'),udid);
  await page.evaluate(({udid,accountId})=>window.desktop.startIosTaskThree(udid,accountId,'GB'),{udid,accountId});
  await save();console.log(JSON.stringify({started:true,trial,accountId,udid}));
  let previous='';
  while(true){
    const id=await page.evaluate(d=>window.desktop.lastIosTaskThree(d,'GB'),udid);
    if(id&&id!==receipt.previousJobId){
      const task=await page.evaluate(id=>window.desktop.readIosTaskThree(id),id);
      assert.equal(Number(task.job.account_id),accountId);assert.equal(task.job.udid,udid);
      receipt.task=task;receipt.jobId=id;
      const state=JSON.stringify({jobId:id,status:task.job.status,network:task.job.network_state,
        stages:Object.fromEntries(Object.entries(task.runs).map(([k,v])=>[k,{status:v.run.status,steps:v.steps.length,
          lastAction:v.steps.at(-1)?.action,lastStatus:v.steps.at(-1)?.status,
          ...(v.steps.at(-1)?.error_message?{error:v.steps.at(-1).error_message}:{})}]))});
      if(state!==previous){console.log(state);previous=state;await save();}
      // A blocked lease is still occupied. Let the product recovery finish;
      // an observation timeout is never treated as physical disconnection.
      if(task.job.status!=='running'&&task.job.network_state==='released')break;
    }
    await page.waitForTimeout(3000);
  }
  const after=await page.evaluate(id=>window.desktop.readIosTaskThree(id),receipt.jobId);
  assert.equal(after.job.status,receipt.task.job.status);assert.equal(after.job.network_state,'released');
  receipt.task=after;
  const {emails:updated}=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const saved=updated.find(a=>Number(a.id)===accountId);
  receipt.account={id:saved.id,shopStatus:saved.fields.shop_status?.value,
    registrationConfirmed:saved.fields.registration_confirmed?.value,udid:saved.ios_device_udid,
    networkRow:saved.network_config_row};
  receipt.flowPassed=after.job.status==='passed'&&['task-one','task-two','task-three',...(after.runs.appeal?['appeal']:[])]
    .every(k=>after.runs[k]?.run.status==='passed');
  receipt.appealCompleted=receipt.flowPassed&&after.runs.appeal?.run.status==='passed'
    &&after.job.evidence?.ios_appeal?.confirmed===true&&receipt.account.shopStatus==='已申诉';
  receipt.bannedOutcomeHandled=after.runs['task-three']?.run.result_code==='account_ban_handled';
  receipt.phoneGatePassed=receipt.flowPassed&&!receipt.bannedOutcomeHandled&&receipt.account.shopStatus==='待验证手机号'
    &&receipt.account.registrationConfirmed==='true'&&receipt.account.udid===udid;
  receipt.liveReadbackVerified=true;receipt.endedAt=new Date().toISOString();
  await page.screenshot({path:root+'/existing-app-full-'+trial+'-terminal.png',fullPage:true});await save();
  console.log(JSON.stringify({terminal:true,jobId:receipt.jobId,accountId,flowPassed:receipt.flowPassed,
    phoneGatePassed:receipt.phoneGatePassed,bannedOutcomeHandled:receipt.bannedOutcomeHandled,
    appealCompleted:receipt.appealCompleted,account:receipt.account}));
}catch(error){
  receipt.error=String(error);await save();console.error(error);process.exitCode=1;
}finally{await browser.close();}
