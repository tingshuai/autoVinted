// Resume a case whose complete registration start is already recorded. This
// restores the original session; it is never a replacement for a fresh test.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const accountId=Number(process.argv[2]),originalId=process.argv[3],country='GB';
assert.ok(Number.isSafeInteger(accountId)&&accountId>0);assert.match(originalId??'',/^[a-f\d-]{36}$/i);
const root='D:/CodexData/CodexDownloads/ios-post-email-appeal';
const trial=new Date().toISOString().replaceAll(/[:.]/g,'-');
const result={trial,accountId,originalId,startedAt:new Date().toISOString(),freshRegistration:false};
const save=()=>writeFile(root+'/case-resume-'+trial+'.json',JSON.stringify(result,null,2));
const browser=await chromium.connectOverCDP('http://127.0.0.1:9457');
try{
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));assert.ok(page);
  assert.equal((await page.evaluate(()=>window.desktop.onlineStatus())).authenticated,true);
  const original=await page.evaluate(id=>window.desktop.readIosTaskThree(id),originalId);
  assert.equal(Number(original.job.account_id),accountId);assert.equal(original.job.network_state,'released');
  assert.ok(['task-one','task-two','task-three'].every(k=>original.runs[k]),'Original complete start is required');
  const {jobId}=await page.evaluate(id=>window.desktop.continueIosEmailVerification(id,'GB'),accountId);
  result.jobId=jobId;await save();console.log(JSON.stringify({started:true,jobId,accountId,originalId}));
  let previous='';
  for(;;){
    const task=await page.evaluate(id=>window.desktop.readIosTaskThree(id),jobId);
    assert.equal(Number(task.job.account_id),accountId);assert.equal(task.job.udid,original.job.udid);
    result.task=task;
    const state=JSON.stringify({jobId,status:task.job.status,phase:task.job.phase,network:task.job.network_state,
      stages:Object.fromEntries(Object.entries(task.runs).map(([k,v])=>[k,{status:v.run.status,steps:v.steps.length,
        lastAction:v.steps.at(-1)?.action,lastStatus:v.steps.at(-1)?.status,error:v.steps.at(-1)?.error_message}]))});
    if(state!==previous){console.log(state);previous=state;await save();}
    if(task.job.status!=='running'&&task.job.network_state==='released')break;
    await page.waitForTimeout(3000);
  }
  const {emails}=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const account=emails.find(a=>Number(a.id)===accountId);
  result.account={id:accountId,status:account.fields.shop_status?.value,registrationConfirmed:account.fields.registration_confirmed?.value,
    emailVerified:account.fields.verification_email_completed?.value,udid:account.ios_device_udid};
  result.appealCompleted=result.task.job.evidence?.ios_appeal?.confirmed===true&&result.account.status==='已申诉';
  result.endedAt=new Date().toISOString();await save();
  console.log(JSON.stringify({terminal:true,jobId:result.jobId,appealCompleted:result.appealCompleted,account:result.account}));
}catch(error){result.error=String(error);await save();console.error(error);process.exitCode=1;}
finally{await browser.close();}
