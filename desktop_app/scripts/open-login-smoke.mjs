import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { loginBoundAccount, inspectAccountSession, enrichBoundLoginWallet } from '../dist-electron/login.js';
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
  const loadWallet = async route => {
    await route.fulfill({ contentType: 'text/html', body: '<p>Vinted Balance is managed by VintedPay.</p>' });
  };
  await page.context().route('https://www.vinted.co.uk/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') {
      submits++;
      const body = new URLSearchParams(route.request().postData());
      assert.equal(body.get('username'), 'fixture@outlook.com');
      assert.equal(body.get('password'), 'Store-only-123!');
      if (scenario === 'bad-credentials') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<meta charset="utf-8"><h1>Log in</h1><p>Incorrect username or password – please try again.</p><form><input name="username"><input name="password" type="password"><button>Continue</button></form>' });
      logged = true;
      return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/")</script>' });
    }
    if (path === '/wallet/setup') return loadWallet(route);
    let html = logged ? '<header><button data-testid="user-menu-button">Profile</button></header>'
      : '<header><a data-testid="header--login-button" href="/member/signup/select_type">Sign up | Log in</a></header>';
    if (path === '/' && scenario === 'ban-heading') html += '<h1>Your account is blocked</h1>';
    if (path === '/' && scenario === 'unverified-home-ban') {
      html += '<script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", "<h1>Your account is blocked</h1>"), 600)</script>';
    }
    if (path === '/settings/account') {
      if (!logged) return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/member/signup/select_type")</script>' });
      if (scenario === 'ban') return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/main/banned")</script>' });
      if (scenario === 'phone') return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/users/verification/phone")</script>' });
      html = `<h1>Account settings</h1><p>${scenario === 'mismatch' ? 'other@outlook.com' : 'fixture@outlook.com'}</p><p>Phone number</p>${['unverified', 'unverified-home-ban'].includes(scenario) ? "<p>You haven't confirmed your email address. Confirm email.</p><p>Add your phone number for extra security</p>" : scenario === 'missing-phone' ? '<p>Add your phone number for extra security</p>' : scenario === 'identity' ? '<p>Verify your identity</p>' : ''}`;
    }
    if (path === '/member/signup/select_type') html += '<a data-testid="auth-select-type--register-switch" href="/member/login/select_type" onclick="sessionStorage.switchClicks=String(Number(sessionStorage.switchClicks||0)+1);if(sessionStorage.switchClicks===\'1\')return false">Log in</a>';
    if (path === '/member/login/select_type') html += '<a data-testid="auth-select-type--login-email" href="/member/login/email" onclick="sessionStorage.emailClicks=String(Number(sessionStorage.emailClicks||0)+1);if(sessionStorage.emailClicks===\'1\')return false">email</a>';
    if (path === '/member/login/email') html += '<form method="POST" action="/login"><input name="username"><input type="password" name="password"><button>Continue</button></form>';
    await route.fulfill({ contentType: 'text/html', body: `<html><head><title>Vinted</title></head><body>${html}</body></html>` });
  });
  const steps = [];
  const step = async (name, operation) => { steps.push(name); return operation(); };
  const options = { platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@outlook.com', password: 'Store-only-123!' };
  await page.goto(options.platformUrl);
  assert.equal((await loginBoundAccount(page, options, step)).status, '正常');
  assert.equal(submits, 1);
  assert.deepEqual(await page.evaluate(() => ({ switches: Number(sessionStorage.switchClicks), choices: Number(sessionStorage.emailClicks) })), { switches: 2, choices: 2 });
  assert.equal(steps.filter(name => name === '记录登录导航点击后页面未切换').length, 2);
  assert.equal((await loginBoundAccount(page, options, step)).status, '正常');
  assert.equal(submits, 1, 'Existing authenticated session must not submit login again');
  logged = false; scenario = 'bad-credentials';
  await page.goto(options.platformUrl);
  const rejected = await loginBoundAccount(page, { ...options, previousStatus: '未知' }, step);
  assert.equal(rejected.loginFailure, 'incorrect-credentials', JSON.stringify(rejected));
  assert.equal(rejected.preserveStatus, true);
  assert.equal(submits, 2, 'An explicit credential rejection must not retry the login submission');
  assert.ok(steps.includes('记录当前账号登录凭据被明确拒绝'));
  logged = true; scenario = 'normal';
  await page.goto(options.platformUrl);
  for (const [value, status] of [['unverified', '待验证邮箱'], ['ban', '已封禁'], ['missing-phone', '待验证手机号'], ['identity', '待验证身份ID']]) {
    scenario = value;
    const result = await inspectAccountSession(page, options.platformUrl, options.email);
    assert.equal(result?.status, status, JSON.stringify({ scenario, logged, result, submits }));
  }
  scenario = 'unverified';
  const failedEmail = await loginBoundAccount(page, { ...options, previousStatus: '验证邮箱失败' }, step);
  assert.equal(failedEmail.status, '验证邮箱失败');
  assert.equal(failedEmail.preserveStatus, true, 'Opening an unverified account must retain its recorded verification failure');
  assert.equal(failedEmail.emailPendingObserved, true, 'Open must pass the confirmed pending email to the shared verification flow');
  scenario = 'phone';
  await assert.rejects(inspectAccountSession(page, options.platformUrl, options.email), /未能核实绑定邮箱已验证/);
  assert.equal((await loginBoundAccount(page, { ...options, previousStatus: '待验证邮箱' }, step)).status, '待验证邮箱');
  scenario = 'unverified';
  await page.goto(new URL('/main/banned', options.platformUrl).href);
  assert.equal((await inspectAccountSession(page, options.platformUrl, options.email))?.status, '已封禁', 'Bound ban URL takes priority over accessible unverified settings');
  scenario = 'ban-heading';
  await page.goto(options.platformUrl);
  assert.equal((await inspectAccountSession(page, options.platformUrl, options.email))?.status, '已封禁', 'Visible ban heading takes priority over accessible settings');

  scenario = 'unverified';
  await page.goto(new URL('/wallet/setup', options.platformUrl).href);
  const sibling = await page.context().newPage();
  await sibling.route('https://www.vinted.it/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Your account is blocked</h1>' }));
  await sibling.goto('https://www.vinted.it/main/banned');
  assert.equal((await inspectAccountSession(page, options.platformUrl, options.email))?.status, '待验证邮箱', 'A ban tab from another country cannot classify this account');
  await sibling.goto(new URL('/main/banned', options.platformUrl).href);
  assert.equal((await loginBoundAccount(page, options, step)).status, '已封禁', 'A ban on a sibling tab overrides the selected wallet tab and reachable pending settings');

  await sibling.goto(options.platformUrl);
  await page.context().route('https://www.vinted.co.uk/wallet/setup', async route => {
    await sibling.goto(new URL('/main/banned', options.platformUrl).href);
    await route.fulfill({ contentType: 'text/html', body: `
      <p>IMPORTANT. Your Vinted Balance is being managed by <strong>Mangopay SA</strong>, a licensed payment service provider.</p>
      <p>Your Vinted Balance will be managed by Vinted Pay after the switch.</p>` });
  }, { times: 1 });
  const tabsBeforeWallet = page.context().pages().length;
  const saved = [];
  const late = await enrichBoundLoginWallet(page, options.platformUrl, { status: '待验证邮箱', remark: '邮箱待验证' }, step,
    async result => { saved.push(result.status); });
  assert.deepEqual(saved, ['待验证邮箱']);
  assert.equal(late.status, '已封禁', 'A ban appearing during a successful wallet lookup overrides the earlier status');
  assert.equal(late.paymentMethod, 'MangoPay');
  assert.equal(new URL(page.url()).pathname, '/wallet/setup', 'Wallet collection preserves the original tab URL');
  assert.equal(page.context().pages().length, tabsBeforeWallet, 'Wallet probe closes after lookup');
  await sibling.close();

  scenario = 'unverified-home-ban';
  await page.goto(new URL('/inbox/fixture', options.platformUrl).href);
  assert.equal((await inspectAccountSession(page, options.platformUrl, options.email))?.status, '待验证邮箱');
  assert.equal((await loginBoundAccount(page, options, step)).status, '已封禁', 'The homepage restriction overrides reachable pending settings even when it renders late');
  assert.equal(new URL(page.url()).pathname, '/inbox/fixture');
  assert.equal(page.context().pages().length, 1);

  scenario = 'mismatch';
  await page.goto(options.platformUrl);
  await assert.rejects(inspectAccountSession(page, options.platformUrl, options.email), /不一致/);
  logged = false;
  assert.equal((await loginBoundAccount(page, { ...options, password: undefined }, step)).status, '未知');
  assert.equal(submits, 2);
  assert.ok(steps.includes('提交登录一次'));
  console.log('PASS login recovery, ownership, verification states, same-profile ban tab, and ban during wallet collection');
} finally { await app.close(); }
