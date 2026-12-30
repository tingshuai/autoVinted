import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { registerEmail } from '../dist-electron/registration.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { collectWalletPaymentProvider } from '../dist-electron/wallet-provider.js';
import {mkdtemp} from 'node:fs/promises';
process.env.VINTED_SCENARIO_SCREENSHOT_DIR=await mkdtemp('D:/CodexData/CodexDownloads/registration-scenario-fixture-');

const app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir='+process.env.VINTED_SCENARIO_SCREENSHOT_DIR+'/profile','scripts/browser-fixture.cjs'] });
try {
  await app.firstWindow();
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => { const win = new BrowserWindow({ show: true }); win.focus(); void win.loadURL('about:blank'); });
  const page = await opened;
  // Wallet and protected-settings probes may open concurrently. Each emulated
  // context.newPage call must receive its own Electron window event.
  let opening = Promise.resolve();
  page.context().newPage = () => {
    const next = opening.then(async () => {
      const opened = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }) => { const win = new BrowserWindow({ show: true }); void win.loadURL('about:blank'); });
      return opened;
    });
    opening = next.then(() => {}, () => {});
    return next;
  };
  let scenario = 'ban', submittedPassword, posts = 0, consentPosts = 0, activations = 0, midInputVerified = false;
  let currentStep, contextReplacements = 0;
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (fn, arg) => {
    if (scenario === 'post-submit-document-replaced' && currentStep === '识别提交后的页面状态'
        && !contextReplacements && /document\.documentElement/.test(String(fn))) {
      const pending = evaluate(() => new Promise(() => {})).then(() => null, error => error);
      await evaluate(() => document.readyState);
      // Navigate by GET to the verification document; never reload a POST URL.
      await page.goto('https://www.vinted.co.uk/users/verification/email', { waitUntil: 'commit' });
      const error = await pending;
      assert.match(error?.message ?? '', /Execution context was destroyed|Cannot find context with specified id/);
      contextReplacements++;
      console.log('EVIDENCE ' + JSON.stringify({ scenario, actualPostSubmitDocumentReplacement: true, error: error.message, registrationSubmissions: posts }));
      throw error;
    }
    return evaluate(fn, arg);
  };
  let settingsEmailVerified = false;
  let externalRequests = 0;
  await page.context().route(/^https?:\/\//, route => {
    externalRequests++;
    return route.abort();
  });
  const style = '<style>input,button,label{display:block;margin:8px}input[type=checkbox]{display:inline-block}body{font:16px sans-serif}</style>';
  await page.context().route('https://www.vinted.co.uk/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      if (url.pathname === '/cookies/accept') {
        consentPosts++;
        await route.fulfill({ status: 204 });
        return;
      }
      posts++;
      submittedPassword = new URLSearchParams(route.request().postData()).get('password');
      if (url.pathname === '/activate') activations++;
      const result = url.searchParams.get('scenario');
      const target = ['home','home-email','challenge-home','skeleton-home-email'].includes(result) ? '/' : ['ban','ban-challenge'].includes(result) ? '/main/banned' : result === 'reject' ? '/member/register/email?invalid=1' : result === 'other-page' ? '/unexpected/step' : result === 'block-direct' ? '/users/verification/email_code?view=enterCode' : ['phone','late-consent'].includes(result) ? '/users/verification/phone' : '/users/verification/email';
      await route.fulfill({ contentType: 'text/html', body: `<html lang="en"><head><title>Vinted</title></head><body><script>location.replace(${JSON.stringify(target)})</script></body></html>` });
      return;
    }
    if (url.pathname === '/slow-page-script' || url.pathname === '/slow-page-image') return;
    if (url.pathname === '/challenge-frame') return route.fulfill({contentType:'text/html',body:'<p>Verification system</p>'});
    let html;
    if (url.pathname === '/settings/account') html = `<p>fixture@outlook.com</p><p>Account settings</p><p>Phone number</p>${scenario === 'unverified' || ['home-email','skeleton-home-email'].includes(scenario) && !settingsEmailVerified ? "<p>You haven't confirmed your email address. Confirm email.</p>" : ['home-email','skeleton-home-email','phone','late-consent'].includes(scenario) && settingsEmailVerified || ['phone','late-consent'].includes(scenario) ? '<p>Add your phone number for extra security</p>' : ''}`;
    else if (url.pathname === '/member/register/email') html = url.searchParams.has('invalid') ? '<form><p role="alert">Password rejected</p></form>' : `<form method="POST" action="/submit?scenario=${scenario}">
      <label for="login">Username</label><input id="login" name="login" autocomplete="username" required>
      <label for="email">Email</label><input id="email" name="email" type="email" required>
      <label for="password">Password</label><input id="password" name="password" type="password" minlength="8" maxlength="64" pattern=".{8,64}" required>
      ${['styled-checkbox','checkbox-consent'].includes(scenario) ? `<label for="newsletter" class="styled-check"><input id="newsletter" name="subscribeToNewsletter" type="checkbox"><span class="styled-square"><span>News</span></span></label>
      <label for="terms" class="styled-check"><input id="terms" name="agreeRules" type="checkbox" required><span class="styled-square"><span>I accept the terms</span></span></label>
      <style>.styled-check{position:relative;width:260px;height:38px;display:block}.styled-check input{position:absolute;left:0;top:0;width:24px;height:24px;margin:0}.styled-square{position:absolute;inset:0;background:linear-gradient(90deg,#ddd 24px,transparent 24px);pointer-events:auto}</style>` : '<input id="terms" type="checkbox" required><label for="terms">I accept the terms</label>'}<button type="submit">Continue</button></form>
      ${scenario === 'checkbox-consent' ? `<script>
        window.consentClicks = 0;
        document.querySelector('label[for="terms"]').addEventListener('pointerover', () => {
          if (window.consentClicks || document.querySelector('#onetrust-accept-btn-handler')) return;
          const cover = document.createElement('div');
          cover.id = 'onetrust-consent-sdk';
          cover.style = 'position:fixed;inset:0;background:white;z-index:9999';
          cover.innerHTML = '<h2>Your privacy preferences</h2><button id="onetrust-accept-btn-handler">Accept all</button>';
          document.body.append(cover);
          cover.querySelector('button').onclick = () => { window.consentClicks++; cover.remove(); };
        }, { once: true });
      </script>` : ''}
      ${scenario === 'mid-input-consent' ? `<script>
        window.consentClicks = 0;
        document.querySelector('#email').addEventListener('input', event => {
          if (event.target.value.length !== 5 || document.querySelector('#onetrust-accept-btn-handler')) return;
          const cover = document.createElement('div');
          cover.style = 'position:fixed;inset:0;background:white;z-index:9999';
          cover.innerHTML = '<h2>Your privacy preferences</h2><button id="onetrust-accept-btn-handler">Accept all</button>';
          document.body.append(cover);
          cover.querySelector('button').onclick = () => { window.consentClicks++; cover.remove(); };
          cover.querySelector('button').focus();
        });
      </script>` : ''}`;
    else if (url.pathname === '/member/register/select_type') html = '<a data-testid="auth-select-type--register-email" href="/member/register/email">Or register with email</a><img src="/slow-page-image">';
    else if (url.pathname === '/') html = (scenario==='navigation-pending-load'?'<header><a data-testid="header--login-button-fallback" href="/member/register/select_type">Sign up | Log in</a></header>':scenario==='skeleton-home-email'?'<header>Loading profile</header>':'<header><button data-testid="user-menu-button">Profile</button></header>') + (scenario === 'challenge-home' ? '<button id="onetrust-accept-btn-handler" onclick="this.remove()">Accept all</button><iframe title="Verification system" src="/challenge-frame" style="position:fixed;inset:0;width:100%;height:100%;z-index:9999"></iframe><script>setTimeout(()=>document.querySelector("iframe").remove(),6000)</script>' : scenario === 'navigation-pending-load' ? '' : '<script src="/slow-page-script"></script>');
    else if (url.pathname === '/users/verification/email') html = '<h1>Email verification</h1><p>fixture@outlook.com</p><input><button>Verify</button>';
    else if (url.pathname === '/users/verification/email_code' && scenario === 'block-direct') html = '<h1>Your session has been blocked</h1><p>We have noticed unusual or automated activity coming from your internet connection.</p>';
    else if (url.pathname === '/users/verification/phone') html = '<h1>Add a phone number to secure your account</h1>';
    else if (url.pathname === '/wallet/setup') html = '<form method="POST" action="/activate"><input name="first_name"><p>Your Vinted Balance is managed by VintedPay, a licensed payment service provider (PSP).</p><button>Activate Balance</button></form>';
    else if (url.pathname === '/unexpected/step') html = '<h1>Account processing</h1><p>Continue in your account</p>';
    else html = '<h1>Your account is blocked</h1>'+(scenario==='ban-challenge'?'<iframe title="Verification system" src="/challenge-frame" style="position:fixed;inset:0;width:100%;height:100%;z-index:9999"></iframe>':'');
    await route.fulfill({ contentType: 'text/html', body: `<html lang="en"><head><title>Vinted</title></head><body>${style}${html}</body></html>` });
  });
  let settingsVerificationCalls=0;
  const scenarios=process.env.VINTED_REGISTRATION_SCENARIO?.split(',') ?? ['ban','ban-challenge', 'phone', 'email-pending', 'block-direct', 'home', 'reject', 'home-email', 'challenge-home','skeleton-home-email','late-consent','mid-input-consent','styled-checkbox','checkbox-consent','navigation-pending-load','post-submit-document-replaced'];
  for (scenario of scenarios) {
    submittedPassword = undefined;
    settingsEmailVerified=false;
    let walletStarted = false;
    let walletStartedPath = '';
    let walletProbe;
    const writes = [];
    const initialPages = page.context().pages().length;
    await page.goto(scenario === 'navigation-pending-load' ? 'https://www.vinted.co.uk/' : 'https://www.vinted.co.uk/member/register/email', { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    if (['styled-checkbox','checkbox-consent'].includes(scenario)) {
      await assert.rejects(page.locator('#newsletter').click({ trial: true, timeout: 450 }), /Timeout/);
    }
    const result = await registerEmail(page, {
      country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@outlook.com', password: 'MAILBOX-PASSWORD-MUST-NOT-BE-USED',
      verifyEmail: ['home-email','skeleton-home-email'].includes(scenario) ? async openFromConfirmedSettings => {
        assert.equal(openFromConfirmedSettings,true);
        assert.ok(writes.some(write=>write.shop_status?.value==='待验证邮箱'),'Accepted registration must persist before mailbox access');
        settingsVerificationCalls++;
        settingsEmailVerified = true;
        await page.goto('https://www.vinted.co.uk/users/verification/phone');
      } : undefined,
      onSubmissionResponse: ['phone','ban','reject','other-page','late-consent'].includes(scenario) ? response => {
        walletStarted = true;
        assert.equal(response.status, 200);
        walletStartedPath = new URL(response.url).pathname;
        walletProbe = (async () => {
          const probe = await page.context().newPage();
          try { return await collectWalletPaymentProvider(probe, 'https://www.vinted.co.uk/'); }
          finally { await probe.close(); }
        })();
      } : undefined,
    }, async (name, operation) => {
      currentStep = name;
      if (process.env.VINTED_FIXTURE_TRACE) console.log('STEP', scenario, name);
      if (['styled-checkbox','checkbox-consent'].includes(scenario) && name === '提交注册表单') {
        assert.equal(await page.locator('#newsletter').isChecked(), true);
        assert.equal(await page.locator('#terms').isChecked(), true);
        if (scenario === 'checkbox-consent') assert.equal(await page.evaluate(() => window.consentClicks), 1);
      }
      if (scenario === 'mid-input-consent' && name === '提交注册表单') {
        assert.equal(await page.locator('#email').inputValue(), 'fixture@outlook.com');
        assert.equal(await page.evaluate(() => window.consentClicks), 1);
        midInputVerified = true;
      }
      try { return await operation(); }
      catch (error) { console.error(name, error); throw error; }
    }, async result => {
      writes.push(registrationFieldPatch(result));
      if (scenario === 'late-consent' && result.passwordCandidate) {
        await page.mouse.move(0, 0);
        await page.locator('button[type="submit"]').evaluate(button => {
          button.addEventListener('pointerover', () => {
            const cover = document.createElement('div');
            cover.style = 'position:fixed;inset:0;background:white;z-index:9999';
            cover.innerHTML = '<h2>Your privacy preferences</h2><button id="onetrust-accept-btn-handler">Accept all</button>';
            cover.querySelector('button').onclick = async () => {
              await fetch('/cookies/accept', { method: 'POST' });
              cover.remove();
            };
            document.body.append(cover);
          }, { once: true });
        });
      }
    });
    const receivedProvider = await walletProbe;
    if (result.submitted && receivedProvider) result.paymentMethod = receivedProvider;
    writes.push(registrationFieldPatch(result));
    console.log(JSON.stringify({ scenario, status: result.status, path: new URL(page.url()).pathname, posts }));
    assert.ok(submittedPassword && submittedPassword !== 'MAILBOX-PASSWORD-MUST-NOT-BE-USED', JSON.stringify({ scenario, result }));
    assert.match(submittedPassword, /[A-Z]/); assert.match(submittedPassword, /[a-z]/); assert.match(submittedPassword, /\d/);
    assert.equal(writes[0].registration_password_attempt.value, submittedPassword);
    assert.ok(!writes[0].shop_password, 'Pre-submit recovery candidate is not a confirmed shop password');
    if (scenario === 'reject') {
      assert.equal(result.status, '未知');
      assert.match(result.remark, /结果未能明确确认/);
      assert.equal(result.paymentMethod, undefined);
      assert.equal(walletStarted, true, 'A response triggers wallet access regardless of the resulting page');
      assert.ok(!writes.some(write => write.shop_password));
    } else {
      if (scenario === 'ban') {
        assert.equal(walletStarted, true);
        assert.equal(result.paymentMethod, 'VintedPay');
      }
      if (scenario === 'phone') {
        assert.equal(walletStartedPath, '/submit');
        assert.equal(writes.at(-1).payment_method.value, 'VintedPay');
      }
      if (scenario === 'other-page') {
        assert.equal(walletStartedPath, '/submit');
        assert.equal(writes.at(-1).payment_method.value, 'VintedPay');
      }
      if (scenario === 'late-consent') {
        assert.equal(consentPosts, 1);
        assert.equal(walletStartedPath, '/submit', 'Cookie consent POST must not count as a registration response');
      }
      assert.equal(result.shopPassword, submittedPassword);
      assert.equal(writes.at(-1).shop_password.value, submittedPassword);
      assert.equal(result.status, ['ban','ban-challenge'].includes(scenario) ? '已封禁' : scenario === 'block-direct' ? '验证邮箱失败' : ['home','challenge-home','other-page'].includes(scenario) ? '正常' : ['phone','home-email','skeleton-home-email','late-consent'].includes(scenario) ? '待验证手机号' : '待验证邮箱');
      if (scenario === 'block-direct') {
        assert.match(result.remark, /Your session has been blocked/);
        assert.match(result.remark, /现场 .+\.png/);
        assert.match(writes.at(-1).registration_remark.value, /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\]/);
      }
    }
    if (scenario === 'email-pending') {
      assert.equal(new URL(page.url()).pathname, '/users/verification/email');
      assert.equal(page.context().pages().length, initialPages);
    }
    if (scenario === 'phone') {
      assert.equal(await collectWalletPaymentProvider(page, 'https://www.vinted.co.uk/'), 'VintedPay');
      assert.equal(new URL(page.url()).pathname, '/wallet/setup');
    }
  }
  assert.equal(posts, scenarios.length, 'One registration submission per explicit run');
  if (scenarios.includes('mid-input-consent')) assert.ok(midInputVerified, 'Interrupted field must be verified before submission');
  assert.equal(settingsVerificationCalls,scenarios.filter(s=>['home-email','skeleton-home-email'].includes(s)).length,'Homepage registration must verify pending email through confirmed settings');
  scenario = 'unverified';
  await page.goto('https://www.vinted.co.uk/', { waitUntil: 'commit' });
  const unverified = await registerEmail(page, {
    country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@outlook.com', attemptedUsername: 'fixture',
  }, async (_name, operation) => operation(), async () => {});
  assert.equal(unverified.status, '待验证邮箱', 'An avatar must not mark an unverified account normal');
  assert.match(unverified.remark, /邮箱验证/);
  assert.equal(posts, scenarios.length, 'Recovery must not resubmit registration');
  assert.equal(contextReplacements, scenarios.includes('post-submit-document-replaced') ? 1 : 0);
  assert.equal(activations, 0, 'Provider collection never activates balance');
  assert.equal(externalRequests, 0, 'No external mailbox or other service was contacted');
  console.log('EVIDENCE ' + JSON.stringify({ scenarios, registrationSubmissions: posts, postSubmitDocumentReplacements: contextReplacements,
    recoveryAdditionalSubmissions: 0, balanceActivations: activations, externalRequests }));
  console.log('PASS random-password acceptance persistence, pending email without Outlook, phone state and wallet collection');
} finally { await app.close(); }
