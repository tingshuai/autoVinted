import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { chromium } from 'playwright';
import { BitBrowserApi, XinlanMailbox } from '../dist-electron/adapters.js';
import { BhMailerApi } from '../dist-electron/bhmailer-api.js';
import { ensureBitBrowser } from '../dist-electron/bitbrowser-service.js';
import { inspectAccountSession, loginBoundAccount } from '../dist-electron/login.js';
import { verifyRegistrationEmail } from '../dist-electron/email-verification.js';
import { registrationFieldPatch, formatRemarkEntry } from '../dist-electron/registration-result.js';
import { EmailVerificationBlockedError } from '../dist-electron/slider-challenge.js';
import { scenarioScreenshot } from '../dist-electron/registration-evidence.js';

const accountId = Number(process.env.VINTED_VERIFY_ACCOUNT_ID);
assert.ok(Number.isSafeInteger(accountId) && accountId > 0, 'Set VINTED_VERIFY_ACCOUNT_ID to the selected account');
const evidenceDir = 'D:/CodexData/CodexDownloads/vinted-test-evidence/bound-email-verification';
await mkdir(evidenceDir, { recursive: true });
const evidenceFile = `${evidenceDir}/${accountId}-${randomUUID()}.json`;
const events = [];
const step = async (name, operation, evidence) => {
  const startedAt = new Date().toISOString();
  try {
    const result = await operation();
    events.push({ name, startedAt, endedAt: new Date().toISOString(), outcome: 'completed', evidence });
    return result;
  } catch (error) {
    events.push({ name, startedAt, endedAt: new Date().toISOString(), outcome: 'failed', reason: String(error), evidence });
    throw error;
  }
};

const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45432), user: 'autovinted', database: 'autovinted' });
const bitbrowser = new BitBrowserApi();
let browser;
let account;
let dbConnected = false;
let outcome = 'failed';
let reason = '';
let recorderRunId;
let recorderError;
try {
  await db.connect();
  dbConnected = true;
  const found = await db.query('SELECT id, country_code, email, bitbrowser_window_id, fields FROM email_accounts WHERE id=$1', [accountId]);
  assert.equal(found.rows.length, 1, 'Selected account is missing');
  account = found.rows[0];
  assert.equal(account.country_code, 'GB', 'This verification route requires a GB account');
  assert.ok(account.bitbrowser_window_id, 'Selected account has no bound BitBrowser window');
  assert.equal(account.fields.registration_confirmed?.value, 'true', 'Selected account registration is unconfirmed');
  const platformUrl = 'https://www.vinted.co.uk/';
  const previouslyRequestedAfter = process.env.VINTED_VERIFY_REQUESTED_AFTER
    ? Date.parse(process.env.VINTED_VERIFY_REQUESTED_AFTER) : undefined;
  if (process.env.VINTED_VERIFY_REQUESTED_AFTER) assert.ok(Number.isFinite(previouslyRequestedAfter)
    && previouslyRequestedAfter < Date.now() && previouslyRequestedAfter > Date.now() - 30 * 60000,
  'The supplied request time must be a recent, valid timestamp');
  const email = account.fields.shop_email?.value;
  assert.equal(email?.trim().toLowerCase(), account.email.toLowerCase(), 'Bound store email does not match the account');
  const mailbox = XinlanMailbox.fromEnv();
  assert.ok(mailbox, 'Xinlan HTTP API is not configured');
  const xinlan = BhMailerApi.fromEnv();
  const mailAccount = await xinlan.getAccount(email, false);
  assert.equal(mailAccount.code, 0, 'Xinlan cannot find the selected mailbox');
  events.push({ name: '读取心蓝邮箱上次状态', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(),
    outcome: 'completed', evidence: { previousStatus: mailAccount.data?.status } });

  await ensureBitBrowser(bitbrowser);
  const opened = await bitbrowser.open(account.bitbrowser_window_id);
  const endpoint = opened.data?.ws ?? opened.data?.wsEndpoint ?? opened.data?.http;
  assert.ok(endpoint, 'BitBrowser did not return a CDP endpoint');
  browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  assert.ok(context, 'Bound window has no browser context');
  const page = context.pages().find(candidate => {
    try { return new URL(candidate.url()).origin === new URL(platformUrl).origin; }
    catch { return false; }
  }) ?? await context.newPage();
  if (new URL(page.url()).origin !== new URL(platformUrl).origin) {
    await page.goto(platformUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  const url = new URL(page.url());
  const directCodePage = url.origin === new URL(platformUrl).origin
    && url.pathname === '/users/verification/email_code'
    && ['enterCode', 'notReceiveEmail'].includes(url.searchParams.get('view'));
  if (directCodePage) {
    assert.ok((await page.locator('body').innerText()).toLowerCase().includes(email.toLowerCase())
      || await page.locator('input[name="email"]:visible').inputValue().then(value => value.toLowerCase() === email.toLowerCase()).catch(() => false),
    'The restored verification page does not belong to this mailbox');
    await step('记录绑定窗口邮箱验证现场', async () => {}, await scenarioScreenshot(page,
      { account_row: accountId, window_id: account.bitbrowser_window_id, action: 'bound-email-before-code' }));
  } else {
    let observed = await step('核对绑定账号设置和邮箱状态', () => inspectAccountSession(page, platformUrl, email, step));
    if (!observed) observed = await step('恢复绑定账号登录', () => loginBoundAccount(page, {
      platformUrl, email, password: account.fields.shop_password?.value,
      previousStatus: account.fields.shop_status?.value,
    }, step));
    assert.equal(observed?.status, '待验证邮箱', `Current protected settings do not confirm pending email verification: ${observed?.remark ?? 'unknown'}`);
  }
  await verifyRegistrationEmail(page, {
    email, platformUrl, mailbox, openFromConfirmedSettings: !directCodePage, skipSlider: true,
    requestedAfter: previouslyRequestedAfter,
    timeoutMs: Number(process.env.VINTED_VERIFY_TIMEOUT_MS ?? 180000),
    mailPassword: account.fields.shop_email_password?.value,
    twoFactorAuth: account.fields.two_factor_auth?.value,
    loginCredentials: account.fields.login_credentials?.value,
    recoveryEmail: account.fields.recovery_email?.value,
  }, step);
  const verified = await step('再次核对绑定邮箱和后续验证状态', () => inspectAccountSession(page, platformUrl, email, step));
  assert.ok(verified && !['待验证邮箱', '已封禁'].includes(verified.status), 'Email verification was not confirmed in protected settings');
  const patch = registrationFieldPatch({ ...verified, remark: `邮箱验证已通过受保护设置核实；${verified.remark}` });
  const entry = patch.registration_remark?.value;
  delete patch.registration_remark;
  const updated = await db.query(`UPDATE email_accounts SET fields=fields || $1::jsonb || jsonb_build_object('registration_remark', jsonb_build_object('label','备注','value',concat_ws(E'\n',NULLIF(fields->'registration_remark'->>'value',''),$2::text)))
    WHERE id=$3 AND country_code='GB' AND bitbrowser_window_id=$4 AND fields->'registration_confirmed'->>'value'='true' RETURNING id`,
  [JSON.stringify(patch), entry, accountId, account.bitbrowser_window_id]);
  assert.equal(updated.rows.length, 1, 'Account changed before verified status could be saved');
  outcome = verified.status;
} catch (error) {
  reason = error instanceof Error ? error.message : String(error);
  if (browser?.contexts()[0]) {
    const candidate = browser.contexts()[0].pages().find(page => page.url().startsWith('https://www.vinted.co.uk/'));
    if (candidate) await step('记录独立邮箱验证终止现场', async () => {}, await scenarioScreenshot(candidate,
      { account_row: accountId, window_id: account?.bitbrowser_window_id, action: 'bound-email-terminal' })).catch(() => {});
  }
  if (account && dbConnected) {
    const blocked = error instanceof EmailVerificationBlockedError;
    const failureEvidence = [...events].reverse().find(event => event.name === '记录邮箱验证会话被站点阻断')?.evidence?.screenshot;
    const note = formatRemarkEntry(blocked
      ? `验证邮箱失败：${reason}${failureEvidence ? `；现场 ${failureEvidence}` : ''}`
      : `邮箱验证未完成，保留原状态：${reason}`);
    const update = blocked
      ? `UPDATE email_accounts SET fields=jsonb_set(jsonb_set(fields,'{shop_status}',jsonb_build_object('label','店铺状态','value','验证邮箱失败')),'{registration_remark}',jsonb_build_object('label','备注','value',concat_ws(E'\n',NULLIF(fields->'registration_remark'->>'value',''),$1::text))) WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 AND fields->'registration_confirmed'->>'value'='true' AND fields->'shop_status'->>'value' IN ('待验证邮箱','验证邮箱失败') RETURNING id`
      : `UPDATE email_accounts SET fields=jsonb_set(fields,'{registration_remark}',jsonb_build_object('label','备注','value',concat_ws(E'\n',NULLIF(fields->'registration_remark'->>'value',''),$1::text))) WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 RETURNING id`;
    try {
      const saved = await db.query(update, [note, accountId, account.country_code, account.bitbrowser_window_id]);
      if (saved.rowCount !== 1) throw new Error('账号状态或绑定窗口已变化');
      if (blocked) outcome = '验证邮箱失败';
    } catch (saveError) { reason += `；保存失败：${String(saveError)}`; }
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  try {
    const base = (process.env.VINTED_TEST_DB_URL ?? 'http://127.0.0.1:8765').replace(/\/$/, '');
    const request = async (method, route, body) => {
      const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`Recorder ${route} returned HTTP ${response.status}`);
    };
    const hashes = {};
    for (const file of ['login.js', 'registration.js', 'email-verification.js', 'slider-challenge.js']) {
      hashes[file] = createHash('sha256').update(await readFile(new URL(`../dist-electron/${file}`, import.meta.url))).digest('hex');
    }
    recorderRunId = randomUUID();
    await request('POST', '/runs', { id: recorderRunId, project: 'Vinted BitBrowser Desktop', flow_name: 'Bound account email verification',
      flow_version: 'desktop-email-v5', app_name: 'BitBrowser Desktop', status: 'running',
      metadata_json: { account_row: accountId, country: account?.country_code, window_id: account?.bitbrowser_window_id,
        module_hashes: hashes, recorded_from_step_log: true, evidence_file: evidenceFile } });
    for (const [index, event] of events.entries()) {
      const id = randomUUID();
      await request('POST', '/steps', { id, run_id: recorderRunId, seq: index + 1, action: event.name,
        status: 'running', started_at: event.startedAt, metadata_json: { account_row: accountId, window_id: account?.bitbrowser_window_id,
          screenshot: event.evidence?.screenshot, reason: event.reason } });
      await request('PATCH', `/steps/${id}`, { status: event.outcome === 'failed' ? 'failed' : 'passed', ended_at: event.endedAt,
        error_message: event.reason });
    }
    await request('PATCH', `/runs/${recorderRunId}`, { status: ['failed', '验证邮箱失败'].includes(outcome) ? 'failed' : 'passed',
      ended_at: new Date().toISOString(), result_code: outcome, summary: reason || outcome });
  } catch (error) { recorderError = String(error); }
  await writeFile(evidenceFile, JSON.stringify({ accountId, country: account?.country_code, windowId: account?.bitbrowser_window_id,
    outcome, reason, events, recorderRunId, recorderError, windowKeptOpen: !!account,
    completedAt: new Date().toISOString() }, null, 2));
  if (dbConnected) await db.end();
}
console.log(JSON.stringify({ accountId, outcome, reason, evidenceFile }));
if (['failed', '验证邮箱失败'].includes(outcome)) process.exitCode = 1;
