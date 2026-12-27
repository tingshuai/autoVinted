import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const playwright = require(process.env.AUTOVINTED_TEST_PLAYWRIGHT || 'playwright');
const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const data = process.env.AUTOVINTED_TEST_DESKTOP_DATA;
if (!data || !path.isAbsolute(data)) throw new Error('Set AUTOVINTED_TEST_DESKTOP_DATA to an isolated absolute directory.');
await fs.mkdir(data, { recursive: true });
const fixture = path.join(data, 'fixture.txt');
await fs.writeFile(fixture, 'fixture@example.test----example-secret----backup@example.test\n');
const packaged = process.env.AUTOVINTED_TEST_DESKTOP_EXE;
const electron = await playwright._electron.launch({
  executablePath: packaged || path.join(project, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: packaged ? [] : [project],
  env: { ...process.env, AUTOVINTED_IOS_DATA: data },
  timeout: 20000,
});
try {
  const page = await electron.firstWindow({ timeout: 15000 });
  await page.getByRole('heading', { name: '工作台' }).waitFor();
  await page.getByAltText('VT ios').waitFor();
  assert.match(await page.title(), /AutoVinted-iOS/);
  await electron.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, fixture);
  await page.getByRole('button', { name: '邮箱账号' }).click();
  await page.getByRole('button', { name: '导入账号' }).click();
  await page.getByText('fixture@example.test', { exact: true }).waitFor();
  await page.getByRole('button', { name: '导入账号' }).click();
  await page.getByRole('status').filter({ hasText: '新增 0 个账号，跳过 1 条重复记录。' }).waitFor();
  await page.getByRole('checkbox', { name: '选择 fixture@example.test' }).check();
  await page.getByRole('button', { name: '加入队列' }).click();
  await page.getByRole('status').filter({ hasText: '新增 1 项任务。' }).waitFor();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await page.getByText('待运行', { exact: true }).last().waitFor();
  await page.getByRole('button', { name: '取消待运行' }).click();
  await page.getByText('已取消', { exact: true }).waitFor();
  await page.getByRole('button', { name: '导入记录', exact: true }).click();
  await page.getByText('fixture.txt', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('FR');
  await page.getByText('暂无导入记录', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('GB');
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await page.screenshot({ path: path.join(data, 'workbench.png') });
  await fs.access(path.join(data, 'business.sqlite3'));
  await fs.access(path.join(data, 'recorder.sqlite3'));
  console.log('Desktop branding, import, duplicate prevention, queue, country isolation and independent Recorder verified.');
} catch (error) {
  const [page] = electron.windows();
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(data, 'smoke-failure.png') }).catch(() => {});
    console.error('UI feedback:', await page.getByRole('status').allTextContents());
  }
  throw error;
} finally {
  await electron.close();
}
