import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { registerEmail } from '../dist-electron/registration.js';
import { inspectAccountSession, loginBoundAccount } from '../dist-electron/login.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { sessionBlocked, SessionBlockedError } from '../dist-electron/session-blocked.js';
import { loadVintedHomepage } from '../dist-electron/vinted-page-wait.js';

const directory = process.env.VINTED_BLOCKED_EVIDENCE_DIR ?? 'D:/CodexData/CodexDownloads/vinted-test-evidence/session-blocked-2026-12-29/fixtures';
await mkdir(directory, { recursive: true });
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = path.join(directory, 'simulated-scenarios');
const site = 'https://www.vinted.co.uk/';
const document = body => `<html lang="en"><title>Vinted</title><body style="font:16px sans-serif">${body}</body></html>`;
const form = '<form method="POST" action="/submit"><input name="login"><input name="email" type="email"><input name="password" type="password"><label for="terms"><input id="terms" type="checkbox">Terms</label><button type="submit">Continue</button></form>';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function exercise(name, kind) {
  const detail = `We have temporarily blocked your access (fixture ${kind}).`;
  const blocked = `<h1>Your session has been blocked</h1><p>${detail}</p><p>You can try:</p><p>ID: fixture-reference</p>`;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const steps = [], saves = [];
  let posts = 0, externalRequests = 0, settings = 0;
  const started = Date.now();
  const step = async (action, operation, evidence) => {
    try { const value = await operation(); steps.push({ action, status: 'passed', evidence }); return value; }
    catch (error) { steps.push({ action, status: 'failed', error: error.message }); throw error; }
  };
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(site).origin) { externalRequests++; return route.abort(); }
    if (url.pathname === '/never-replies') return;
    if (route.request().method() === 'POST') {
      posts++;
      return route.fulfill({ status: kind === 'official-refusal' ? 403 : 200, contentType: 'text/html', body: document(kind === 'official-refusal'
        ? `<script>location.replace('/member/register/email?blocked=1')</script>` : kind === 'frame-after-submit'
        ? '<iframe title="Verification system" src="/blocked-frame"></iframe>'
        : kind === 'late-frame-after-submit' ? '<iframe title="Verification system" src="/waiting-frame"></iframe>'
        : blocked) });
    }
    if (url.pathname === '/blocked-frame') return route.fulfill({ status: 403, contentType: 'text/html', body: document(blocked) });
    if (url.pathname === '/waiting-frame') return route.fulfill({ contentType: 'text/html', body: document(`<p>Verification system</p><script>setTimeout(()=>document.body.innerHTML=${JSON.stringify(blocked)},600)</script>`) });
    if (url.pathname === '/settings/account') { settings++; if (['settings-stalled-guard','late-settings-stalled'].includes(kind)) return;
      return route.fulfill({ status: 403, contentType: 'text/html', body: document(blocked) }); }
    if (kind === 'official-refusal' && url.searchParams.has('blocked')) return route.fulfill({ contentType: 'text/html', body: document(blocked) });
    if (kind === 'stalled-frame') return route.fulfill({ contentType: 'text/html', body: document(blocked+'<iframe src="/never-replies"></iframe>') });
    if (kind === 'hidden-body') return route.fulfill({ contentType: 'text/html', body: document('<div style="display:none">'+blocked+'</div><main>Ready</main>') });
    if (kind === 'transparent-frame') return route.fulfill({ contentType: 'text/html', body: document('<main>Ready</main><iframe style="opacity:0" src="/blocked-frame"></iframe>') });
    if (['settings-stalled-guard','late-settings-stalled'].includes(kind)) return route.fulfill({ contentType: 'text/html', body: document(
      `${kind === 'late-settings-stalled' ? '<iframe title="Verification system" srcdoc="Loading"></iframe>' : '<main>Bound page</main>'}<script>setTimeout(()=>document.body.innerHTML=${JSON.stringify(blocked)},${kind === 'late-settings-stalled'?31000:600})</script>`) });
    return route.fulfill({ contentType: 'text/html', body: document(kind === 'pre-submit' || kind === 'homepage' || kind === 'login-existing'
      ? blocked : kind === 'hidden-frame' ? '<main>Ready</main><iframe style="display:none" src="/blocked-frame"></iframe>' : kind === 'official-refusal' ? form.replace('/submit','/web/api/auth/email-register') : form) });
  });
  let result;
  try {
    await page.goto(site + 'member/register/email', { waitUntil: 'domcontentloaded' });
    if (['hidden-frame','hidden-body','transparent-frame'].includes(kind)) { assert.equal(await sessionBlocked(page), false); result = { hiddenIgnored: true }; }
    else if (kind === 'stalled-frame') {
      assert.equal(await sessionBlocked(page), true);
      assert.ok(Date.now()-started<5000,'A frame without an execution context must not hang terminal observation');
      result = { boundedObservation: true };
    } else if (kind === 'settings-stalled-guard') {
      result = await inspectAccountSession(page, site, 'fixture@example.test', step);
      assert.equal(result.status,'session blocked');assert.equal(settings,1);
      assert.ok(Date.now()-started<8000,'A stalled settings navigation must still observe the bound page');
      assert.equal(result.submitted,undefined);
    } else if (kind === 'late-settings-stalled') {
      result = await registerEmail(page,{country:'GB',platformUrl:site,email:'fixture@example.test',attemptedUsername:'previous',registrationSubmittedAt:'2026-12-29T14:00:00Z'},step,async()=>assert.fail('No resubmission or accepted fact'));
      assert.equal(result.status,'session blocked');assert.equal(result.submitted,undefined);
      assert.equal(registrationFieldPatch(result).registration_confirmed,undefined);assert.equal(posts,0);assert.equal(settings,1);
    }
    else if (kind === 'homepage') {
      await assert.rejects(loadVintedHomepage(page, site, step), SessionBlockedError);
      result = { terminalError: 'SessionBlockedError' };
    } else if (kind.startsWith('login-')) {
      result = await loginBoundAccount(page, { platformUrl: site, email: 'fixture@example.test', previousStatus: '未知' }, step);
      assert.equal(result.status, kind === 'official-refusal' ? '未注册' : 'session blocked');
      assert.equal(result.preserveStatus, undefined);
    } else {
      result = await registerEmail(page, { country: 'GB', platformUrl: site, email: 'fixture@example.test' }, step,
        async (value, beforeSubmit) => saves.push({ beforeSubmit, fields: Object.keys(registrationFieldPatch(value)) }));
      assert.equal(result.status, kind === 'official-refusal' ? '未注册' : 'session blocked');
      if (kind === 'official-refusal') {
        assert.equal(result.registrationUnregistered, true);
        assert.equal(registrationFieldPatch(result).registration_cleanup_state.value, 'pending');
      }
      assert.equal(result.submitted, undefined);
      assert.equal(registrationFieldPatch(result).registration_confirmed, undefined);
      assert.equal(registrationFieldPatch(result).shop_name, undefined);
      assert.equal(steps.filter(s => s.action === '记录 session blocked 会话阻断现场').length, 1);
      assert.equal(posts, kind === 'pre-submit' ? 0 : 1);
      assert.equal(saves.length, kind === 'pre-submit' ? 0 : 1);
      assert.equal(settings, 0, 'Stop at the block without navigating to protected settings');
    }
    if (result.remark) {
      assert.ok(registrationFieldPatch(result).registration_remark.value.includes(`平台说明：${detail}`));
      assert.doesNotMatch(result.remark, /You can try|fixture-reference/);
    }
    assert.equal(externalRequests, 0);
    const evidence = { name, fixtureOnly: true, status: 'passed', durationMs: Date.now() - started,
      posts, settingsRequests: settings, externalRequests, saves, steps,
      result: { status: result.status, submitted: result.submitted, remark: result.remark, ...result.hiddenIgnored && { hiddenIgnored: true } } };
    await writeFile(path.join(directory, name + '.json'), JSON.stringify(evidence, null, 2));
    return evidence;
  } finally { await context.close(); }
}
try {
  const kinds = ['pre-submit', 'main-after-submit', 'frame-after-submit', 'late-frame-after-submit', 'official-refusal', 'homepage', 'login-existing', 'login-settings', 'hidden-frame','hidden-body','transparent-frame','stalled-frame','settings-stalled-guard','late-settings-stalled'];
  const results = await Promise.allSettled(kinds.map(kind => exercise(kind, kind)));
  const receipt = results.map((item, index) => item.status === 'fulfilled' ? item.value : { name: kinds[index], status: 'failed', error: item.reason.stack });
  await writeFile(path.join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt.map(({name,status,posts,error})=>({name,status,posts,error}))));
  assert.ok(receipt.every(result => result.status === 'passed'));
} finally { await browser.close(); }
