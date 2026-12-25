import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { loginBoundAccount, inspectAccountSession } from '../dist-electron/login.js';
import {mkdtemp} from 'node:fs/promises';
process.env.VINTED_SCENARIO_SCREENSHOT_DIR=await mkdtemp('D:/CodexData/CodexDownloads/login-scenario-fixture-');
const app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir='+process.env.VINTED_SCENARIO_SCREENSHOT_DIR+'/profile','scripts/browser-fixture.cjs'] });
try {
  const page = await app.firstWindow();
  page.context().newPage = async () => {
    const opened = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }) => { const win = new BrowserWindow({ show: true }); void win.loadURL('about:blank'); });
    return opened;
  };
  let logged = false, scenario = 'normal', submits = 0;
  await page.context().route('https://www.vinted.co.uk/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') {
      submits++;
      const body = new URLSearchParams(route.request().postData());
      assert.equal(body.get('username'), 'fixture@outlook.com');
      assert.equal(body.get('password'), 'Store-only-123!');
      logged = true;
      return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/")</script>' });
    }
    let html = logged ? '<header><button data-testid="user-menu-button">Profile</button></header>'
      : '<header><a data-testid="header--login-button" href="/member/signup/select_type">Sign up | Log in</a></header>';
    if (path === '/' && scenario === 'ban-heading') html += '<h1>Your account is blocked</h1>';
    if (path === '/settings/account') {
      if (!logged) return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/member/signup/select_type")</script>' });
      if (scenario === 'ban') return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/main/banned")</script>' });
      if (scenario === 'phone') return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/users/verification/phone")</script>' });
      html = `<p>${scenario === 'mismatch' ? 'other@outlook.com' : 'fixture@outlook.com'}</p>${scenario === 'unverified' ? "<p>You haven't confirmed your email address. Confirm email.</p>" : scenario === 'missing-phone' ? '<p>Add your phone number for extra security</p>' : scenario === 'identity' ? '<p>Verify your identity</p>' : '<p>Account settings</p>'}`;
    }
    if (path === '/member/signup/select_type') html += '<a data-testid="auth-select-type--register-switch" href="/member/login/select_type">Log in</a>';
    if (path === '/member/login/select_type') html += '<a data-testid="auth-select-type--login-email" href="/member/login/email">email</a>';
    if (path === '/member/login/email') html += '<form method="POST" action="/login"><input name="username"><input type="password" name="password"><button>Continue</button></form>';
    await route.fulfill({ contentType: 'text/html', body: `<html><body>${html}</body></html>` });
  });
  const steps = [];
  const step = async (name, operation) => { steps.push(name); return operation(); };
  const options = { platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@outlook.com', password: 'Store-only-123!' };
  await page.goto(options.platformUrl);
  assert.equal((await loginBoundAccount(page, options, step)).status, '正常');
  assert.equal(submits, 1);
  assert.equal((await loginBoundAccount(page, options, step)).status, '正常');
  assert.equal(submits, 1, 'Existing authenticated session must not submit login again');
  for (const [value, status] of [['unverified', '待验证邮箱'], ['ban', '已封禁'], ['phone', '待验证手机号'], ['missing-phone', '待验证手机号'], ['identity', '待验证身份ID']]) {
    scenario = value;
    const result = await inspectAccountSession(page, options.platformUrl, options.email);
    assert.equal(result?.status, status, JSON.stringify({ scenario, logged, result, submits }));
  }
  scenario = 'unverified';
  await page.goto(new URL('/main/banned', options.platformUrl).href);
  assert.equal((await inspectAccountSession(page, options.platformUrl, options.email))?.status, '已封禁', 'Bound ban URL takes priority over accessible unverified settings');
  scenario = 'ban-heading';
  await page.goto(options.platformUrl);
  assert.equal((await inspectAccountSession(page, options.platformUrl, options.email))?.status, '已封禁', 'Visible ban heading takes priority over accessible settings');
  scenario = 'mismatch';
  await page.goto(options.platformUrl);
  await assert.rejects(inspectAccountSession(page, options.platformUrl, options.email), /不一致/);
  logged = false;
  assert.equal((await loginBoundAccount(page, { ...options, password: undefined }, step)).status, '未知');
  assert.equal(submits, 1);
  assert.ok(steps.includes('提交登录一次'));
  console.log('PASS login recovery, single submit, existing session, ownership mismatch, email/phone verification, ban, missing password');
} finally { await app.close(); }
