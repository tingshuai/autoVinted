import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { spawnSync } from 'node:child_process';
import { sortRemarkEntriesNewestFirst } from '../src/remark-order.ts';
const closed = spawnSync('powershell.exe', ['-NoProfile', '-Command', "$p=Get-Process electron -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'AutoVinted'; foreach($a in $p){[void]$a.CloseMainWindow(); if(!$a.WaitForExit(10000)){throw 'Desktop did not close'}}; exit 0"], { encoding: 'utf8' });
assert.equal(closed.status, 0, closed.stderr);
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
  const page = await app.firstWindow();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  const remarks = page.locator('.mail-remark');
  await remarks.first().waitFor();
  const accounts = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  const expectedRemarks = new Set(accounts.emails.map(account => account.fields?.registration_remark?.value).filter(Boolean).map(sortRemarkEntriesNewestFirst));
  assert.ok([...expectedRemarks].some(value => (value.match(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\]/g) ?? []).length > 1), 'Need a real account with multiple timestamped remarks');
  for (const index of [0, 1, await remarks.count() - 1]) {
    const remark = remarks.nth(index);
    const expected = await remark.textContent();
    assert.ok(expected);
    assert.ok(expectedRemarks.has(expected), 'Account preview must display stored remarks newest first');
    await remark.hover();
    const tooltip = page.getByRole('tooltip');
    await tooltip.waitFor();
    assert.equal((await tooltip.locator('.remark-line').allTextContents()).join('\n'), expected);
    assert.ok(await tooltip.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 13));
    await page.mouse.move(5, 5);
    await tooltip.waitFor({ state: 'hidden' });
  }
  await remarks.first().focus();
  await page.getByRole('tooltip').waitFor();
  assert.equal((await page.getByRole('tooltip').locator('.remark-line').allTextContents()).join('\n'), await remarks.first().textContent());
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
  console.log('PASS real account remarks: descending time, full hover text, keyboard focus, minimum 13px, fixed page layout');
} finally { await app.close(); }
