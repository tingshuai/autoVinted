import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { registerEmail } from '../dist-electron/registration.js';

// Exercise the actual registration entry and email-choice code, then stop
// before any account fields are filled or a registration can be submitted.
const directory = process.env.VINTED_ENTRY_EVIDENCE_DIR
  ?? 'D:/CodexData/CodexDownloads/vinted-test-evidence/registration-entry-2026-12-29';
await mkdir(directory, { recursive: true });
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = path.join(directory, process.argv.includes('--live') ? 'live-scenarios' : 'simulated-scenarios');
const site = 'https://www.vinted.co.uk/';
const boundary = 'Entry acceptance stopped before filling registration fields';
const results = [];

async function exercise(page, name, expectAmbiguity = false) {
  const steps = [];
  let saves = 0;
  const result = await registerEmail(page, { country: 'GB', platformUrl: site, email: 'entry-fixture@example.test' },
    async (action, operation) => {
      if (action === '填写邮箱注册表单') {
        steps.push({ action, status: 'not-executed', reason: boundary });
        throw new Error(boundary);
      }
      try {
        const value = await operation();
        steps.push({ action, status: 'passed' });
        return value;
      } catch (error) {
        steps.push({ action, status: 'failed', error: error.message });
        throw error;
      }
    }, async () => { saves++; assert.fail('Entry inspection must not write account data'); });
  assert.equal(saves, 0);
  if (expectAmbiguity) {
    assert.match(result.remark, /多个可见控件/);
    assert.equal(steps[0].action, '打开注册入口');
    assert.equal(steps[0].status, 'failed');
    assert.equal(new URL(page.url()).pathname, '/');
  } else {
    assert.equal(steps.find(step => step.action === '打开注册入口')?.status, 'passed', JSON.stringify({ name, result, steps }));
    assert.equal(steps.find(step => step.action === '选择邮箱注册')?.status, 'passed');
    assert.equal(new URL(page.url()).pathname, '/member/register/email');
    assert.ok(result.remark.endsWith(boundary));
    assert.equal(await page.locator('input').evaluateAll(elements => elements.every(element => !element.value)), true);
  }
  const evidence = { name, status: 'passed', observedAt: new Date().toISOString(), steps,
    path: new URL(page.url()).pathname, expectAmbiguity, accountWrites: saves, registrationSubmissions: 0 };
  results.push(evidence);
  console.log('EVIDENCE ' + JSON.stringify(evidence));
}

if (process.argv.includes('--live')) {
  // Explicit opt-in: only the two incident windows, using their existing CDP
  // sessions. Never create/reopen a window, refresh IP, fill or submit a form.
  for (const [account, id] of [[291, 'a06ba66ec405487abdfd6b4226f354e4'], [292, 'a01b02e0bd2e487289eea92a43c2427b']]) {
    const [port, socket] = (await readFile(`D:/bitbrowser-cache/${id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`, { timeout: 5000 });
    try {
      const page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().startsWith(site));
      assert.ok(page, 'Missing existing bound Vinted page');
      assert.equal(new URL(page.url()).pathname, '/', 'Expected unchanged incident homepage');
      await exercise(page, `live-entry-${account}`);
    } finally { await browser.close(); }
  }
} else {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const sell = '<a data-testid="header-upload-item-button" href="/member/signup/select_type">Sell now</a>';
    const login = '<a data-testid="header--login-button" href="/member/signup/select_type?ref_url=%2F"><span>Sign up | Log in</span></a>';
    const cases = [
      ['hydrated-login-and-sell', login + sell, false],
      ['fallback-login-and-sell', login.replace('header--login-button', 'header--login-button-fallback') + sell, false],
      ['named-login-and-sell', login.replace(' data-testid="header--login-button"', '') + sell, false],
      ['hidden-duplicate-login', login + login.replace('<a ', '<a style="display:none" ') + sell, false],
      ['ambiguous-login-stops', login + login + sell, true],
    ];
    for (const [name, header, ambiguous] of cases) {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      let posts = 0, sellClicks = 0, external = 0;
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(site).origin) { external++; return route.abort(); }
        if (route.request().method() !== 'GET') { posts++; return route.abort(); }
        let body;
        if (url.pathname === '/') body = `<header>${header}</header><script>
          document.querySelector('[data-testid="header-upload-item-button"]').onclick=event=>{event.preventDefault();window.sellClicks++};window.sellClicks=0;
        </script>`;
        else if (url.pathname === '/member/signup/select_type') body = '<main><a data-testid="auth-select-type--register-email" href="/member/register/email">Or register with email</a></main>';
        else if (url.pathname === '/member/register/email') body = '<form><input name="login"><input type="email" name="email"><input type="password"></form>';
        else throw new Error('Unexpected fixture navigation: ' + url.pathname);
        await route.fulfill({ contentType: 'text/html', body: `<html lang="en"><title>Vinted</title><body style="font:16px sans-serif">${body}</body></html>` });
      });
      const page = await context.newPage();
      await page.goto(site);
      // Record an unwanted selling-entry click even if it would navigate to
      // the same route; reaching the right URL alone cannot pass this check.
      await page.exposeFunction('reportSellClick', () => { sellClicks++; });
      await page.locator('[data-testid="header-upload-item-button"]').evaluate(element => {
        element.addEventListener('click', () => window.reportSellClick());
      });
      try {
        await exercise(page, name, ambiguous);
        assert.equal(posts, 0);
        assert.equal(sellClicks, 0);
        assert.equal(external, 0);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}
await writeFile(path.join(directory, process.argv.includes('--live') ? 'live-entry-acceptance.json' : 'fixture-entry-acceptance.json'), JSON.stringify(results, null, 2));
