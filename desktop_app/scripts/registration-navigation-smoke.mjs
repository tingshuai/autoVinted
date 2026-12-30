import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

// Every request is intercepted. The fault uses a real document replacement
// while a browser evaluation is pending; it never fabricates a Playwright error.
const modulePath = path.resolve(process.env.VINTED_NAVIGATION_MODULE ?? 'dist-electron/registration.js');
const { registerEmail } = await import(pathToFileURL(modulePath).href);
const directory = process.env.VINTED_NAVIGATION_EVIDENCE_DIR
  ?? 'D:/CodexData/CodexDownloads/vinted-test-evidence/registration-navigation-190-2026-12-29/fixtures';
await mkdir(directory, { recursive: true });
process.env.TEMP = directory;
process.env.TMP = directory;
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = path.join(directory, 'simulated-scenarios');
const site = 'https://www.vinted.co.uk/';
const boundary = 'Navigation acceptance stopped before filling registration fields';
const moduleHash = createHash('sha256').update(await readFile(modulePath)).digest('hex');
const cases = [
  { name: 'entry-check-document-replaced', stage: '打开注册入口', target: '/', entryClicks: 1, choiceClicks: 1 },
  { name: 'entry-already-arrived-no-reclick', stage: '打开注册入口', target: '/member/signup/select_type', entryClicks: 0, choiceClicks: 1 },
  { name: 'choice-check-document-replaced', stage: '选择邮箱注册', target: '/member/signup/select_type', entryClicks: 1, choiceClicks: 1 },
  { name: 'choice-already-arrived-no-reclick', stage: '选择邮箱注册', target: '/member/register/email', entryClicks: 1, choiceClicks: 0 },
  { name: 'navigation-unexpected-path-stops', stage: '打开注册入口', target: '/unexpected', failure: /非预期路径/, entryClicks: 0, choiceClicks: 0 },
  { name: 'navigation-wrong-country-stops', stage: '打开注册入口', target: 'https://www.vinted.it/', failure: /所属国家/, entryClicks: 0, choiceClicks: 0 },
  { name: 'navigation-http-error-stops', stage: '打开注册入口', target: '/member/signup/select_type', status: 503, failure: /HTTP 503/, entryClicks: 0, choiceClicks: 0 },
  { name: 'navigation-network-error-stops', stage: '打开注册入口', target: '/member/signup/select_type', networkError: true, failure: /网络请求失败/, entryClicks: 0, choiceClicks: 0 },
  { name: 'navigation-session-blocked-stops', stage: '打开注册入口', target: '/member/signup/select_type', blocked: true, failure: /Your session has been blocked/, entryClicks: 0, choiceClicks: 0 },
  { name: 'navigation-security-challenge-stops', stage: '打开注册入口', target: '/member/signup/select_type', challenge: true, failure: /安全验证/, entryClicks: 0, choiceClicks: 0 },
  { name: 'navigation-unrelated-evaluation-error-stops', stage: '打开注册入口', error: 'Unrelated evaluation defect', failure: /Unrelated evaluation defect/, entryClicks: 0, choiceClicks: 0 },
];
const selected = process.argv.find(arg => arg.startsWith('--case='))?.slice(7);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const spec of cases.filter(spec => !selected || spec.name === selected)) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    context.setDefaultTimeout(2500);
    let injected = false, checks = 0, currentStage, timer;
    const steps = [], requests = [], faults = [], clicks = { entry: 0, choice: 0, sell: 0 };
    let saves = 0, externalRequests = 0;
    await context.exposeBinding('navigationClick', (_source, type) => { clicks[type]++; });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      requests.push({ method: request.method(), origin: url.origin, path: url.pathname });
      if (request.method() !== 'GET') return route.abort('blockedbyclient');
      if (url.origin !== new URL(site).origin && !(spec.failure && spec.name === 'navigation-wrong-country-stops' && url.origin === 'https://www.vinted.it')) {
        externalRequests++;
        return route.abort('blockedbyclient');
      }
      if (injected && spec.networkError && url.pathname === spec.target) return route.abort('connectionrefused');
      let body;
      if (url.pathname === '/') body = '<header><a data-testid="header--login-button" href="/member/signup/select_type" onclick="navigationClick(\'entry\')">Sign up | Log in</a><a data-testid="header-upload-item-button" href="/member/signup/select_type" onclick="navigationClick(\'sell\')">Sell now</a></header>';
      else if (url.pathname === '/member/signup/select_type') body = spec.blocked && injected
        ? '<h1>Your session has been blocked</h1>'
        : '<main><a data-testid="auth-select-type--register-email" href="/member/register/email" onclick="navigationClick(\'choice\')">Or register with email</a></main>'
          + (spec.challenge && injected ? '<iframe title="Verification system" src="/challenge"></iframe>' : '');
      else if (url.pathname === '/member/register/email') body = '<form><input name="login"><input type="email" name="email"><input type="password"><button type="submit">Continue</button></form>';
      else body = '<main>Fixture page</main>';
      await route.fulfill({ status: injected && spec.status ? spec.status : 200, contentType: 'text/html', body: `<html lang="en"><title>Vinted</title><body style="font:16px sans-serif">${body}</body></html>` });
    });
    const page = await context.newPage();
    const evaluate = page.evaluate.bind(page);
    page.evaluate = async (fn, arg) => {
      // Locate performs check #1. Navigate's pre-click guard performs #2.
      if (currentStage === spec.stage && /const names =/.test(String(fn)) && ++checks === 2 && !injected) {
        injected = true;
        if (spec.error) return evaluate(() => { throw new Error('Unrelated evaluation defect'); });
        const before = page.url();
        // The second evaluation confirms the first command has entered the old
        // document before navigation destroys its actual execution context.
        const pending = evaluate(() => new Promise(() => {})).then(() => null, error => error);
        await evaluate(() => document.readyState);
        await page.goto(new URL(spec.target, site).href, { waitUntil: 'commit' }).catch(error => {
          if (!spec.networkError) throw error;
        });
        const error = await pending;
        assert.match(error?.message ?? '', /Execution context was destroyed|Cannot find context with specified id/);
        faults.push({ error: error.message, from: new URL(before).pathname, to: new URL(page.url()).pathname, actualDocumentReplacement: true });
        throw error;
      }
      return evaluate(fn, arg);
    };
    const started = Date.now();
    let result, thrown, screenshot;
    try {
      await page.goto(site);
      const watchdog = new Promise((_, reject) => {
        timer = setTimeout(() => { reject(new Error('Navigation fixture watchdog exceeded 25 seconds')); void context.close().catch(() => {}); }, 25000);
      });
      try {
        result = await Promise.race([registerEmail(page, { country: 'GB', platformUrl: site, email: 'navigation-fixture@example.test' }, async (action, operation) => {
          currentStage = action;
          checks = 0;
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
        }, async () => { saves++; assert.fail('Entry navigation must never save registration data'); }), watchdog]);
      } catch (error) { thrown = error; }
      clearTimeout(timer);
      assert.equal(injected, true, 'Must exercise the navigation guard, not merely a normal route');
      if (spec.failure) assert.match(thrown?.message ?? result?.remark ?? '', spec.failure);
      else {
        assert.equal(thrown, undefined);
        assert.equal(steps.find(step => step.action === '打开注册入口')?.status, 'passed');
        assert.equal(steps.find(step => step.action === '选择邮箱注册')?.status, 'passed');
        assert.ok(result.remark.endsWith(boundary));
        assert.equal(new URL(page.url()).pathname, '/member/register/email');
        assert.equal(await page.locator('input').evaluateAll(elements => elements.every(element => !element.value)), true);
      }
      assert.deepEqual(clicks, { entry: spec.entryClicks, choice: spec.choiceClicks, sell: 0 });
      assert.equal(saves, 0);
      assert.equal(requests.filter(request => request.method !== 'GET').length, 0);
      assert.equal(externalRequests, 0);
      if (!spec.error) assert.equal(faults.length, 1, 'Must observe a genuine destroyed context');
      screenshot = path.join(directory, `${spec.name}.png`);
      if (!page.isClosed()) await page.screenshot({ path: screenshot, fullPage: true });
      const evidence = { name: spec.name, fixture: true, status: 'passed', observedAt: new Date().toISOString(), durationMs: Date.now() - started,
        moduleHash, result, thrown: thrown?.message, steps, faults, clicks, requests, screenshot, accountWrites: saves, registrationSubmissions: 0 };
      results.push(evidence);
      await writeFile(path.join(directory, `${spec.name}.json`), JSON.stringify(evidence, null, 2));
      console.log('EVIDENCE ' + JSON.stringify(evidence));
    } catch (error) {
      screenshot = path.join(directory, `${spec.name}-failed.png`);
      if (!page.isClosed()) await page.screenshot({ path: screenshot, fullPage: true }).catch(() => { screenshot = undefined; });
      const evidence = { name: spec.name, status: 'failed', moduleHash, error: error.message, steps, faults, requests, clicks, screenshot };
      await writeFile(path.join(directory, `${spec.name}.json`), JSON.stringify(evidence, null, 2));
      console.error('EVIDENCE ' + JSON.stringify(evidence));
      throw error;
    } finally { clearTimeout(timer); await context.close(); }
  }
  assert.ok(results.length, 'No selected fixture ran');
  await writeFile(path.join(directory, 'receipt.json'), JSON.stringify({ moduleHash, results }, null, 2));
} finally { await browser.close(); }
