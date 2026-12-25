import pg from 'pg';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
const app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd(), timeout: 30000 });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '等待刷新 IP' }).waitFor({ timeout: 20000 });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle()), 'AutoVinted');
  assert.ok(await page.getByText('AutoVinted', { exact: true }).count() >= 1);
  assert.equal(await page.locator('img.brand-mark').evaluate(image => image.complete && image.naturalWidth > 0), true);
  assert.equal(await page.getByRole('button', { name: '启动队列' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '停止调度' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '导入任务 TXT' }).count(), 0);
  assert.equal(await page.getByText('BITBROWSER DESKTOP / ACCOUNT OPERATIONS').count(), 0);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('worker:event', {
      country: 'GB', type: 'ip-refresh', status: { phase: 'running', valid: true, before: '2001:db8::1' },
    });
  });
  const refresh = page.getByLabel('IP 刷新状态');
  await refresh.getByText('正在更换 IP…').waitFor();
  await refresh.getByText('2001:db8::1').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('worker:event', {
      country: 'GB', type: 'ip-refresh',
      status: { phase: 'changed', valid: true, before: '2001:db8::1', after: '2001:db8::2', elapsed: 16, readyAt: Date.now() + 285000 },
    });
  });
  await refresh.getByText('IP 已更换').waitFor();
  await refresh.getByText('2001:db8::2').waitFor();
  await refresh.getByText('用时 16 秒').waitFor();
  const countdown = refresh.getByText(/后可再次更换/);
  const initial = await countdown.innerText();
  await page.waitForFunction(text => !document.querySelector('.ip-refresh-card')?.textContent.includes(text), initial);
  for (const width of [1100, 1460]) {
    await page.setViewportSize({ width, height: 740 });
    const layout = await page.locator('.workbench-header').evaluate(header => {
      const card = header.querySelector('.ip-refresh-card').getBoundingClientRect();
      const actionRows = [...header.querySelectorAll('.workbench-actions')].map(group =>
        [...group.querySelectorAll('button, input:not([type="hidden"])')].map(control => control.getBoundingClientRect()));
      const controls = actionRows.flat();
      const table = document.querySelector('.accounts-table');
      return {
        cardWidth: card.width,
        heights: controls.map(control => control.height),
        aligned: actionRows.every(row => row.every(control => Math.abs(control.top - row[0].top) < 1)),
        controlsFit: controls.every(control => control.right <= header.getBoundingClientRect().right),
        overlap: controls.some(control => control.left < card.right),
        documentFits: document.documentElement.scrollWidth === document.documentElement.clientWidth &&
          document.documentElement.scrollHeight === document.documentElement.clientHeight,
        stickyHeaders: [...table.querySelectorAll('th')].every(cell => getComputedStyle(cell).position === 'sticky'),
      };
    });
    assert.equal(layout.cardWidth, 360);
    assert.deepEqual(layout.heights, [36, 36, 36, 36, 36]);
    assert.equal(layout.aligned && layout.controlsFit && !layout.overlap && layout.documentFits && layout.stickyHeaders, true, JSON.stringify(layout));
  }
  assert.equal(await page.getByLabel('工作台').count(), 1);
  assert.equal(await page.getByLabel('邮箱账号').count(), 1);
  await page.getByRole('button', { name: '系统配置' }).click();
  await page.getByLabel('刷新链接').waitFor();
  assert.equal(await page.getByRole('heading', { name: '系统配置' }).count(), 1);
  assert.equal(await page.getByLabel('刷新链接').count(), 1);
  assert.equal(await page.getByLabel('SOCKS5 配置').count(), 1);
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 1);
  await page.keyboard.press('Escape');
  await page.getByLabel('邮箱账号').click();
  await page.getByRole('heading', { name: '邮箱账号' }).waitFor();
  await page.getByText('数据库', { exact: false }).waitFor();
  assert.equal(await page.getByLabel(/店铺状态/).first().innerText(), '未注册');
  assert.equal(await page.getByRole('combobox', { name: /店铺状态/ }).count(), 0);
  const bindings = await page.evaluate(async () => (await window.desktop.listEmailAccounts()).emails
    .slice(0, 20).map(account => account.bitbrowser_window_id?.trim() || null));
  const openButtons = page.getByRole('button', { name: '打开', exact: true });
  assert.equal(await openButtons.count(), bindings.length);
  for (const [index, binding] of bindings.entries()) {
    assert.equal(await openButtons.nth(index).isEnabled(), Boolean(binding));
  }
  const boundIndex = bindings.findIndex(Boolean);
  if (boundIndex >= 0) {
    const db = new pg.Pool({ host: '127.0.0.1', port: 54329, user: 'autovinted', database: 'autovinted' });
    let groupId;
    try {
      const { rows } = await db.query(`SELECT g.group_id FROM email_accounts a
        JOIN email_imports i ON (i.country_code,i.id)=(a.country_code,a.import_id)
        JOIN email_import_groups g ON (g.country_code,g.filename)=(i.country_code,i.filename)
        WHERE a.country_code='GB' AND a.bitbrowser_window_id=$1`, [bindings[boundIndex]]);
      groupId = rows[0]?.group_id;
      assert.ok(groupId, 'Bound window requires an import group in the smoke fixture');
    } finally { await db.end(); }
    await app.evaluate(() => {
      const requests = [];
      globalThis.boundWindowRequests = requests;
      let profile = { platform: 'https://www.vinted.com/', platformIcon: 'vinted', isSynOpen: 1 };
      globalThis.fetch = async (url, options) => {
        const route = new URL(url).pathname, body = JSON.parse(options.body);
        requests.push({ route, body });
        if (route === '/browser/detail') return Response.json({ success: true, data: { id: body.id, ...profile } });
        if (route === '/browser/group/update') profile.groupId = body.groupId;
        if (route === '/browser/update/partial') {
          const { ids, ...fields } = body;
          profile = { ...profile, ...fields };
        }
        return Response.json({ success: true });
      };
    });
    await openButtons.nth(boundIndex).click();
    await page.getByText('已打开绑定的比特浏览器窗口', { exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '邮箱账号' }).isVisible(), true);
    assert.deepEqual(await app.evaluate(() => globalThis.boundWindowRequests), [
      { route: '/browser/detail', body: { id: bindings[boundIndex] } },
      { route: '/browser/group/update', body: { groupId, browserIds: [bindings[boundIndex]] } },
      { route: '/browser/detail', body: { id: bindings[boundIndex] } },
      { route: '/browser/detail', body: { id: bindings[boundIndex] } },
      { route: '/browser/update/partial', body: {
        ids: [bindings[boundIndex]], platform: 'https://www.vinted.co.uk/', platformIcon: 'other', isSynOpen: 0,
      } },
      { route: '/browser/detail', body: { id: bindings[boundIndex] } },
      { route: '/browser/open', body: { id: bindings[boundIndex] } },
    ]);
  }
  assert.equal(await page.getByRole('button', { name: '启动', exact: true }).count(), await page.getByLabel(/店铺状态/).count());
  assert.equal(await page.getByRole('button', { name: '导入 TXT' }).count(), 1);
  const fileSelector = page.getByRole('combobox', { name: '选择导入文件' });
  await fileSelector.click();
  assert.equal(await page.getByRole('option', { name: '全部' }).count(), 1);
  await page.getByRole('option', { name: '全部' }).click();
  assert.equal(await page.getByText('选择“全部”查看所有文件中的邮箱；选择具体文件只显示该文件记录。').count(), 1);
  await page.getByRole('button', { name: '查看完整 JSON 映射' }).click();
  await page.getByRole('heading', { name: '结构化 JSON 格式说明' }).waitFor();
  const example = await page.locator('pre.json').innerText();
  assert.match(example, /"accounts-a.txt": \[/);
  assert.match(example, /"shop_email": \{\s+"label": "店铺邮箱",\s+"value": "account-a@example.com"/);
  assert.match(await page.getByText(/切换文件下拉选项会筛选对应文件的邮箱/).innerText(), /选择“全部”会显示所有文件中的邮箱/);
  await page.keyboard.press('Escape');
  console.log('Electron window, email filtering and JSON help modal verified.');
} finally { await app.close(); }
