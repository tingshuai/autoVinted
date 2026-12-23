import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { spawnSync } from 'node:child_process';
import { registrationEligibility } from '../dist-electron/registration-eligibility.js';

const closed = spawnSync('powershell.exe', ['-NoProfile', '-Command', String.raw`
  $owned=Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object ExecutablePath -eq $env:VINTED_ELIGIBILITY_EXE
  foreach($item in ($owned | Where-Object {$_.CommandLine -notmatch '--type=|dist-electron\\'})) {
    $p=Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
    if($p){[void]$p.CloseMainWindow();if(!$p.WaitForExit(15000)){throw 'Desktop did not close gracefully'}}
  }
`], { encoding: 'utf8', env: { ...process.env, VINTED_ELIGIBILITY_EXE: electronPath }, timeout: 25000 });
assert.equal(closed.status, 0, closed.stderr);
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env: { ...process.env, VITE_DEV_SERVER_URL: '' } });
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.desktop);
  await page.getByLabel('邮箱账号', { exact: true }).click();
  const data = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  assert.ok(data.emails.length);
  const target = data.emails.find(row => Number(row.id) === 47);
  assert.ok(target, 'Historical account 47 must exist');
  assert.equal(target.fields.registration_confirmed.value, 'true');
  for (let index = 0; index < data.emails.length; index++) {
    const item = data.emails[index];
    const row = page.locator('.mail-accounts-table tbody tr').nth(index);
    const eligible = registrationEligibility(item.fields) === 'eligible';
    assert.equal(await row.getByRole('button', { name: '启动', exact: true }).isDisabled(), !eligible);
    assert.equal(await row.getByRole('button', { name: '邮箱注册', exact: true }).isDisabled(), !eligible || !item.bitbrowser_window_id);
    if (registrationEligibility(item.fields) === 'registered') assert.equal(item.fields.registration_confirmed.value, 'true');
  }
  for (const action of ['registration', 'queue']) {
    const rejection = await page.evaluate(async ({ target, action }) => {
      try {
        if (action === 'queue') await window.desktop.start([{ row: Number(target.id) }], 1, 'GB', true);
        else await window.desktop.startRegistration({ row: Number(target.id), windowId: target.bitbrowser_window_id }, 'GB');
        return '';
      } catch (error) { return String(error); }
    }, { target, action });
    assert.match(rejection, /不得再次注册/);
  }
  console.log(`PASS ${data.emails.length} production rows, historical facts and both real IPC guards`);
  // Only replace reads in this disposable process; never change production accounts.
  await app.evaluate(({ ipcMain }) => {
    const fixtures = [
      { shop_status: { value: '待验证邮箱' } },
      { shop_status: { value: '未来状态' }, registration_confirmed: { value: 'true' } },
      { shop_status: { value: '注册失败' }, registration_submitted_at: { value: '2026-01-01T00:00:00Z' } },
      { shop_status: { value: '未来未知状态' } },
      { shop_status: { value: '未注册' } },
    ];
    ipcMain.removeHandler('email-accounts:list');
    ipcMain.handle('email-accounts:list', () => ({ imports: [], emails: fixtures.map((fields, index) => ({
      id: index + 1, fields, email: `fixture${index}@example.test`, import_id: 1,
      filename: 'fixture.txt', imported_at: new Date().toISOString(), enabled: true, bitbrowser_window_id: 'fixture',
    })) }));
  });
  await page.reload();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.locator('.mail-accounts-table tbody tr').nth(4).waitFor();
  for (let index = 0; index < 5; index++) {
    const row = page.locator('.mail-accounts-table tbody tr').nth(index);
    for (const name of ['启动', '邮箱注册']) assert.equal(await row.getByRole('button', { name, exact: true }).isDisabled(), index !== 4);
    assert.equal(await row.getByRole('button', { name: '打开', exact: true }).isDisabled(), false);
  }
  console.log('PASS pending, future registered, ambiguous submission and unknown states cannot register; review remains available');
} finally { await app.close(); }
