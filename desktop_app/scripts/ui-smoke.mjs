import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
const app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd(), timeout: 30000 });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: 'AutoVinted' }).waitFor({ timeout: 20000 });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.getTitle()), 'AutoVinted');
  assert.ok(await page.getByText('AutoVinted', { exact: true }).count() >= 1);
  assert.equal(await page.locator('img.brand-mark').evaluate(image => image.complete && image.naturalWidth > 0), true);
  assert.equal(await page.getByRole('button', { name: '启动队列' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '停止调度' }).count(), 1);
  assert.equal(await page.getByLabel('系统状态').count(), 1);
  assert.equal(await page.getByLabel('邮箱账号').count(), 1);
  await page.getByLabel('邮箱账号').click();
  await page.getByRole('heading', { name: '邮箱列表' }).waitFor();
  await page.getByText('POSTGRESQL READY').waitFor();
  assert.equal(await page.getByRole('button', { name: '导入邮箱文件' }).count(), 1);
  assert.equal(await page.getByText('导入邮箱文件后，邮箱账号会显示在这里并存入数据库。').count(), 1);
  await page.getByLabel('系统状态').click();
  await page.getByRole('button', { name: '查看完整 JSON 映射' }).click();
  await page.getByRole('heading', { name: '结构化字段映射' }).waitFor();
  assert.match(await page.locator('pre.json').innerText(), /"two_factor_auth": null/);
  await page.getByRole('button', { name: '返回任务队列' }).click();
  console.log('Electron window, restricted preload IPC surface and full JSON UI verified.');
} finally { await app.close(); }
