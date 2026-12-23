import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { registerEmail } from '../dist-electron/registration.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { collectWalletPaymentProvider } from '../dist-electron/wallet-provider.js';

const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
  await app.firstWindow();
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => { const win = new BrowserWindow({ show: true }); win.focus(); void win.loadURL('about:blank'); });
  const page = await opened;
  let scenario = 'ban', submittedPassword, posts = 0, activations = 0;
  const style = '<style>input,button,label{display:block;margin:8px}input[type=checkbox]{display:inline-block}body{font:16px sans-serif}</style>';
  await page.route('https://www.vinted.co.uk/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      posts++;
      submittedPassword = new URLSearchParams(route.request().postData()).get('password');
      if (url.pathname === '/activate') activations++;
      const result = url.searchParams.get('scenario');
      const target = result === 'ban' ? '/main/banned' : result === 'reject' ? '/member/register/email?invalid=1' : '/users/verification/email';
      await route.fulfill({ contentType: 'text/html', body: `<html lang="en"><body><script>location.replace(${JSON.stringify(target)})</script></body></html>` });
      return;
    }
    let html;
    if (url.pathname === '/member/register/email') html = url.searchParams.has('invalid') ? '<form><p role="alert">Password rejected</p></form>' : `<form method="POST" action="/submit?scenario=${scenario}">
      <label for="login">Username</label><input id="login" name="login" autocomplete="username" required>
      <label for="email">Email</label><input id="email" name="email" type="email" required>
      <label for="password">Password</label><input id="password" name="password" type="password" minlength="8" maxlength="64" pattern=".{8,64}" required>
      <input id="terms" type="checkbox" required><label for="terms">I accept the terms</label><button type="submit">Continue</button></form>`;
    else if (url.pathname === '/users/verification/email') html = '<h1>Email verification</h1><p>fixture@outlook.com</p><input><button>Verify</button>';
    else if (url.pathname === '/users/verification/phone') html = '<h1>Add a phone number to secure your account</h1>';
    else if (url.pathname === '/wallet/setup') html = '<form method="POST" action="/activate"><input name="first_name"><p>Your Vinted Balance is managed by VintedPay, a licensed payment service provider (PSP).</p><button>Activate Balance</button></form>';
    else html = '<h1>Your account is blocked</h1>';
    await route.fulfill({ contentType: 'text/html', body: `<html lang="en"><body>${style}${html}</body></html>` });
  });
  for (scenario of ['ban', 'email-phone', 'reject']) {
    const writes = [];
    let verifyCalls = 0;
    await page.goto('https://www.vinted.co.uk/member/register/email');
    await page.bringToFront();
    const result = await registerEmail(page, {
      country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@outlook.com', password: 'MAILBOX-PASSWORD-MUST-NOT-BE-USED',
      verifyEmail: async () => { verifyCalls++; assert.ok(writes.some(write => write.shop_password), 'Accepted password must persist before email login'); await page.goto('https://www.vinted.co.uk/users/verification/phone'); },
    }, async (name, operation) => {
      try { return await operation(); }
      catch (error) { console.error(name, error); throw error; }
    }, async result => writes.push(registrationFieldPatch(result)));
    writes.push(registrationFieldPatch(result));
    console.log(JSON.stringify({ scenario, status: result.status, path: new URL(page.url()).pathname, verifyCalls, posts }));
    assert.ok(submittedPassword && submittedPassword !== 'MAILBOX-PASSWORD-MUST-NOT-BE-USED', JSON.stringify({ scenario, result }));
    assert.match(submittedPassword, /[A-Z]/); assert.match(submittedPassword, /[a-z]/); assert.match(submittedPassword, /\d/);
    assert.equal(writes[0].registration_password_attempt.value, submittedPassword);
    assert.ok(!writes[0].shop_password, 'Pre-submit recovery candidate is not a confirmed shop password');
    if (scenario === 'reject') {
      assert.equal(result.status, '注册失败');
      assert.ok(!writes.some(write => write.shop_password));
    } else {
      assert.equal(result.shopPassword, submittedPassword);
      assert.equal(writes.at(-1).shop_password.value, submittedPassword);
      assert.equal(result.status, scenario === 'ban' ? '已封禁' : '待验手机');
    }
    if (scenario === 'email-phone') {
      assert.equal(verifyCalls, 1);
      assert.equal(await collectWalletPaymentProvider(page, 'https://www.vinted.co.uk/'), 'VintedPay');
      assert.equal(new URL(page.url()).pathname, '/wallet/setup');
    }
  }
  assert.equal(posts, 3, 'One registration submission per explicit run');
  assert.equal(activations, 0, 'Provider collection never activates balance');
  console.log('PASS random-password acceptance persistence, email callback, phone state and wallet collection');
} finally { await app.close(); }
