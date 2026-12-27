import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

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
  if (process.env.AUTOVINTED_TEST_DESKTOP_EXPECT_READY_IOS) {
    await page.waitForFunction(async version => (await window.desktop.snapshot('GB')).devices
      .some(device => device.ios === version && device.ready),
    process.env.AUTOVINTED_TEST_DESKTOP_EXPECT_READY_IOS, { timeout: 20000 });
  }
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
  await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
  const db = new DatabaseSync(path.join(data, 'business.sqlite3'));
  try {
    db.prepare("UPDATE accounts SET shop_name='fixture_member', registration_state='confirmed', shop_status='已注册' WHERE email=?")
      .run('fixture@example.test');
    const fixtureResponses = [
      { status: 200, body: '<div data-testid="user-search-grid-item--title"><span data-testid="profile-username">fixture_member</span></div>' },
      { status: 200, body: '<p>No members found</p>' },
      { status: 429, body: '<p>No members found</p>' },
    ];
    if (process.env.AUTOVINTED_TEST_PUBLIC_LIVE !== '1') {
      await electron.evaluate(({ app, BrowserWindow }, responses) => {
        const workbench = BrowserWindow.getAllWindows()[0].webContents.session;
        app.on('web-contents-created', (_event, contents) => {
          if (contents.session === workbench) return;
          contents.session.protocol.handle('https', request => {
            const url = new URL(request.url);
            if (url.href !== 'https://www.vinted.co.uk/member/general/search?search_text=fixture_member') {
              return new Response(null, { status: 404 });
            }
            const entry = responses.shift();
            return new Response(entry.body, { status: entry.status, headers: { 'Content-Type': 'text/html' } });
          });
        });
      }, fixtureResponses);
      const review = page.getByRole('button', { name: '复查', exact: true });
      await review.click();
      await page.getByRole('status').filter({ hasText: '公开会员搜索可见。' }).waitFor();
      await review.click();
      await page.getByRole('status').filter({ hasText: '公开会员搜索未找到' }).waitFor();
      await review.click();
      await page.getByRole('status').filter({ hasText: 'HTTP 429' }).waitFor();
      const saved = db.prepare('SELECT shop_status,review_result FROM accounts WHERE email=?').get('fixture@example.test');
      assert.equal(saved.shop_status, '已注册');
      assert.equal(JSON.parse(saved.review_result).state, 'not-found');
      console.log('Background public review verified: exact match, explicit absence, and HTTP 429 preserved account status.');
    } else {
      const result = await page.evaluate(async () => {
        try {
          const account = (await window.desktop.snapshot('GB')).accounts[0];
          return { state: (await window.desktop.review('GB', account.id)).state };
        } catch (error) {
          return { unavailable: error.message };
        }
      });
      console.log('Official public review:', JSON.stringify(result));
    }
  } finally {
    db.close();
  }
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
