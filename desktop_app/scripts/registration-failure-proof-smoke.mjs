import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {_electron as electron} from 'playwright';
import electronPath from 'electron';
import {registerEmail} from '../dist-electron/registration.js';
import {registrationFieldPatch} from '../dist-electron/registration-result.js';
import {classifyRegistrationRetry} from '../dist-electron/registration-retry.js';

process.env.VINTED_SCENARIO_SCREENSHOT_DIR=await mkdtemp('D:/CodexData/CodexDownloads/registration-failure-fixture-');
const app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+process.env.VINTED_SCENARIO_SCREENSHOT_DIR+'/profile','scripts/browser-fixture.cjs']});
try {
  const page=await app.firstWindow();let posts=0,savedBeforeClick=false,response;
  await page.context().route(/^https?:\/\//,route=>route.abort());
  await page.context().route('https://www.vinted.co.uk/**',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='POST'&&url.pathname==='/web/api/auth/email-register') {
      posts++;assert.ok(savedBeforeClick);return route.fulfill({status:422,contentType:'application/json',body:'{}'});
    }
    if(url.pathname!=='/member/register/email')return route.fulfill({status:404,body:'not found'});
    const body=`<form><input name="login" required><input name="email" type="email" required>
      <input name="password" type="password" minlength="8" required><input id="terms" type="checkbox" required><label for="terms">I accept</label>
      <button type="submit">Continue</button></form><script>
      document.querySelector('form').onsubmit=async e=>{e.preventDefault();
        await fetch('/web/api/auth/email-register',{method:'POST'});
        document.querySelector('form').insertAdjacentHTML('beforeend','<p role="alert">Password rejected</p>');};</script>`;
    await route.fulfill({contentType:'text/html',body:`<html lang="en"><title>Vinted</title><body>${body}</body></html>`});
  });
  await page.goto('https://www.vinted.co.uk/member/register/email');
  let submitted;
  const result=await registerEmail(page,{country:'GB',platformUrl:'https://www.vinted.co.uk/',email:'fixture@example.invalid',
    onSubmissionResponse:r=>{response=r;}},async(_name,operation)=>operation(),async(value,before)=>{
      if(before){savedBeforeClick=true;submitted=value.registrationSubmittedAt;}
    });
  assert.equal(posts,1,`Registration did not reach its fixture POST: ${result.status}; ${result.remark}`);assert.equal(response?.status,422);
  assert.equal(result.registrationFailureKind,'form-rejected');assert.equal(result.registrationRejected,'form-error');
  assert.match(result.remark,/Password rejected/);
  const fields={...registrationFieldPatch(result),registration_submitted_at:{value:submitted}};
  assert.equal(classifyRegistrationRetry(fields),'eligible');
  assert.equal(classifyRegistrationRetry({...fields,registration_response_status:{value:'200'}}),'review');
  console.log('PASS intercepted registration: one POST, before-submit persistence, explicit 422 plus visible form rejection');
} finally {await app.close();}
