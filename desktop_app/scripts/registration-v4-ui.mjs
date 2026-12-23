import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
const expectedStatus = process.env.VINTED_EXPECT_SHOP_STATUS ?? '待验证手机号';
let diagnostics = '';
app.process().stderr?.on('data', chunk => { diagnostics += chunk.toString(); });
try {
  const page = await app.firstWindow();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.getByRole('heading', { name: '邮箱账号' }).waitFor();
  await page.getByRole('columnheader', { name: '支付方式', exact: true }).waitFor();
  const row = page.locator('.mail-accounts-table tbody tr').filter({ has: page.getByRole('cell', { name: '2220', exact: true }) });
  assert.equal(await row.count(), 1);
  assert.equal(await row.getByText(expectedStatus, { exact: true }).count(), 1);
  assert.equal(await row.getByText('VintedPay', { exact: true }).count(), 1);
  assert.equal(await row.getByRole('button', { name: '启动', exact: true }).isEnabled(), false);
  assert.equal(await row.getByRole('button', { name: '邮箱注册', exact: true }).isEnabled(), expectedStatus === '待验证手机号');
  for (const width of [1100, 1460]) {
    await page.setViewportSize({ width, height: 740 });
    assert.equal(await row.getByText(expectedStatus, { exact: true }).evaluate(element => getComputedStyle(element).fontSize), '15px');
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight === document.documentElement.clientHeight));
    assert.ok(await page.locator('.mail-accounts-table th').evaluateAll(elements => elements.every(element => getComputedStyle(element).position === 'sticky')));
  }
  console.log('PASS phone waiting/payment provider UI, eligibility, layout and minimum text size');
} finally { await app.close(); }
assert.doesNotMatch(diagnostics, /Object has been destroyed|Uncaught Exception|ERR_IPC_CHANNEL_CLOSED/);
console.log('PASS Electron closed with worker cleanup and no destroyed-object exception');
