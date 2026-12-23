import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { spawnSync } from 'node:child_process';
const row = Number(process.env.VINTED_LIVE_ACCOUNT_ID);
assert.equal(row, 47, 'This regression acceptance requires explicit account 47 / window 2251');
const closed = spawnSync('powershell.exe', ['-NoProfile', '-Command', "$p=Get-Process electron -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'AutoVinted'; foreach($a in $p){[void]$a.CloseMainWindow(); if(!$a.WaitForExit(10000)){throw 'Desktop did not close'}}; exit 0"], { encoding: 'utf8' });
assert.equal(closed.status, 0, closed.stderr);
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.desktop);
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.locator('.mail-accounts-table tbody tr').nth(8).waitFor();
  await page.waitForTimeout(700);
  await page.evaluate(async row => { await window.desktop.openBoundWindow(row, 'GB'); }, row);
  const saved = await page.evaluate(async row => (await window.desktop.listEmailAccounts('GB')).emails.find(item => Number(item.id) === row), row);
  assert.ok(saved);
  assert.equal(saved.fields.shop_status.value, '待验证邮箱');
  assert.match(saved.fields.registration_remark.value, /邮箱验证/);
  assert.equal(saved.fields.shop_name.value, 'vt076c148c73');
  assert.ok(saved.fields.payment_method?.value, 'Open must backfill the rendered wallet provider');
  const actualRow = page.locator('.mail-accounts-table tbody tr').nth(8);
  await actualRow.getByText('待验证邮箱', { exact: true }).waitFor();
  assert.equal(await actualRow.getByRole('button', { name: '启动', exact: true }).isDisabled(), true);
  console.log(JSON.stringify({ row, window: saved.bitbrowser_window_seq, status: saved.fields.shop_status.value, paymentMethod: saved.fields.payment_method.value, username: saved.fields.shop_name.value, remark: saved.fields.registration_remark.value }));
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('email-accounts:list');
    ipcMain.handle('email-accounts:list', () => ({
      imports: [{ id: 1, filename: 'fixture.txt', email_count: 3, imported_at: new Date().toISOString() }],
      emails: ['待验证邮箱', '待验证手机号', '待验证身份ID'].map((status, index) => ({
        id: index + 1, email: `fixture${index}@example.test`, import_id: 1, filename: 'fixture.txt',
        imported_at: new Date().toISOString(), enabled: true, bitbrowser_window_id: `fixture-${index}`,
        fields: { shop_status: { value: status } },
      })),
    }));
  });
  await page.reload();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  for (const status of ['待验证邮箱', '待验证手机号', '待验证身份ID']) {
    const badge = page.locator('.shop-status-badge').filter({ hasText: status });
    await badge.scrollIntoViewIfNeeded();
    assert.equal(await badge.textContent(), status);
    assert.ok(await badge.evaluate(el => el.scrollWidth <= el.clientWidth && parseFloat(getComputedStyle(el).fontSize) >= 13));
    assert.equal(await badge.locator('xpath=ancestor::tr').getByRole('button', { name: '启动', exact: true }).isDisabled(), true);
  }
  console.log('PASS all three pending states display fully and cannot launch new registration');
} finally { await app.close(); }
