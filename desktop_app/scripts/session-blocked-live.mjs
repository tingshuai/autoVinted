import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { registrationEligibility } from '../dist-electron/registration-eligibility.js';

const row = Number(process.argv.find(arg => arg.startsWith('--row='))?.slice(6));
const action = process.argv.includes('--queue') ? 'queue' : process.argv.includes('--launch') ? 'launch' : 'open';
assert.ok((action === 'open' && [291,292,294].includes(row)) || (action !== 'open' && [293,294].includes(row)), 'Only the authorized incident and fresh test accounts');
const directory = 'D:/CodexData/CodexDownloads/vinted-test-evidence/session-blocked-2026-12-29';
await mkdir(directory, { recursive: true });
const browser = await chromium.connectOverCDP('http://127.0.0.1:9457');
try {
  const page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('file:'));
  await page.waitForFunction(() => Boolean(window.desktop));
  const online = await page.evaluate(() => window.desktop.onlineStatus());
  if (online.required && !online.authenticated) {
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForFunction(async () => (await window.desktop.onlineStatus()).authenticated, undefined, { timeout: 30000 });
  }
  await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 30000 });
  const before = await page.evaluate(async row => (await window.desktop.listEmailAccounts('GB')).emails.find(item => Number(item.id) === row), row);
  assert.ok(before && before.enabled);
  if (action !== 'open') assert.equal(registrationEligibility(before.fields), 'eligible');
  await page.evaluate(row => {
    window.sessionBlockedLiveEvents = [];
    window.sessionBlockedLiveUnsubscribe?.();
    window.sessionBlockedLiveUnsubscribe = window.desktop.onEvent(event => {
      if (String(event.row ?? event.account?.row) !== String(row)) return;
      window.sessionBlockedLiveEvents.push({ at: new Date().toISOString(), type: event.type, runId: event.runId,
        active: event.active, status: event.status, account: event.account && { row: event.account.row, status: event.account.status,
          detail: event.account.detail, recordingStatus: event.account.recordingStatus, cleanupStatus: event.account.cleanupStatus } });
    });
  }, row);
  if (!await page.getByPlaceholder('输入完整 ID').isVisible()) await page.getByText('邮箱账号', { exact: true }).click();
  await page.getByPlaceholder('输入完整 ID').fill(String(row));
  const tableRow = page.locator('.mail-accounts-table tbody tr').filter({ has: page.getByRole('cell', { name: String(row), exact: true }) });
  assert.equal(await tableRow.count(), 1);
  if (action === 'queue') {
    await tableRow.getByRole('checkbox', { name: `选择账号 ${row}`, exact: true }).check();
    await page.getByRole('button', { name: '加入队列', exact: true }).click();
    await page.getByText('工作台', { exact: true }).click();
    await page.getByRole('button', { name: '比特启动', exact: true }).click();
  } else {
    const button = tableRow.getByRole('button', { name: action === 'launch' ? '启动' : '打开', exact: true });
    assert.equal(await button.isEnabled(), true, 'The real account-row entry must be available');
    await button.click();
    if (action === 'launch' && before.registration_route === null) {
      await page.getByRole('menuitem', { name: '比特启动', exact: true }).click();
    }
  }
  await page.waitForFunction(() => window.sessionBlockedLiveEvents.some(e => e.type === 'task-state' && e.active === false), undefined, { timeout: 600000 });
  await page.waitForTimeout(100);
  const uiMessages = await page.locator('.copy-toast,.notice-notification').allTextContents();
  const after = await page.evaluate(async row => (await window.desktop.listEmailAccounts('GB')).emails.find(item => Number(item.id) === row), row);
  const fields = ['shop_status','registration_confirmed','registration_submitted_at','registration_remark'];
  const safe = account => ({ id: account.id, window: account.bitbrowser_window_id, seq: account.bitbrowser_window_seq,
    fields: Object.fromEntries(fields.map(key => [key, account.fields?.[key]?.value ?? null])) });
  const events = await page.evaluate(() => window.sessionBlockedLiveEvents);
  const unchanged = action !== 'open' || ['registration_attempt','registration_password_attempt','registration_submitted_at']
    .every(key => before.fields?.[key]?.value === after.fields?.[key]?.value);
  assert.ok(unchanged, 'The incident account must retain its original submission and candidate');
  const receipt = { row, action, recordedAt: new Date().toISOString(), before: safe(before), after: safe(after),
    eligibility: registrationEligibility(after.fields), submissionEvidenceUnchanged: unchanged, uiMessages, events };
  await writeFile(`${directory}/live-${action}-${row}.json`, JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
} finally { await browser.close(); }
