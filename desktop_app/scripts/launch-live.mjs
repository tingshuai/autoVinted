import { chromium, _electron as electron } from 'playwright';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

// Explicit account input prevents accidental batch registration during diagnosis.
const row = Number(process.env.VINTED_LIVE_ACCOUNT_ID);
const action = process.env.VINTED_LIVE_ACTION ?? 'launch';
if (!['launch', 'appeal', 'registration'].includes(action)) throw new Error('Unsupported live action');
if (!Number.isSafeInteger(row) || row < 1) throw new Error('VINTED_LIVE_ACCOUNT_ID is required');
const app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd() });
const events = [];
let page;
let verified = false;
app.on('console', message => console.error(message.text()));
try {
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.desktop);
  await page.evaluate(() => {
    window.liveEvents = [];
    window.desktop.onEvent(event => window.liveEvents.push(event));
  });
  await page.evaluate(async ({ row, action }) => {
    const result = await window.desktop.listEmailAccounts('GB');
    const account = result.emails.find(account => Number(account.id) === row);
    const eligible = action === 'appeal' ? ['已封禁'] : action === 'registration' ? ['未注册', '注册失败', '未知', '待验证手机号'] : ['未注册', '注册失败', '未知'];
    if (!account || !account.enabled || !eligible.includes(account.fields.shop_status.value)) throw new Error('Account is not eligible for the selected action');
    if (action === 'appeal') await window.desktop.startAppeal(row, 'GB');
    else if (action === 'registration') await window.desktop.startRegistration({ row, windowId: account.bitbrowser_window_id }, 'GB');
    else { window.liveSelectedId = row; }
  }, { row, action });
  if (action === 'launch') {
    await page.getByLabel('邮箱账号', { exact: true }).click();
    const accountRow = page.locator('.mail-accounts-table tbody tr').filter({ has: page.getByRole('button', { name: '启动', exact: true }) });
    const ids = await page.evaluate(async () => (await window.desktop.listEmailAccounts('GB')).emails.map(account => Number(account.id)));
    const index = ids.indexOf(row);
    assert.ok(index >= 0 && index < 20, 'Selected account must be visible on first page');
    await accountRow.nth(index).getByRole('button', { name: '启动', exact: true }).click();
  }
  await page.waitForFunction(() => window.liveEvents.some(event => event.type === 'queue' && ['completed', 'stopped'].includes(event.status)), undefined, { timeout: 840000 });
  events.push(...await page.evaluate(() => window.liveEvents));
  const failures = events.filter(event => event.type === 'account' && event.account.status === '失败' || event.type === 'appeal-error');
  console.log(JSON.stringify({ row, events: events.filter(event => event.type !== 'ip-refresh'), failures }));
  assert.equal(failures.length, 0, 'Launch reported a failed stage');
  const saved = await page.evaluate(async row => {
    const account = (await window.desktop.listEmailAccounts('GB')).emails.find(account => Number(account.id) === row);
    return { windowId: account?.bitbrowser_window_id, number: account?.fields.ad_phone_number?.value, status: account?.fields.shop_status?.value, username: account?.fields.shop_name?.value, paymentMethod: account?.fields.payment_method?.value };
  }, row);
  assert.ok(saved.windowId && saved.number, 'Window binding was not persisted');
  assert.ok((action === 'registration' ? ['正常', '已封禁', '待验证手机号'] : ['正常', '已申诉', '待验证手机号']).includes(saved.status), 'Registration/appeal outcome was not confirmed');
  if (saved.status === '待验证手机号') assert.ok(saved.paymentMethod, 'Phone waiting stage must collect payment provider');
  console.log(JSON.stringify({ verified: true, row, ...saved }));
  verified = true;
  const [port] = (await readFile(`D:/bitbrowser-cache/${saved.windowId}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  console.log(JSON.stringify({ row, tabs: tabs.filter(tab => tab.type === 'page').map(tab => ({ path: tab.url === 'about:blank' ? tab.url : new URL(tab.url).pathname })) }));
} finally {
  if (!events.length && page && !page.isClosed()) events.push(...await page.evaluate(() => window.liveEvents ?? []).catch(() => []));
  await mkdir('D:/CodexData/CodexDownloads/vinted-test-evidence', { recursive: true });
  if (!verified && page && !page.isClosed()) {
    let browser;
    try {
      const account = await page.evaluate(async row => (await window.desktop.listEmailAccounts('GB')).emails.find(account => Number(account.id) === row), row);
      const [port, socket] = (await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`, 'utf8')).trim().split(/\r?\n/);
      browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
      const target = browser.contexts()[0].pages().find(tab => tab.url().startsWith('https://www.vinted.co.uk/'));
      if (target) await target.screenshot({ path: `D:/CodexData/CodexDownloads/vinted-test-evidence/launch-${row}-${action}-failure.png` });
    } catch (error) { console.error('Failure evidence unavailable:', error.message); }
    finally { await browser?.close(); }
  }
  const evidence = JSON.stringify(events, null, 2);
  await writeFile(`D:/CodexData/CodexDownloads/vinted-test-evidence/launch-${row}-${action}-${Date.now()}.json`, evidence);
  await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/launch-live.json', evidence);
  await app.close();
}
