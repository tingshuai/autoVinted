import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { registerEmail } from '../dist-electron/registration.js';
import { requestVintedEmailCode } from '../dist-electron/email-verification.js';
import { inspectAccountSession, loginBoundAccount } from '../dist-electron/login.js';
import { collectWalletPaymentProvider } from '../dist-electron/wallet-provider.js';
import { appealAccount, englishAppeals } from '../dist-electron/appeal.js';
import { waitForVintedPage } from '../dist-electron/vinted-page-wait.js';

// This script loads compiled workflow modules only. Every browser request is
// intercepted; it never starts the production app, scheduler, or account queue.
const directory = await mkdtemp('D:/CodexData/CodexDownloads/vinted-test-evidence/page-wait-remediation-');
const shots = path.join(directory, 'simulated-scenarios');
await mkdir(shots, { recursive: true });
process.env.TEMP = directory;
process.env.TMP = directory;
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = shots;
const site = 'https://www.vinted.co.uk/';
const email = 'page-wait-fixture@example.test';
const document = body => `<html lang="en"><title>Vinted</title><body style="font:16px sans-serif">${body}</body></html>`;
const defer = '<script defer src="/fixture/stalled.js"></script>';
const fulfill = (route, body) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: document(body) });
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function expectFailure(promise, pattern) {
  let failure;
  try { await promise; } catch (error) { failure = error; }
  assert.ok(failure, 'Expected an explicit page failure');
  assert.match(failure.message, pattern);
  return failure.message;
}

async function fixture(name, serve, exercise) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  // A low inherited default reveals accidental locator waiting in snapshots.
  context.setDefaultTimeout(1500);
  context.setDefaultNavigationTimeout(1500);
  const requests = [], steps = [];
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    requests.push({ method: request.method(), origin: url.origin, path: url.pathname });
    await serve(route, url);
  });
  const page = await context.newPage();
  const step = async (action, operation, evidence) => {
    const started = Date.now();
    try {
      const result = await operation();
      steps.push({ action, status: 'passed', durationMs: Date.now() - started, evidence });
      return result;
    } catch (error) {
      steps.push({ action, status: 'failed', durationMs: Date.now() - started, error: error.message, evidence });
      throw error;
    }
  };
  const started = Date.now();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Fixture watchdog exceeded 60 seconds: ${name}`));
      void context.close().catch(() => {});
    }, 60000);
  });
  let result, failure, screenshot;
  try {
    result = await Promise.race([exercise({ page, context, step, requests, steps }), deadline]);
  } catch (error) { failure = error; }
  finally {
    clearTimeout(timer);
    const surface = context.pages().find(candidate => !candidate.isClosed());
    if (surface) {
      screenshot = path.join(shots, `${name}.png`);
      await surface.screenshot({ path: screenshot, fullPage: true, timeout: 3000 }).catch(() => { screenshot = undefined; });
    }
    await context.close();
  }
  const evidence = { name, fixture: true, status: failure ? 'failed' : 'passed', durationMs: Date.now() - started,
    requests, steps, screenshot, result, ...(failure ? { error: failure.message } : {}) };
  await writeFile(path.join(directory, `${name}.json`), JSON.stringify(evidence, null, 2));
  if (failure) throw Object.assign(new Error(failure.message), { evidence });
  return evidence;
}

const cases = [
  () => fixture('helper-fresh-navigation-after-error', async (route, url) => fulfill(route,
    url.pathname === '/old-error' ? '<h1>Something went wrong</h1>' : '<main>Ready</main>'), async ({ page }) => {
    await page.goto(new URL('/old-error', site).href);
    const result = await waitForVintedPage(page, site, async () => await page.getByRole('main').isVisible() ? true : undefined,
      { navigate: site });
    assert.equal(result, true);
    return { staleErrorIgnored: true };
  }),
  () => fixture('registration-redirect-stops-wait', async (route, url) => fulfill(route,
    url.pathname === '/main/banned' ? '<h1>Your account is blocked</h1>' : '<script>setTimeout(()=>location.href="/main/banned",500)</script>'), async ({ page, step }) => {
    await page.goto(new URL('/member/signup/select_type', site).href);
    const result = await registerEmail(page, { country: 'GB', platformUrl: site, email }, step,
      async () => assert.fail('No submission may be saved'));
    assert.equal(result.status, '注册失败');
    assert.match(result.remark, /非预期路径|封禁/);
    return { result };
  }),
  () => fixture('login-challenge-preserves-status', async route => fulfill(route,
    '<iframe title="Verification system" srcdoc="Verification required"></iframe>'), async ({ page, step }) => {
    await page.goto(new URL('/member/login/select_type', site).href);
    const result = await loginBoundAccount(page, { platformUrl: site, email, previousStatus: '已申诉' }, step);
    assert.equal(result.status, '已申诉');
    assert.equal(result.preserveStatus, true);
    assert.match(result.remark, /安全验证/);
    return { result };
  }),
  () => fixture('registration-delayed-choice-and-cookie', async (route, url) => {
    if (url.pathname === '/member/register/email') return fulfill(route,
      '<form><input type="email" name="email"><input type="password"><input type="password"></form>');
    return fulfill(route, `<main>Loading registration choices</main><script>
      setTimeout(() => {
        const link = document.createElement('a');
        link.href = '/member/register/email'; link.textContent = 'email';
        link.dataset.testid = 'auth-select-type--register-email';
        link.onclick = event => {
          event.preventDefault(); sessionStorage.choiceClicks = String(Number(sessionStorage.choiceClicks || 0) + 1);
          setTimeout(() => {
            const cover = document.createElement('div'); cover.id = 'onetrust-consent-sdk';
            cover.style = 'position:fixed;inset:0;background:white;z-index:9999';
            cover.innerHTML = '<button id="onetrust-accept-btn-handler">Accept all</button>';
            cover.querySelector('button').onclick = () => {sessionStorage.accepts = String(Number(sessionStorage.accepts || 0) + 1); cover.remove();};
            document.body.append(cover);
          }, 400);
          setTimeout(() => location.href = link.href, 3500);
        };
        document.querySelector('main').append(link);
      }, 24000);
    </script>`);
  }, async ({ page, step, requests, steps }) => {
    await page.goto(site + 'member/register/select_type', { waitUntil: 'commit' });
    const started = Date.now();
    let saves = 0;
    const result = await registerEmail(page, { country: 'GB', platformUrl: site, email }, step, async () => { saves++; });
    assert.ok(Date.now() - started >= 24000);
    assert.equal(result.status, '注册失败');
    assert.match(result.remark, /多个可见控件/);
    assert.equal(new URL(page.url()).pathname, '/member/register/email');
    assert.ok(steps.some(entry => entry.action === '选择邮箱注册' && entry.status === 'passed'));
    assert.ok(steps.some(entry => entry.action === '接受隐私弹窗' && entry.status === 'passed'));
    const state = await page.evaluate(() => ({ choices: Number(sessionStorage.choiceClicks), accepts: Number(sessionStorage.accepts) }));
    assert.deepEqual(state, { choices: 1, accepts: 1 });
    assert.equal(saves, 0, 'An ambiguous form must stop before persisting a submit attempt');
    assert.equal(requests.filter(request => request.method === 'POST').length, 0);
    return { result, state, saves, delayedChoiceMs: 24000 };
  }),
  () => fixture('email-deferred-document-single-resend', async (route, url) => {
    if (url.pathname === '/fixture/stalled.js') return;
    if (url.pathname === '/fixture/resend') return route.fulfill({ status: 204 });
    if (url.pathname === '/initial') return fulfill(route, 'Initial bound account page');
    if (url.searchParams.get('view') === 'notReceiveEmail') return fulfill(route,
      `<input name="email" type="email" value="${email}"><button onclick="sessionStorage.resends=String(Number(sessionStorage.resends||0)+1);fetch('/fixture/resend',{method:'POST'}).then(()=>location.href='/users/verification/email_code?view=enterCode')">Resend verification code</button>${defer}`);
    return fulfill(route,
      `<p>${email}</p><input name="code"><a href="/users/verification/email_code?view=notReceiveEmail">Didn’t receive our email?</a>${defer}`);
  }, async ({ page, step, requests }) => {
    await page.goto(site + 'initial', { waitUntil: 'commit' });
    const requestedAfter = await requestVintedEmailCode(page, email, site, step, true);
    assert.ok(Number.isFinite(requestedAfter) && requestedAfter <= Date.now());
    assert.equal(await page.locator('input[name="code"]').isVisible(), true);
    const state = await page.evaluate(() => ({ resends: Number(sessionStorage.resends), dcl: performance.getEntriesByType('navigation')[0].domContentLoadedEventStart }));
    assert.deepEqual(state, { resends: 1, dcl: 0 });
    assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/fixture/resend').length, 1);
    assert.equal(requests.filter(request => request.method === 'POST' && request.path !== '/fixture/resend').length, 0);
    return { requestedAfter, state };
  }),
  () => fixture('settings-delayed-beyond-default', async (route, url) => {
    if (url.pathname === '/fixture/stalled.js') return;
    return fulfill(route, url.pathname === '/settings/account'
      ? `<main>Loading settings</main><script>setTimeout(()=>document.querySelector('main').innerHTML=${JSON.stringify(`<h1>Account settings</h1><p>${email}</p><p>Verified</p><p>Phone number</p><p>Add your phone number</p>`)},31000)</script>${defer}`
      : 'Bound account page');
  }, async ({ page, step }) => {
    await page.goto(site, { waitUntil: 'commit' });
    const started = Date.now();
    const result = await inspectAccountSession(page, site, email, step);
    assert.ok(Date.now() - started >= 31000);
    assert.equal(result.status, '待验证手机号');
    return { result, settingsDelayMs: 31000 };
  }),
  () => fixture('wallet-delayed-declaration', async (route, url) => {
    if (url.pathname === '/fixture/stalled.js') return;
    return fulfill(route, `<main>Loading wallet</main><script>setTimeout(()=>document.querySelector('main').textContent='Your Vinted Balance is managed by MangoPay, a licensed payment service provider.',22000)</script>${defer}`);
  }, async ({ page, step }) => {
    const started = Date.now();
    assert.equal(await collectWalletPaymentProvider(page, site, step), 'MangoPay');
    assert.ok(Date.now() - started >= 22000);
    assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].domContentLoadedEventStart), 0);
    return { provider: 'MangoPay', declarationDelayMs: 22000 };
  }),
  () => fixture('appeal-pending-delayed-receipt', (route) => fulfill(route,
    `<h1>Vinted support</h1><main>Loading conversation</main><script>setTimeout(()=>{for(const text of ${JSON.stringify([englishAppeals[0], 'Our team has received your appeal'])}){const p=document.createElement('p');p.textContent=text;document.querySelector('main').append(p);}},15000)</script>`),
  async ({ page, step, requests }) => {
    const pending = { decision: '/inbox/ban', body: englishAppeals[0], template: 1 }, writes = [];
    const started = Date.now();
    await page.goto(site + 'inbox/ban', { waitUntil: 'commit' });
    await appealAccount(page, site, 'GB', step, pending, async (saved, confirmed) => writes.push({ saved, confirmed }));
    assert.ok(Date.now() - started >= 15000);
    assert.deepEqual(writes, [{ saved: pending, confirmed: true }]);
    assert.equal(requests.filter(request => request.method === 'POST').length, 0);
    return { confirmed: true, receiptDelayMs: 15000, writes: writes.length };
  }),
  () => fixture('helper-main-http-failure', route => route.fulfill({ status: 503, body: 'Unavailable' }),
    async ({ page }) => ({ failure: await expectFailure(waitForVintedPage(page, site, async () => undefined, { navigate: site }), /HTTP 503/) })),
  () => fixture('helper-main-network-failure', route => route.abort('connectionfailed'),
    async ({ page }) => ({ failure: await expectFailure(waitForVintedPage(page, site, async () => undefined, { navigate: site }), /ERR_CONNECTION_FAILED|网络请求失败/) })),
  () => fixture('helper-closed-page', route => fulfill(route, 'Loading'), async ({ page }) => {
    await page.goto(site, { waitUntil: 'commit' });
    const close = setTimeout(() => { void page.close(); }, 300);
    try { return { failure: await expectFailure(waitForVintedPage(page, site, async () => undefined), /关闭|closed/i) }; }
    finally { clearTimeout(close); }
  }),
  () => fixture('helper-unexpected-site', route => fulfill(route, 'Unexpected site'),
    async ({ page }) => ({ failure: await expectFailure(waitForVintedPage(page, site, async () => undefined,
      { navigate: 'https://unexpected.example.test/fixture' }), /非所属国家|站点/) })),
  () => fixture('helper-critical-xhr-failure', async (route, url) => url.pathname === '/api/required'
    ? route.fulfill({ status: 503, body: 'Unavailable' }) : fulfill(route, '<script>setTimeout(()=>fetch("/api/required"),300)</script>'),
  async ({ page }) => ({ failure: await expectFailure(waitForVintedPage(page, site, async () => undefined,
    { navigate: site, criticalRequest: request => new URL(request.url()).pathname === '/api/required' }), /HTTP 503/) })),
  () => fixture('helper-ancillary-failure-ignored', async (route, url) => url.pathname === '/analytics'
    ? route.fulfill({ status: 503, body: 'Unavailable' }) : fulfill(route, '<script>setTimeout(()=>fetch("/analytics").then(()=>document.body.dataset.ready="yes"),300)</script>'),
  async ({ page }) => {
    const result = await waitForVintedPage(page, site, async () => await page.evaluate(() => document.body?.dataset.ready) === 'yes' ? true : undefined,
      { navigate: site, criticalRequest: request => new URL(request.url()).pathname === '/api/required' });
    assert.equal(result, true);
    return { ancillary503Ignored: true };
  }),
];

try {
  const requestedCase = process.argv.find(value => value.startsWith('--case='));
  const index = requestedCase ? Number(requestedCase.slice(7)) : undefined;
  if (index !== undefined) assert.ok(Number.isInteger(index) && index >= 0 && index < cases.length, 'Invalid fixture case');
  const selected = index === undefined ? cases : [cases[index]];
  const settled = await Promise.allSettled(selected.map(run => run()));
  const results = settled.map((item, index) => item.status === 'fulfilled' ? item.value : item.reason.evidence ?? { name: `case-${index}`, status: 'failed', error: String(item.reason) });
  const output = { recordedAt: new Date().toISOString(), directory, fixtureOnly: true, networkPassthrough: 0,
    passed: results.filter(result => result.status === 'passed').length, total: results.length, results };
  await writeFile(path.join(directory, 'results.json'), JSON.stringify(output, null, 2));
  console.log('EVIDENCE ' + JSON.stringify(output));
  if (output.passed !== output.total) process.exitCode = 1;
} finally { await browser.close(); }
