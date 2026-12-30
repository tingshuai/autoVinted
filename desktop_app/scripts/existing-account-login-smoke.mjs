import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {_electron as electron} from 'playwright';
import electronPath from 'electron';

const compiled=process.env.AUTOVINTED_RETRY_COMPILED;
if(!compiled)throw new Error('Set AUTOVINTED_RETRY_COMPILED to the isolated compiled Electron directory');
const load=name=>import(pathToFileURL(path.join(compiled,name+'.js')).href);
const {loginAfterExistingAccount}=await load('existing-account-login');
const {loginBoundAccount}=await load('login');
process.env.VINTED_SCENARIO_SCREENSHOT_DIR=await mkdtemp('D:/CodexData/CodexDownloads/existing-login-fixture-');
const app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+process.env.VINTED_SCENARIO_SCREENSHOT_DIR+'/profile','scripts/browser-fixture.cjs']});
try {
  const page=await app.firstWindow();
  page.context().newPage=async()=>{const next=app.waitForEvent('window');
    await app.evaluate(({BrowserWindow})=>{const win=new BrowserWindow({show:true});void win.loadURL('about:blank');});return next;};
  let logged=false,submits=0;
  await page.context().route('https://www.vinted.co.uk/**',async route=>{
    const url=new URL(route.request().url());
    if(route.request().method()==='POST') {
      submits++;
      const body=new URLSearchParams(route.request().postData());
      assert.equal(body.get('username'),'fixture@example.invalid');
      assert.equal(body.get('password'),'saved-store-pass');
      logged=true;return route.fulfill({contentType:'text/html',body:'<script>location.replace("/")</script>'});
    }
    let html=logged?'<header><button data-testid="user-menu-button">Profile</button></header>':
      '<header><a data-testid="header--login-button" href="/member/signup/select_type">Sign up | Log in</a></header>';
    if(url.pathname==='/settings/account') html=logged?'<h1>Account settings</h1><p>fixture@example.invalid</p><input name="username" value="actual-shop"><p>Add a phone number</p>':
      '<script>location.replace("/member/signup/select_type")</script>';
    if(url.pathname==='/member/signup/select_type') html+='<a data-testid="auth-select-type--register-switch" href="/member/login/select_type">Log in</a>';
    if(url.pathname==='/member/login/select_type') html+='<a data-testid="auth-select-type--login-email" href="/member/login/email">email</a>';
    if(url.pathname==='/member/login/email') html+='<form method="POST" action="/login"><input name="username"><input type="password" name="password"><button>Continue</button></form>';
    await route.fulfill({contentType:'text/html',body:`<html><title>Vinted</title><body>${html}</body></html>`});
  });
  const options={platformUrl:'https://www.vinted.co.uk/',email:'fixture@example.invalid',previousStatus:'未知'};
  const step=async(_name,operation)=>operation();
  const saved=[];
  const rejection={status:'未知',remark:'邮箱已注册',registrationConfirmed:true,registrationRejected:'email-already-registered',attemptedUsername:'new-candidate'};
  await page.goto(options.platformUrl);
  const observed=await loginAfterExistingAccount(rejection,'saved-store-pass',async result=>saved.push(result),
    password=>loginBoundAccount(page,{...options,password},step));
  assert.equal(saved.length,1);assert.equal(saved[0].registrationConfirmed,true);
  assert.equal(submits,1);assert.equal(observed.status,'待验证手机号');
  assert.equal(observed.registrationConfirmed,true);assert.equal(observed.username,'actual-shop');assert.equal(observed.attemptedUsername,undefined);
  assert.equal(observed.shopPassword,undefined);
  logged=false;await page.goto(options.platformUrl);
  const missing=await loginAfterExistingAccount(rejection,undefined,async()=>{},password=>loginBoundAccount(page,{...options,password},step));
  assert.equal(missing.status,'未知');assert.equal(missing.registrationConfirmed,true);assert.equal(submits,1);
  console.log('PASS intercepted browser: saved existing-account fact, one store-password login, verified account and missing-credential stop');
} finally {await app.close();}
