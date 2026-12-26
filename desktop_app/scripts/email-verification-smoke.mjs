import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { verifyRegistrationEmail, requestVintedEmailCode, authenticatorCode, confirmVerifiedEmail } from '../dist-electron/email-verification.js';
import { XinlanMailbox } from '../dist-electron/adapters.js';
import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';
import { mkdtemp } from 'node:fs/promises';

const previousFetch = globalThis.fetch;
const profile = await mkdtemp('D:/CodexData/CodexDownloads/email-code-fixture-');
process.env.VINTED_SCENARIO_SCREENSHOT_DIR=profile+'/scenario-evidence';
const app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir='+profile, 'scripts/browser-fixture.cjs'] });
try {
  await app.firstWindow();
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const win = new BrowserWindow({ show: true });
    void win.loadURL('about:blank');
  });
  const page = await opened;
  page.context().newPage = async () => {
    const opened = app.waitForEvent('window');
    await app.evaluate(({BrowserWindow}) => {const win=new BrowserWindow({show:true});void win.loadURL('about:blank');});
    return opened;
  };
  page.setDefaultTimeout(10000);
  assert.equal(authenticatorCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082');

  let scenario = 'valid';
  let submissions = 0;
  let mailCalls = 0;
  let settingsConfirmed = false;
  globalThis.fetch = async (url) => {
    mailCalls++;
    assert.match(String(url), /checkMail/);
    assert.match(String(url), /fixture%40outlook\.com/);
    if (scenario === 'empty') return Response.json({ code: 7, msg: 'none' });
    const body=scenario==='multi'?'verification code:111111 verification code:222222':'Use this code to verify your email address on Vinted:123456This one-time use code will expire in 30 minutes.';
    return Response.json({ code: 0, data: { result: `fixture@outlook.com||no-reply@vinted.co.uk||fixture@outlook.com||unused||Verify your email||${body}`, id: 'x', time: Date.now() } });
  };

  await page.context().route('https://**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'www.vinted.co.uk') {
      if (url.pathname === '/settings/account') return route.fulfill({contentType:'text/html; charset=utf-8',body:scenario==='wrong-after' ? '<h1>Account settings</h1><p>other@outlook.com</p><p>Contact fixture@outlook.com.example.invalid</p><p>Phone number</p>' : `<h1>Account settings</h1><p>fixture@outlook.com</p><p>Phone number</p>${scenario==='still-pending' || scenario==='settings'&&!settingsConfirmed ? '<p>You haven’t confirmed your email.</p><button>Confirm email</button>' : '<p>Add your phone number</p>'}`});
      if (url.pathname === '/users/verification/email_code' && url.searchParams.get('view') === 'notReceiveEmail') return route.fulfill({contentType:'text/html; charset=utf-8',body:'<input name="email" type="email" value="fixture@outlook.com"><button onclick="location.href=\'/users/verification/email_code?view=enterCode\'">Resend verification code</button>'});
      if (url.pathname === '/users/verification/phone') {
        submissions++;
        if(scenario==='settings') settingsConfirmed=true;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>Add phone number</h1>' });
      }
      const email = scenario === 'mailbox' ? 'other@example.invalid' : 'fixture@outlook.com';
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<p>${email}</p>${scenario === 'settings' ? '<header><input name="search_text"></header><main><input name="code" autocomplete="one-time-code"></main><a href="/users/verification/email_code?view=notReceiveEmail">Didn’t receive our email?</a>' : scenario === 'ambiguous' ? '<input name="code"><input name="code">' : '<input>'}<button onclick="location.href='/users/verification/phone'">Verify</button>`,
      });
    }
    return route.abort();
  });

  const mailbox = new XinlanMailbox('https://bsh.bhdata.com:30015/bhmailer', 'mock-sign');
  const run = () => verifyRegistrationEmail(page, {
    email: 'fixture@outlook.com',
    platformUrl: 'https://www.vinted.co.uk/',
    timeoutMs: 2500,
    mailbox,
    requestedAfter: Date.now()-1000,
  }, async (_name, operation) => operation());

  await page.goto('https://www.vinted.co.uk/users/verification/email');
  await page.locator('input').evaluate(input=>input.setAttribute('autocomplete','one-time-code'));
  const readyCapture=await scenarioScreenshot(page,{fixture:true});
  assert.equal(readyCapture.scenario,'email-code-entry');
  await page.setContent('<html><body><p>Loading verification</p></body></html>');
  const loadingCapture=await scenarioScreenshot(page,{fixture:true});
  assert.equal(loadingCapture.scenario,'email-code');
  assert.notEqual(loadingCapture.screenshot,readyCapture.screenshot,'Loading page must not occupy the ready-code screenshot');
  await page.goto('https://www.vinted.co.uk/users/verification/email');
  const firstCapture=await scenarioScreenshot(page,{fixture:true},'fixture-dedup');
  const repeatedCapture=await scenarioScreenshot(page,{fixture:true},'fixture-dedup');
  assert.equal(firstCapture.reused,false);
  assert.equal(repeatedCapture.reused,true);
  assert.equal(firstCapture.screenshot,repeatedCapture.screenshot);
  console.log('Verify valid code fixture');
  await run();
  assert.equal(submissions, 1);
  assert.equal(new URL(page.url()).pathname, '/users/verification/phone');
  assert.ok(mailCalls >= 1);
  scenario='settings';
  await page.goto('https://www.vinted.co.uk/users/verification/email_code?view=enterCode');
  const requestTime=await requestVintedEmailCode(page,'fixture@outlook.com','https://www.vinted.co.uk/');
  assert.ok(Number.isFinite(requestTime));
  assert.equal(new URL(page.url()).searchParams.get('view'),'enterCode');
  scenario='valid';

  for (const failure of ['empty', 'multi', 'mailbox']) {
    scenario = failure;
    mailCalls = 0;
    await page.goto('https://www.vinted.co.uk/users/verification/email');
    await assert.rejects(run);
    assert.equal(submissions, 1, 'Invalid mailbox/message must never submit a code');
  }
  scenario = 'settings';
  await page.goto('https://www.vinted.co.uk/');
  await verifyRegistrationEmail(page, {email:'fixture@outlook.com',platformUrl:'https://www.vinted.co.uk/',timeoutMs:2500,mailbox,openFromConfirmedSettings:true},async(_name,operation)=>operation());
  assert.equal(submissions,2,'Confirmed settings must open email verification and ignore header search');
  scenario = 'ambiguous';mailCalls=0;
  await page.goto('https://www.vinted.co.uk/users/verification/email');
  await assert.rejects(run,/输入框不唯一/);
  assert.equal(mailCalls,0,'Ambiguous form must not spend a mailbox API request');
  scenario = 'empty';mailCalls=0;
  await page.goto('https://www.vinted.co.uk/users/verification/email');
  await assert.rejects(()=>verifyRegistrationEmail(page,{email:'fixture@outlook.com',platformUrl:'https://www.vinted.co.uk/',timeoutMs:30000,maxMailRequests:2,mailbox,requestedAfter:Date.now()-1000},async(_name,operation)=>operation()));
  assert.equal(mailCalls,2,'Real verification need still respects the configured request budget');
  mailCalls=0;
  await page.goto('https://www.vinted.co.uk/main/banned');
  await assert.rejects(()=>verifyRegistrationEmail(page,{email:'fixture@outlook.com',platformUrl:'https://www.vinted.co.uk/',mailbox,openFromConfirmedSettings:true},async(_name,operation)=>operation()),/已封禁/);
  assert.equal(mailCalls,0,'Known banned accounts must not request a code or navigate into recovery');
  for(scenario of ['still-pending','wrong-after']) {
    await page.goto('https://www.vinted.co.uk/users/verification/email');
    await assert.rejects(run,scenario==='still-pending'?/未确认邮箱验证完成/:/登录邮箱与绑定账号不一致/);
  }
  assert.equal(submissions,4,'Each explicit attempt submits exactly once, even if post-check fails');
  scenario='valid';
  await page.goto('https://www.vinted.co.uk/main/banned');
  await assert.rejects(()=>confirmVerifiedEmail(page,'fixture@outlook.com','https://www.vinted.co.uk/'),/封禁/);
  assert.equal(page.context().pages().filter(tab => tab.url().includes('outlook')).length, 0);
  console.log('PASS Xinlan valid, empty, multi-code, mailbox mismatch, settings recovery, search exclusion, ambiguous form without API, request budget and no Outlook tabs');
} finally {
  globalThis.fetch = previousFetch;
  await app.close();
}
