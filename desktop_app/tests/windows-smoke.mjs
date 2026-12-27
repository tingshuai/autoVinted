import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const playwright = require(process.env.AUTOVINTED_TEST_PLAYWRIGHT || 'playwright');
const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));

function openFixtureDatabase(filename, options = {}) {
  const db = new DatabaseSync(path.join(data, filename), options);
  db.exec('PRAGMA busy_timeout=5000');
  return db;
}

async function waitForValue(read, timeout, failure) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error(failure);
}

async function openReviewEvidence(electron, page, runId, status = '待处理') {
  await electron.evaluate(({ shell }) => {
    globalThis.openedFixtureEvidence = null;
    shell.openPath = async file => { globalThis.openedFixtureEvidence = file; return ''; };
  });
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'App 账号复查' })
    .filter({ has: page.getByRole('cell', { name: status, exact: true }) })
    .getByRole('button', { name: '查看', exact: true }).click();
  await page.getByRole('button', { name: '查看原始截图', exact: true }).click();
  const opened = await waitForValue(() => electron.evaluate(() => globalThis.openedFixtureEvidence),
    5000, 'The workbench did not open the original Recorder image.');
  assert.equal(path.basename(opened), `blocked-${runId}.png`);
  const png = await fs.readFile(opened);
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await page.getByRole('complementary', { name: '任务详情' }).getByRole('button', { name: '关闭', exact: true }).click();
  return png;
}

async function dropEmailFiles(page, files) {
  await page.locator('dialog.import-format').waitFor({ state: 'detached' });
  await waitForValue(() => page.getByRole('button', { name: '导入账号', exact: true }).isEnabled(),
    5000, 'The previous import must finish before dropping another file.');
  await page.locator('main').evaluate((target, inputs) => {
    const dataTransfer = new DataTransfer();
    for (const { name, text } of inputs) dataTransfer.items.add(new File([text], name));
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, files);
}

const data = process.env.AUTOVINTED_TEST_DESKTOP_DATA;
if (!data || !path.isAbsolute(data)) throw new Error('Set AUTOVINTED_TEST_DESKTOP_DATA to an isolated absolute directory.');
await fs.mkdir(data, { recursive: true });
const fixture = path.join(data, 'fixture.txt');
await fs.writeFile(fixture, 'fixture@example.test----example-secret----backup@example.test\n');
const packaged = process.env.AUTOVINTED_TEST_DESKTOP_EXE;
const launch = () => playwright._electron.launch({
  executablePath: packaged || path.join(project, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: packaged ? [] : [project],
  env: { ...process.env, AUTOVINTED_IOS_DATA: data },
  timeout: 20000,
});
let electron = await launch();
try {
  let page = await electron.firstWindow({ timeout: 15000 });
  await page.getByRole('heading', { name: '工作台' }).waitFor();
  await page.getByAltText('VT ios').waitFor();
  assert.match(await page.title(), /AutoVinted-iOS/);
  for (const version of [process.env.AUTOVINTED_TEST_DESKTOP_EXPECT_READY_IOS,
    process.env.AUTOVINTED_TEST_DESKTOP_SECOND_IOS].filter(Boolean)) {
    await waitForValue(() => page.evaluate(async version => (await window.desktop.snapshot('GB')).devices
      .some(device => device.ios === version && device.ready), version),
    20000, `The workbench did not mark iOS ${version} ready.`);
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
  const locate = page.getByRole('button', { name: /定位账号 \d+/ }).first();
  const taskAccountId = (await locate.innerText()).trim();
  await locate.click();
  const idFromJob = page.getByLabel('账号 ID', { exact: true });
  await idFromJob.waitFor();
  assert.equal(await idFromJob.inputValue(), taskAccountId);
  await page.getByRole('button', { name: '查看 fixture@example.test 的账号资料' }).click();
  const jobAccount = page.getByRole('dialog', { name: '账号资料' });
  await jobAccount.getByText('fixture@example.test', { exact: false }).waitFor();
  await jobAccount.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('dialog.account-details').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await page.getByRole('button', { name: '取消待运行' }).click();
  await page.getByText('已取消', { exact: true }).waitFor();
  await page.getByRole('button', { name: '导入记录', exact: true }).click();
  await page.getByText('fixture.txt', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('FR');
  await page.getByText('暂无导入记录', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('GB');
  await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
  const db = openFixtureDatabase('business.sqlite3');
  try {
    const liveReview = process.env.AUTOVINTED_TEST_PUBLIC_LIVE === '1';
    const username = liveReview ? 'iosfixture' + randomUUID().replaceAll('-', '').slice(0, 14) : 'fixture_member';
    db.prepare("UPDATE accounts SET shop_name=?, registration_state='confirmed', shop_status='已注册' WHERE email=?")
      .run(username, 'fixture@example.test');
    const fixtureResponses = [
      { status: 200, body: '<div data-testid="user-search-grid-item--title"><span data-testid="profile-username">fixture_member</span></div>' },
      { status: 200, body: '<main><h1>Member search</h1><p>No members found</p></main>' },
      { status: 429, body: '<main><h1>Member search</h1><p>No members found</p></main>' },
      { status: 200, body: '<main><p>No members found</p><div data-testid="user-search-grid-item--title" style="visibility:hidden"><span data-testid="profile-username">fixture_member</span></div></main>' },
      { status: 503, body: 'Service unavailable' },
    ];
    if (!liveReview) {
      await electron.evaluate(({ app, BrowserWindow }, responses) => {
        const workbench = BrowserWindow.getAllWindows()[0].webContents.session;
        globalThis.publicReviewSlowImageRequested = false;
        app.on('web-contents-created', (_event, contents) => {
          if (contents.session === workbench) return;
          contents.session.protocol.handle('https', request => {
            const url = new URL(request.url);
            if (url.href === 'https://www.vinted.pt/member/general/search?search_text=fixture_member_pt') {
              return new Response('<main><h1>Pesquisa de membros</h1><h2>Não foram encontrados membros</h2>'
                + '<img src="/slow-fixture.png" alt=""></main>',
                { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            }
            if (url.href === 'https://www.vinted.pt/slow-fixture.png') {
              globalThis.publicReviewSlowImageRequested = true;
              return new Promise(resolve => setTimeout(() => resolve(new Response(null, { status: 204 })), 35000).unref());
            }
            if (url.href === 'https://www.vinted.es/member/general/search?search_text=fixture_member_es') {
              return new Response('<main><h1>Buscar miembros</h1><h2>Perfil no encontrado</h2></main>',
                { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            }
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
      await page.getByText('手动复查待核实', { exact: true }).waitFor();
      await review.click();
      await page.getByRole('status').filter({ hasText: '未返回可核实的目标会员结果' }).waitFor();
      const saved = db.prepare('SELECT id,shop_status,review_result FROM accounts WHERE email=?').get('fixture@example.test');
      assert.equal(saved.shop_status, '已注册');
      assert.equal(JSON.parse(saved.review_result).state, 'not-found');
      db.prepare("INSERT INTO public_reviews(account_id,username,due_at,state) VALUES (?,'fixture_member',1,'pending')").run(saved.id);
      await page.getByText('定时复查待核实', { exact: true }).waitFor();
      const history = db.prepare('SELECT state,source,reason FROM public_review_checks WHERE account_id=? ORDER BY id').all(saved.id);
      assert.deepEqual(history.map(row => [row.state, row.source]), [
        ['visible', 'manual'], ['not-found', 'manual'], ['unverified', 'manual'],
        ['unverified', 'manual'], ['unverified', 'scheduled'],
      ]);
      assert.match(history[2].reason, /HTTP 429/);
      assert.match(history[4].reason, /HTTP 503/);
      assert.equal(db.prepare('SELECT review_result FROM accounts WHERE id=?').get(saved.id).review_result, saved.review_result);
      console.log('Public review history retained exact matches, verified absence, and unverified manual and scheduled requests without changing account status.');
      for (const [country, email, username] of [
        ['PT', 'portugal@example.test', 'fixture_member_pt'],
        ['ES', 'spain@example.test', 'fixture_member_es'],
      ]) {
        await page.evaluate(({ country, email }) => window.desktop.importDroppedFile(country, 'public-fixture.txt',
          new TextEncoder().encode(email + '----fixture----backup@example.test\n').buffer), { country, email });
        const { id } = db.prepare('SELECT id FROM accounts WHERE country=? AND email=?').get(country, email);
        db.prepare("UPDATE accounts SET shop_name=?, registration_state='confirmed', shop_status='已注册' WHERE id=?")
          .run(username, id);
        await page.getByRole('combobox', { name: '国家站点' }).selectOption(country);
        await page.getByRole('row').filter({ hasText: email }).getByRole('button', { name: '复查', exact: true }).click();
        await page.getByRole('status').filter({ hasText: '公开会员搜索未找到' }).waitFor({ timeout: 12000 });
        const stored = db.prepare('SELECT review_result,shop_status FROM accounts WHERE id=?').get(id);
        assert.equal(JSON.parse(stored.review_result).state, 'not-found');
        assert.equal(stored.shop_status, '已注册');
      }
      assert.ok(await electron.evaluate(() => globalThis.publicReviewSlowImageRequested));
      await page.getByRole('combobox', { name: '国家站点' }).selectOption('GB');
      if (process.env.AUTOVINTED_TEST_DESKTOP_EXPECT_READY_IOS) {
        await page.getByRole('checkbox', { name: '选择 fixture@example.test' }).check();
        await page.getByRole('combobox', { name: '选择任务' }).selectOption('vinted.account_review');
        await page.getByRole('button', { name: '加入队列' }).waitFor();
        assert.ok(await page.getByRole('button', { name: '加入队列' }).isDisabled());
        const ready = await page.evaluate(async version => (await window.desktop.snapshot('GB')).devices
          .find(device => device.ready && device.ios === version), process.env.AUTOVINTED_TEST_DESKTOP_EXPECT_READY_IOS);
        assert.ok(ready);
        await page.getByRole('combobox', { name: '复查用 iPhone' }).selectOption(ready.id);
        assert.ok(await page.getByRole('button', { name: '加入队列' }).isEnabled());
        console.log('App account review requires an explicitly selected ready iPhone.');
        if (process.env.AUTOVINTED_TEST_DESKTOP_MOBILE_PROBE === '1') {
          await page.getByRole('button', { name: '加入队列' }).click();
          const job = await waitForValue(() => page.evaluate(async device => (await window.desktop.snapshot('GB')).jobs
            .find(job => job.action === 'vinted.account_review' && job.device === device && job.status === 'blocked'), ready.id),
          95000, 'The physical App account review did not reach its expected safe stop.');
          assert.ok(job.recorder_id);
          const steps = await page.evaluate(id => window.desktop.steps(id), job.recorder_id);
          assert.ok(steps.some(step => step.action === 'Create target iOS automation session' && step.status === 'passed'));
          assert.ok(steps.some(step => step.action === 'Verify iOS system version remained unchanged' && step.status === 'passed'));
          assert.equal(db.prepare('SELECT count(*) AS n FROM mobile_reviews').get().n, 0);
          assert.equal(db.prepare("SELECT shop_status FROM accounts WHERE email='fixture@example.test'").get().shop_status, '已注册');
          await openReviewEvidence(electron, page, job.recorder_id);
          console.log(`The packaged App review reached the real iPhone and stopped without saving an unverified account result. Recorder ${job.recorder_id}`);
        }
      }
    } else {
      const result = await page.evaluate(async () => {
        try {
          const account = (await window.desktop.snapshot('GB')).accounts[0];
          const review = await window.desktop.review('GB', account.id);
          return { state: review.state, reason: review.reason };
        } catch (error) {
          return { unavailable: error.message };
        }
      });
      assert.ok(result.state, result.unavailable);
      const liveCheck = db.prepare('SELECT state,source,reason FROM public_review_checks').get();
      assert.equal(liveCheck.state, result.state);
      assert.equal(liveCheck.source, 'manual');
      console.log('Official public review:', JSON.stringify(result));
    }
  } finally {
    db.close();
  }
  if (process.env.AUTOVINTED_TEST_DESKTOP_LINK_RECOVERY === '1') {
    const browser = await playwright.chromium.launch({ channel: 'chrome', headless: false,
      args: ['--force-renderer-accessibility'] });
    const state = openFixtureDatabase('business.sqlite3');
    try {
      const link = randomUUID();
      const license = 'mock-refresh-license';
      const selector = createHash('sha256').update(license).digest('hex');
      const fixtureUrl = `https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=${license}`;
      state.prepare(`INSERT INTO refresh_links(id,country,label,selector,cooldown_seconds,assigned_device,result)
                     VALUES (?,'GB','测试刷新链接',?,300,?,?)`)
        .run(link, selector, 'a'.repeat(24), JSON.stringify({ status: 'pending', job: randomUUID() }));
      const provider = await browser.newPage();
      let loads = 0;
      await provider.route('**/*', route => {
        if (route.request().url() !== fixtureUrl) return route.abort();
        loads++;
        return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html lang="zh"><title>IP test fixture</title><main><p>链接有效</p><p>5 分 0 秒后可再次更换</p></main></html>' });
      });
      await provider.goto(fixtureUrl);
      await provider.getByText('链接有效').waitFor();
      await page.getByRole('button', { name: '系统配置', exact: true }).click();
      await page.getByText('待核实', { exact: true }).waitFor();
      await page.getByRole('button', { name: '核实状态', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已读回授权页面的可刷新状态。' }).waitFor();
      await page.getByText(/^冷却至 /).waitFor();
      const verified = state.prepare('SELECT ready_after,result FROM refresh_links WHERE id=?').get(link);
      assert.equal(JSON.parse(verified.result).status, 'inspected');
      assert.ok(verified.ready_after >= Math.floor(Date.now() / 1000) + 290);
      assert.equal(loads, 1);
      console.log('The packaged workbench verified a pending refresh link in Chrome and saved the provider cooldown without reloading.');
    } finally {
      state.close();
      await browser.close();
    }
  }
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  if (process.env.AUTOVINTED_TEST_DESKTOP_DUAL_REFRESH_PROBE === '1') {
    const devices = await page.evaluate(async () => (await window.desktop.snapshot('GB')).devices.filter(device => device.ready));
    assert.equal(devices.length, 2);
    const browser = await playwright.chromium.launch({ channel: 'chrome', headless: false,
      args: ['--force-renderer-accessibility', '--disable-backgrounding-occluded-windows'] });
    const business = openFixtureDatabase('business.sqlite3');
    const recorder = openFixtureDatabase('recorder.sqlite3');
    try {
      const fixtures = [];
      for (const device of devices) {
        const link = randomUUID();
        const license = `mock-rejected-refresh-${link}`;
        const label = `测试链路 ${device.ios}`;
        const selector = createHash('sha256').update(license).digest('hex');
        business.prepare(`INSERT INTO refresh_links(id,country,label,selector,cooldown_seconds,assigned_device)
                          VALUES (?,'GB',?,?,300,?)`).run(link, label, selector, device.id);
        const fixtureUrl = `https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=${license}`;
        const provider = await browser.newPage();
        const serviceError = device.ios === '16.6';
        const providerText = serviceError ? '链接无效' : '链接状态未确认';
        const fixture = { link, label, device, serviceError, loads: 0 };
        await provider.route('**/*', route => {
          if (route.request().url() !== fixtureUrl) return route.abort();
          fixture.loads++;
          return route.fulfill({ contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html lang="zh"><title>IP fixture</title><p>${providerText}</p></html>` });
        });
        await provider.goto(fixtureUrl);
        await provider.getByText(providerText).waitFor();
        fixtures.push(fixture);
      }
      const selector = page.getByRole('combobox', { name: '环境更新刷新链接' });
      const enqueue = page.getByRole('button', { name: '更新所选链接' });
      await selector.locator(`option[value="${fixtures[1].link}"]`).waitFor({ state: 'attached' });
      assert.ok(await enqueue.isDisabled());
      for (const fixture of fixtures) {
        await selector.selectOption(fixture.link);
        await enqueue.click();
        await page.getByRole('status').filter({ hasText: `${fixture.label} 已加入队列。` }).waitFor();
      }
      const jobs = await waitForValue(() => {
        const rows = business.prepare("SELECT * FROM jobs WHERE action='environment.refresh' ORDER BY rowid").all();
        return rows.length === 2 && rows.every(row => row.status === 'blocked') ? rows : null;
      }, 90000, 'Both assigned refresh jobs did not stop at their rejected fixture tabs.');
      const starts = [];
      const ends = [];
      for (const [index, job] of jobs.entries()) {
        const fixture = fixtures[index];
        assert.equal(job.link_id, fixture.link);
        assert.equal(job.device, fixture.device.id);
        const run = recorder.prepare('SELECT device_id,status,ended_at FROM test_runs WHERE id=?').get(job.recorder_id);
        assert.equal(run.device_id, `iphone11-ios${fixture.device.ios}`);
        assert.equal(run.status, 'blocked');
        const steps = recorder.prepare('SELECT action,status,started_at,evidence_json FROM test_steps WHERE run_id=? ORDER BY seq').all(job.recorder_id);
        assert.ok(steps.some(step => step.action === 'Discover iPhone and ensure WDA is ready' && step.status === 'passed'));
        assert.ok(steps.some(step => step.action === 'Verify iOS system version remained unchanged' && step.status === 'passed'));
        const preflight = steps.find(step => step.action === 'Check assigned Chrome refresh tab before touching the iPhone network');
        assert.equal(preflight.status, 'failed');
        const evidence = JSON.parse(preflight.evidence_json);
        assert.equal(evidence.page_loaded, true);
        assert.equal(evidence.link_valid, false);
        assert.equal(evidence.service_error, fixture.serviceError);
        assert.equal(evidence.refresh_request_sent, false);
        assert.equal(evidence.phone_network_changed, false);
        assert.ok(!steps.some(step => step.action.includes('Open Shadowrocket')));
        assert.equal(fixture.loads, 1);
        starts.push(Date.parse(steps[0].started_at));
        ends.push(Date.parse(run.ended_at));
      }
      assert.ok(Math.max(...starts) < Math.min(...ends), 'The real device workers did not overlap');
      console.log(`Parallel physical assignments stopped at their individual invalid mock links. Recorder ${jobs.map(job => job.recorder_id).join(', ')}`);
    } finally {
      recorder.close();
      business.close();
      await browser.close();
    }
  }
  await page.screenshot({ path: path.join(data, 'workbench.png') });
  if (process.env.AUTOVINTED_TEST_DESKTOP_EVIDENCE_FIXTURE === '1') {
    assert.equal(process.env.CODEX_DATA_DIR, path.join(data, 'audit-evidence'));
    const root = path.join(process.env.CODEX_DATA_DIR, 'vinted-automation', 'evidence');
    const runId = randomUUID();
    const jobId = randomUUID();
    const png = await page.screenshot();
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, `blocked-${runId}.png`), png);
    const business = openFixtureDatabase('business.sqlite3');
    try {
      business.prepare(`INSERT INTO jobs(id,country,action,status,created_at,recorder_id)
                        VALUES (?,'GB','vinted.account_review','blocked',?,?)`)
        .run(jobId, new Date().toISOString(), runId);
      assert.deepEqual(await openReviewEvidence(electron, page, runId), png);
      const crossCountryDenied = await page.evaluate(async id => {
        try { await window.desktop.openJobEvidence('FR', id); return false; }
        catch { return true; }
      }, jobId);
      assert.ok(crossCountryDenied);
      console.log('The workbench opened the byte-identical fixture PNG and rejected another country.');
    } finally {
      business.close();
    }
  }
  if (process.env.AUTOVINTED_TEST_DESKTOP_BAN_EVIDENCE === '1') {
    const jobId = randomUUID();
    const runId = randomUUID();
    const root = path.join(process.env.CODEX_DATA_DIR, 'vinted-automation', 'evidence');
    const png = await page.screenshot();
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, `blocked-${runId}.png`), png);
    const business = openFixtureDatabase('business.sqlite3');
    try {
      const account = business.prepare("SELECT id FROM accounts WHERE country='GB' AND email=?").get('fixture@example.test').id;
      const detectedAt = '2026-12-27T10:42:00+00:00';
      business.prepare("UPDATE accounts SET shop_status='已封禁' WHERE id=?").run(account);
      business.prepare(`INSERT INTO jobs(id,country,action,account_id,status,created_at,recorder_id)
                        VALUES (?,'GB','vinted.account_review',?,'passed',?,?)`).run(jobId, account, detectedAt, runId);
      business.prepare(`INSERT INTO mobile_reviews(account_id,run_id,checked_at,account_status)
                        VALUES (?,?,?,'已封禁')`).run(account, runId, detectedAt);
      await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
      const row = page.getByRole('row').filter({ hasText: 'fixture@example.test' });
      await row.getByText('首次发现封禁', { exact: true }).waitFor();
      business.prepare('UPDATE accounts SET registration_ui_submitted_at=? WHERE id=?')
        .run('2026-12-27T10:30:00+00:00', account);
      await row.getByText('首次发现封禁 · 距提交约 12 分钟', { exact: true }).waitFor();
      assert.deepEqual(await openReviewEvidence(electron, page, runId, '已完成'), png);
      console.log('The account shows its first verified ban and elapsed time, and a completed review opens its original evidence.');
    } finally {
      business.close();
    }
  }
  if (process.env.AUTOVINTED_TEST_DESKTOP_RECOVERY === '1') {
    const jobId = randomUUID();
    const runId = randomUUID();
    const completedId = randomUUID();
    const completedRunId = randomUUID();
    const oldId = randomUUID();
    const stepId = randomUUID();
    const linkId = randomUUID();
    const resources = packaged && path.join(path.dirname(packaged), 'resources');
    const python = resources ? path.join(resources, 'python', 'python.exe') : 'python';
    const business = openFixtureDatabase('business.sqlite3');
    const recorder = openFixtureDatabase('recorder.sqlite3');
    const worker = spawn(python, ['-B', '-u', '-c', `
from pathlib import Path
import sys
from vinted_automation.desktop_bridge import _execution_lock
from vinted_automation.desktop_store import DesktopStore
with _execution_lock(DesktopStore(Path(sys.argv[1]) / 'business.sqlite3'), sys.argv[2]) as acquired:
    assert acquired
    print('LOCK_HELD', flush=True)
    sys.stdin.read(1)
`, data, jobId], { cwd: resources ? path.join(resources, 'automation') : path.dirname(project), windowsHide: true });
    worker.stdin.on('error', () => {});
    let stdout = '';
    worker.stdout.on('data', chunk => { stdout += chunk; });
    try {
      await waitForValue(() => stdout.includes('LOCK_HELD'), 10000, 'The isolated worker could not hold its execution lock.');
      const timestamp = new Date().toISOString();
      const relatedResult = JSON.stringify({ status: 'pending', job: jobId });
      business.prepare(`INSERT INTO refresh_links(id,country,label,selector,cooldown_seconds,assigned_device,result)
                        VALUES (?,'GB','中断测试链接',?,300,?,?)`)
        .run(linkId, createHash('sha256').update(linkId).digest('hex'), 'a'.repeat(24), relatedResult);
      business.prepare(`INSERT INTO jobs(id,country,action,device,link_id,status,created_at,started_at,recorder_id,execution_tracked)
                        VALUES (?,'GB','environment.refresh',?,?,'running',?,?,?,1)`)
        .run(jobId, 'a'.repeat(24), linkId, timestamp, timestamp, runId);
      business.prepare(`INSERT INTO jobs(id,country,action,device,status,created_at,started_at,recorder_id,execution_tracked)
                        VALUES (?,'GB','vinted.account_review',?,'running',?,?,?,1)`)
        .run(completedId, 'b'.repeat(24), timestamp, timestamp, completedRunId);
      business.prepare(`INSERT INTO jobs(id,country,action,device,status,created_at) VALUES (?,'GB','vinted.account_review',?,'running',?)`)
        .run(oldId, 'c'.repeat(24), timestamp);
      recorder.prepare("INSERT INTO test_runs(id,project,flow_name,status) VALUES (?,'isolated','refresh fixture','running')").run(runId);
      recorder.prepare("INSERT INTO test_runs(id,project,flow_name,status,result_code) VALUES (?,'isolated','completed fixture','passed','fixture_completed')")
        .run(completedRunId);
      recorder.prepare("INSERT INTO test_steps(id,run_id,seq,action,status) VALUES (?,?,1,'refresh fixture','running')").run(stepId, runId);
      await electron.close();
      electron = await launch();
      page = await electron.firstWindow({ timeout: 15000 });
      await page.getByRole('heading', { name: '工作台' }).waitFor();
      await waitForValue(() => business.prepare('SELECT status FROM jobs WHERE id=?').get(completedId)?.status === 'passed',
        15000, 'The restarted workbench did not restore the completed Recorder result.');
      assert.equal(business.prepare('SELECT status FROM jobs WHERE id=?').get(jobId).status, 'running');
      assert.equal(recorder.prepare('SELECT status FROM test_runs WHERE id=?').get(runId).status, 'running');
      const exiting = once(worker, 'exit');
      worker.kill();
      await exiting;
      await waitForValue(() => business.prepare('SELECT status FROM jobs WHERE id=?').get(jobId)?.status === 'blocked',
        15000, 'An exited worker continued to hold its device and refresh link.');
      const link = await page.evaluate(async id => (await window.desktop.snapshot('GB')).links.find(item => item.id === id), linkId);
      assert.equal(link.pending_verification, true);
      assert.equal(link.job_id, null);
      assert.equal(link.result, relatedResult);
      assert.equal(recorder.prepare('SELECT result_code FROM test_runs WHERE id=?').get(runId).result_code, 'desktop_worker_interrupted');
      assert.equal(recorder.prepare('SELECT status FROM test_steps WHERE id=?').get(stepId).status, 'blocked');
      assert.equal(recorder.prepare('SELECT result_code FROM test_runs WHERE id=?').get(completedRunId).result_code, 'fixture_completed');
      assert.equal(business.prepare('SELECT status FROM jobs WHERE id=?').get(oldId).status, 'running');
      assert.equal(business.prepare('SELECT count(*) AS n FROM jobs WHERE link_id=?').get(linkId).n, 1);
      console.log('Desktop restart preserved a live worker, restored a completed result, and released an exited worker while retaining pending refresh verification.');
    } finally {
      if (worker.exitCode == null && worker.signalCode == null) worker.kill();
      worker.stdin.end();
      recorder.close();
      business.close();
    }
  }
  if (process.env.AUTOVINTED_TEST_DESKTOP_MAINTENANCE_ROUTING === '1') {
    const devices = await page.evaluate(async () => (await window.desktop.snapshot('GB')).devices.filter(device => device.ready));
    assert.equal(devices.length, 2);
    const business = openFixtureDatabase('business.sqlite3');
    try {
      // Reserve both devices in this isolated fixture DB. The maintenance jobs must stay queued.
      for (const device of devices) {
        business.prepare(`INSERT INTO jobs(id,country,action,device,status,created_at)
                          VALUES (?,'GB','vinted.account_review',?,'running',?)`)
          .run(randomUUID(), device.id, new Date().toISOString());
      }
      const reinstallDevice = page.getByRole('combobox', { name: '重装用 iPhone' });
      const reinstall = page.getByRole('button', { name: '排队重装', exact: true });
      assert.ok(await reinstall.isDisabled());
      for (const device of devices) {
        await reinstallDevice.selectOption(device.id);
        await reinstall.click();
        await page.getByRole('status').filter({ hasText: `${device.label} 已加入队列。` }).waitFor();
      }
      await reinstall.click();
      await page.getByRole('status').filter({ hasText: '已有待运行或正在运行的任务。' }).waitFor();
      await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
      await page.getByRole('checkbox', { name: '选择 fixture@example.test' }).check();
      await page.getByRole('combobox', { name: '选择任务' }).selectOption('vinted.password_number');
      const enqueue = page.getByRole('button', { name: '加入队列', exact: true });
      assert.ok(await enqueue.isDisabled());
      await page.getByRole('combobox', { name: '密码与编号用 iPhone' }).selectOption(devices[1].id);
      await enqueue.click();
      await page.getByRole('status').filter({ hasText: '新增 1 项任务。' }).waitFor();
      const maintenance = `action IN ('vinted.reinstall','vinted.password_number')`;
      const rows = business.prepare(`SELECT action,device,status,recorder_id FROM jobs WHERE ${maintenance} ORDER BY rowid`).all();
      assert.deepEqual(rows.map(row => [row.action, row.device, row.status, row.recorder_id]), [
        ['vinted.reinstall', devices[0].id, 'queued', null],
        ['vinted.reinstall', devices[1].id, 'queued', null],
        ['vinted.password_number', devices[1].id, 'queued', null],
      ]);
      await page.getByRole('button', { name: '工作台', exact: true }).click();
      await page.getByRole('button', { name: '取消待运行', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已取消待运行任务。' }).waitFor();
      assert.equal(business.prepare(`SELECT count(*) AS n FROM jobs WHERE ${maintenance} AND status='cancelled'`).get().n, 3);
      console.log('Both maintenance actions retained their selected physical phone. All three jobs were cancelled before execution.');
    } finally {
      business.close();
    }
  }
  if (process.env.AUTOVINTED_TEST_DESKTOP_APPEAL_RECEIPT === '1') {
    const business = openFixtureDatabase('business.sqlite3');
    try {
      const devices = await page.evaluate(async () => (await window.desktop.snapshot('GB')).devices.filter(device => device.ready));
      const available = devices.find(device =>
        business.prepare("SELECT 1 AS n FROM jobs WHERE device=? AND status='running' AND execution_tracked=0").get(device.id));
      assert.ok(available, 'The phone must be held by an isolated fixture before queuing a receipt check.');
      await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
      await page.getByRole('checkbox', { name: '选择 fixture@example.test' }).check();
      await page.getByRole('combobox', { name: '选择任务' }).selectOption('vinted.appeal_receipt');
      await page.getByRole('combobox', { name: '回执复查用 iPhone' }).selectOption(available.id);
      const enqueue = page.getByRole('button', { name: '加入队列' });
      assert.ok(await enqueue.isDisabled());
      const body = 'A synthetic appeal for the original case.';
      await page.getByLabel('官方封禁通知或申诉链接').fill('https://www.vinted.co.uk/inbox/fixture-decision');
      await page.getByLabel('已提交的完整申诉正文').fill(body);
      await enqueue.click();
      await page.getByRole('status').filter({ hasText: '新增 1 项回执复查' }).waitFor();
      const caseRow = business.prepare('SELECT conversation,body_digest,verified_at FROM appeal_cases').get();
      assert.equal(caseRow.conversation, 'fixture-decision');
      assert.equal(caseRow.body_digest, createHash('sha256').update(body).digest('hex'));
      assert.equal(caseRow.verified_at, null);
      const queued = business.prepare("SELECT device,status,recorder_id FROM jobs WHERE action='vinted.appeal_receipt'").get();
      assert.deepEqual([queued.device, queued.status, queued.recorder_id], [available.id, 'queued', null]);
      await page.getByRole('button', { name: '工作台', exact: true }).click();
      await page.getByRole('button', { name: '取消待运行', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已取消待运行任务' }).waitFor();
      console.log('The workbench bound the official receipt check to its account and iPhone without persisting the appeal text.');
      await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
      await page.getByRole('checkbox', { name: '选择 fixture@example.test' }).check();
      await page.getByRole('combobox', { name: '选择任务' }).selectOption('vinted.appeal_open');
      await page.getByRole('combobox', { name: '申诉用 iPhone' }).selectOption(available.id);
      assert.equal(await page.getByLabel('已提交的完整申诉正文').count(), 0);
      assert.ok(await enqueue.isDisabled());
      await page.getByLabel('官方封禁通知或申诉链接').fill('https://www.vinted.co.uk/inbox/fixture-decision');
      await enqueue.click();
      await page.getByRole('status').filter({ hasText: '新增 1 项申诉入口任务' }).waitFor();
      const opening = business.prepare("SELECT id,device,status,recorder_id FROM jobs WHERE action='vinted.appeal_open'").get();
      assert.deepEqual([opening.device, opening.status, opening.recorder_id], [available.id, 'queued', null]);
      assert.equal(business.prepare('SELECT body_digest FROM appeal_cases').get().body_digest, caseRow.body_digest);
      await page.getByRole('button', { name: '工作台', exact: true }).click();
      await page.getByRole('button', { name: '取消待运行', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已取消待运行任务' }).waitFor();
      console.log('The separately queued official appeal entrance uses the same case and keeps existing receipt evidence.');
      business.prepare('UPDATE appeal_cases SET opened_at=?,handoff_device=?,handoff_job_id=?')
        .run(new Date().toISOString(), available.id, opening.id);
      await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
      await page.getByRole('button', { name: '结束手动处理', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已释放申诉用 iPhone' }).waitFor();
      assert.equal(business.prepare('SELECT handoff_job_id FROM appeal_cases').get().handoff_job_id, null);
      console.log('The account workbench released only the manual appeal reservation.');
      if (process.env.AUTOVINTED_TEST_DESKTOP_BAN_EVIDENCE === '1') {
        const officialNotice = '2026-12-27T10:30:27+00:00';
        business.prepare("UPDATE appeal_cases SET official_notice_at=?,official_notice_shop='fixture_member',official_notice_recorder_id='fixture-notice-run'")
          .run(officialNotice);
        const accountWithNotice = page.getByRole('row').filter({ hasText:'fixture@example.test' });
        await accountWithNotice.getByText(/官方封禁通知 · 距提交 27 秒/).waitFor();
        await accountWithNotice.locator(`time[datetime="${officialNotice}"]`).waitFor();
        await accountWithNotice.getByText('首次发现封禁', { exact:true }).waitFor();
        await page.locator('main').screenshot({path:path.join(data,'official-notice-readback.png')});
        console.log('The account showed the synthetic official notice time and its exact 27-second interval alongside first detection.');
      }
    } finally {
      business.close();
    }
  }
  await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
  const formats = page.getByRole('dialog', { name: '导入格式示例' });
  const feedback = page.getByRole('status');
  const source = page.getByRole('combobox', { name: '来源文件' });
  await page.getByRole('button', { name: '格式示例', exact: true }).click();
  await formats.getByText('demo@example.com----ExamplePass123----EXAMPLE2FA', { exact: true }).waitFor();
  await formats.getByRole('button', { name: '知道了' }).click();
  const beforeImport = await page.evaluate(async () => (await window.desktop.snapshot('GB')).imports.length);
  const invalidText = 'partial@example.test----fixture----ABCDEF\n\nbroken line\n';
  const invalidPath = path.join(data, 'invalid.txt');
  await fs.writeFile(invalidPath, invalidText);
  await electron.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, invalidPath);
  await page.getByRole('button', { name: '导入账号', exact: true }).click();
  await formats.getByText(/第 3 行/).waitFor();
  const dialogMessage = await formats.locator('.import-error').innerText();
  await formats.getByRole('button', { name: '知道了' }).click();
  await dropEmailFiles(page, [{ name: 'broken.txt', text: invalidText }]);
  await formats.getByText(dialogMessage, { exact: true }).waitFor();
  await formats.screenshot({ path: path.join(data, 'import-format-error.png') });
  await page.keyboard.press('Escape');
  await formats.waitFor({ state: 'hidden' });
  await feedback.getByText(dialogMessage, { exact: true }).waitFor();
  await dropEmailFiles(page, [{ name: 'one.txt', text: invalidText }, { name: 'two.txt', text: invalidText }]);
  await formats.getByText('每次请选择一个 TXT、CSV 或 LOG 文件。', { exact: true }).waitFor();
  await formats.getByRole('button', { name: '知道了' }).click();
  const rejected = await page.evaluate(() => window.desktop.snapshot('GB'));
  assert.equal(rejected.imports.length, beforeImport);
  assert.ok(!rejected.accounts.some(row => row.email === 'partial@example.test'));
  const firstDrop = { name: 'same-name.csv', text: 'drop1@example.test,"fixture,pass",backup@example.test\n' };
  const secondDrop = { name: 'same-name.csv', text: 'drop2@example.test,fixture,EXAMPLE2FA\n' };
  await dropEmailFiles(page, [firstDrop]);
  await page.getByRole('cell', { name: 'drop1@example.test', exact: true }).waitFor();
  await dropEmailFiles(page, [secondDrop]);
  await page.getByRole('cell', { name: 'drop2@example.test', exact: true }).waitFor();
  await dropEmailFiles(page, [{ ...firstDrop, name: 'renamed.csv' }]);
  await feedback.getByText('新增 0 个账号，跳过 1 条重复记录。', { exact: true }).waitFor();
  const imported = await page.evaluate(() => window.desktop.snapshot('GB'));
  assert.equal(imported.imports.length, beforeImport + 2);
  const firstBatch = imported.accounts.find(row => row.email === 'drop1@example.test').import_id;
  const secondBatch = imported.accounts.find(row => row.email === 'drop2@example.test').import_id;
  assert.notEqual(firstBatch, secondBatch);
  await source.selectOption(String(firstBatch));
  await page.getByRole('cell', { name: 'drop1@example.test', exact: true }).waitFor();
  assert.equal(await page.getByRole('cell', { name: 'drop2@example.test', exact: true }).count(), 0);
  await page.getByRole('checkbox', { name: '选择 drop1@example.test' }).check();
  await source.selectOption(String(secondBatch));
  await page.getByRole('cell', { name: 'drop2@example.test', exact: true }).waitFor();
  assert.equal(await page.getByRole('cell', { name: 'drop1@example.test', exact: true }).count(), 0);
  assert.ok(await page.getByRole('button', { name: '加入队列', exact: true }).isDisabled());
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('FR');
  assert.equal(await source.inputValue(), '');
  assert.equal(await source.locator('option').count(), 1);
  console.log('The packaged accounts page verified drop import, matching format errors, atomic rejection, deduplication and same-name source batches.');
  const copyId = imported.accounts.find(row => row.email === 'drop1@example.test').id;
  await electron.evaluate(({ clipboard }) => {
    globalThis.copiedFixtureFields = [];
    clipboard.writeText = value => { globalThis.copiedFixtureFields.push(value); };
  });
  await assert.rejects(page.evaluate(id => window.desktop.accountCopyOptions('FR', id), copyId), /找不到该国家/);
  await assert.rejects(page.evaluate(id => window.desktop.copyAccountField('FR', id, 'shop_email_password'), copyId), /找不到该国家/);
  await assert.rejects(page.evaluate(id => window.desktop.copyAccountField('GB', id, 'credentials'), copyId), /不可复制/);
  await assert.rejects(page.evaluate(id => window.desktop.copyAccountField('GB', id, 'shop_password'), copyId), /暂无内容/);
  const options = await page.evaluate(id => window.desktop.accountCopyOptions('GB', id), copyId);
  assert.deepEqual(options.copy_fields.sort(), ['recovery_email', 'shop_email', 'shop_email_password']);
  assert.doesNotMatch(JSON.stringify(options), /fixture,pass|backup@example\.test/);
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('GB');
  await page.getByRole('button', { name: '查看 drop1@example.test 的账号资料' }).click();
  const copyDialog = page.getByRole('dialog', { name: '账号资料' });
  await copyDialog.getByRole('button', { name: '复制邮箱密码', exact: true }).waitFor();
  assert.equal(await copyDialog.getByRole('button', { name: '复制店铺密码', exact: true }).count(), 0);
  assert.deepEqual(await electron.evaluate(() => globalThis.copiedFixtureFields), []);
  await copyDialog.getByRole('button', { name: '复制邮箱密码', exact: true }).click();
  await copyDialog.getByRole('status').getByText('已复制邮箱密码。', { exact: true }).waitFor();
  await copyDialog.getByRole('button', { name: '复制辅助邮箱', exact: true }).click();
  await copyDialog.getByRole('status').getByText('已复制辅助邮箱。', { exact: true }).waitFor();
  assert.deepEqual(await electron.evaluate(() => globalThis.copiedFixtureFields), ['fixture,pass', 'backup@example.test']);
  assert.doesNotMatch(await copyDialog.innerText(), /fixture,pass|backup@example\.test/);
  await copyDialog.screenshot({ path: path.join(data, 'account-copy-readback.png') });
  await copyDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await copyDialog.waitFor({ state: 'detached' });
  console.log('Account details showed no secrets, and a single selected field reached only the native clipboard facade.');

  const filterData = openFixtureDatabase('business.sqlite3');
  try {
    const updateDay = filterData.prepare('UPDATE imports SET created_at=? WHERE id=?');
    updateDay.run(new Date(2026, 11, 24, 23, 53).toISOString(), firstBatch);
    updateDay.run(new Date(2026, 11, 25, 0, 4).toISOString(), secondBatch);
    filterData.prepare("UPDATE accounts SET device_number='IOS-10',fields=json_set(fields,'$.payment_method','MangoPay') WHERE id=?").run(copyId);
    filterData.prepare("UPDATE accounts SET device_number='IOS-100' WHERE import_id=?").run(secondBatch);
  } finally {
    filterData.close();
  }
  const firstMatches = page.getByRole('cell', {name:'drop1@example.test',exact:true});
  const secondMatches = page.getByRole('cell', {name:'drop2@example.test',exact:true});
  const accountIdFilter = page.getByLabel('账号 ID', {exact:true});
  const numberFilter = page.getByLabel('AD/手机编号', {exact:true});
  const paymentFilter = page.getByRole('combobox', {name:'支付方式',exact:true});
  const noResults = page.getByText('没有符合筛选条件的账号', {exact:true});
  const clearFilters = page.getByRole('button', {name:'清除筛选',exact:true});
  await accountIdFilter.fill(String(copyId) + '0');
  await noResults.waitFor();
  await accountIdFilter.fill(String(copyId));
  await firstMatches.waitFor();
  assert.equal(await secondMatches.count(),0);
  await accountIdFilter.clear();
  await numberFilter.fill('IOS-1');
  await noResults.waitFor();
  await numberFilter.fill('IOS-10');
  await firstMatches.waitFor();
  assert.equal(await secondMatches.count(),0);
  await numberFilter.clear();
  await page.getByRole('button', {name:'导入日期',exact:true}).click();
  const dates = page.getByRole('dialog', {name:'导入日期范围'});
  const applyDates = dates.getByRole('button', {name:'应用日期',exact:true});
  await dates.getByLabel('开始日期').fill('2026-12-24');
  assert.ok(await applyDates.isDisabled());
  await dates.getByLabel('结束日期').fill('2026-12-24');
  await applyDates.click();
  await page.locator('dialog.date-range').waitFor({state:'detached'});
  await firstMatches.waitFor();
  assert.equal(await secondMatches.count(),0);
  await page.getByRole('button', {name:'导入日期',exact:true}).click();
  await dates.getByLabel('开始日期').fill('2026-12-25');
  await dates.getByRole('button', {name:'取消',exact:true}).click();
  await page.locator('dialog.date-range').waitFor({state:'detached'});
  assert.match(await page.getByRole('button', {name:'导入日期',exact:true}).innerText(), /2026-12-24 至 2026-12-24/);
  await paymentFilter.selectOption({label:'MangoPay'});
  await source.selectOption(String(firstBatch));
  await page.getByRole('combobox', {name:'店铺状态',exact:true}).selectOption({label:'未注册'});
  await firstMatches.waitFor();
  assert.equal(await secondMatches.count(),0);
  await page.locator('main').screenshot({path:path.join(data,'account-filter-readback.png')});
  await paymentFilter.selectOption({label:'未记录'});
  await noResults.waitFor();
  await clearFilters.click();
  await secondMatches.waitFor();

  const pagination = Array.from({length:21}, (_, i) =>
    `page${String(i + 1).padStart(2, '0')}@example.test----fixture----EXAMPLE2FA`).join('\n');
  await dropEmailFiles(page, [{name:'pagination.txt',text:pagination}]);
  await source.selectOption({label:'pagination.txt · 21 个'});
  const list = page.getByRole('navigation', {name:'账号分页'});
  await list.getByText(/第 1 \/ 2 页/).waitFor();
  const pageOne = page.getByRole('cell', {name:'page21@example.test', exact:true});
  await pageOne.click();
  assert.ok(await page.getByRole('checkbox', {name:'选择 page21@example.test'}).isChecked());
  await page.getByRole('checkbox', {name:'全选可见账号'}).check();
  await page.getByText(/已选 20 个/).waitFor();
  await list.getByRole('button', {name:'下一页',exact:true}).click();
  const pageTwo = page.getByRole('row').filter({hasText:'page01@example.test'});
  await pageTwo.getByRole('cell', {name:'page01@example.test',exact:true}).waitFor();
  assert.equal(await pageOne.count(),0);
  await pageTwo.getByRole('button', {name:'查看 page01@example.test 的账号资料'}).click();
  await copyDialog.getByRole('button', {name:'关闭',exact:true}).click();
  await copyDialog.waitFor({state:'detached'});
  assert.equal(await pageTwo.getByRole('checkbox', {name:'选择 page01@example.test'}).isChecked(),false);
  await pageTwo.getByRole('checkbox', {name:'启用 page01@example.test'}).click();
  await waitForValue(() => page.getByRole('checkbox', {name:'全选可见账号'}).isDisabled(), 5000,
    'Select all must be disabled when the current page contains only a disabled account.');
  await list.getByRole('button', {name:'上一页',exact:true}).click();
  assert.ok(await page.getByRole('checkbox', {name:'选择 page21@example.test'}).isChecked());
  await page.getByRole('combobox', {name:'国家站点'}).selectOption('FR');
  assert.equal(await source.inputValue(),'');
  await page.getByText(/已选 0 个/).waitFor();
  console.log('Exact identifiers, local calendar dates, combined filters, task-to-account navigation and per-page selection verified.');

  const historyAccount = imported.accounts.find(row => row.email === 'fixture@example.test').id;
  await assert.rejects(page.evaluate(id => window.desktop.accountHistory('FR', id), historyAccount), /找不到该国家/);
  const historyDatabase = openFixtureDatabase('business.sqlite3');
  let beforeHistory;
  try {
    beforeHistory = historyDatabase.prepare('SELECT shop_status,review_result FROM accounts WHERE id=?').get(historyAccount);
    const addHistory = historyDatabase.prepare(`INSERT INTO public_review_checks(account_id,username,source,checked_at,state,reason)
      VALUES (?,'past_fixture_member','manual','2026-12-20T00:00:00Z','unverified',?)`);
    for (let i = 0; i < 25; i++) addHistory.run(historyAccount, `历史测试记录 ${i}`);
  } finally {
    historyDatabase.close();
  }
  await page.getByRole('combobox', {name:'国家站点'}).selectOption('GB');
  await page.getByLabel('账号 ID',{exact:true}).fill(String(historyAccount));
  await page.getByRole('button', {name:'查看 fixture@example.test 的账号记录'}).click();
  const accountHistory = page.getByRole('dialog', {name:'账号记录'});
  await accountHistory.getByText('fixture@example.test',{exact:true}).waitFor();
  if (process.env.AUTOVINTED_TEST_PUBLIC_LIVE !== '1') {
    await accountHistory.getByRole('heading',{name:/定时公开复查/}).waitFor();
    await accountHistory.getByText(/HTTP 429/).waitFor();
  }
  assert.equal(await accountHistory.getByRole('listitem').count(),24);
  assert.equal(await accountHistory.getByText('历史测试记录 0',{exact:true}).count(),0);
  if (process.env.AUTOVINTED_TEST_DESKTOP_BAN_EVIDENCE === '1') {
    const scoped = await page.evaluate(id => window.desktop.accountHistory('GB',id), historyAccount);
    const seenBan = scoped.entries.find(entry => entry.kind === 'mobile' && entry.state === '已封禁');
    assert.ok(seenBan?.has_evidence);
    await electron.evaluate(({ shell }) => {
      globalThis.openedFixtureEvidence = null;
      shell.openPath = async file => { globalThis.openedFixtureEvidence = file; return ''; };
    });
    const ban = accountHistory.getByRole('listitem').filter({has:page.getByText('已封禁',{exact:true})});
    await ban.getByRole('button',{name:'查看原始截图',exact:true}).click();
    const opened = await waitForValue(() => electron.evaluate(() => globalThis.openedFixtureEvidence), 5000, 'Expected the original account review image.');
    assert.equal(path.basename(opened), `blocked-${seenBan.recorder_id}.png`);
  }
  await accountHistory.getByRole('button',{name:'加载更早记录',exact:true}).click();
  await accountHistory.getByText('历史测试记录 0',{exact:true}).waitFor();
  assert.equal(await accountHistory.getByRole('button',{name:'加载更早记录',exact:true}).count(),0);
  assert.equal(await accountHistory.getByText('历史测试记录 24',{exact:true}).count(),1);
  assert.doesNotMatch(await accountHistory.innerText(), /example-secret|A synthetic appeal for the original case/);
  await accountHistory.screenshot({path:path.join(data,'account-history-readback.png')});
  await accountHistory.getByRole('button',{name:'关闭',exact:true}).click();
  await accountHistory.waitFor({state:'detached'});
  const finalHistoryDatabase = openFixtureDatabase('business.sqlite3', {readOnly:true});
  try {
    assert.deepEqual(finalHistoryDatabase.prepare('SELECT shop_status,review_result FROM accounts WHERE id=?').get(historyAccount),beforeHistory);
  } finally {
    finalHistoryDatabase.close();
  }
  console.log('The account history read review results, source, failed checks and original evidence, paginated the archive, and preserved current status.');
  if (process.env.AUTOVINTED_TEST_DESKTOP_PROVIDER_REVIEW === '1') {
    await electron.close();
    const schedule = openFixtureDatabase('business.sqlite3');
    try {
      const account = schedule.prepare("SELECT id FROM accounts WHERE country='GB' AND email='page21@example.test'").get();
      const dueAt = Math.floor(Date.now() / 1000) + 300;
      const submittedAt = new Date((dueAt - 3 * 86400) * 1000).toISOString();
      schedule.prepare(`UPDATE accounts SET shop_name='provider_fixture_shop',registration_state='confirmed',
        shop_status='已封禁',registration_ui_submitted_at=?,fields=json_set(fields,'$.payment_method','VintedPay') WHERE id=?`)
        .run(submittedAt, account.id);
      schedule.prepare(`INSERT INTO public_reviews(account_id,username,due_at,policy,submitted_at,state,lease_until,lease_token,attempts)
        VALUES (?,'provider_fixture_shop',?,'wallet-day3',?,'running',1,'expired-fixture-lease',1)`)
        .run(account.id, dueAt, submittedAt);
      electron = await launch();
      page = await electron.firstWindow({timeout:15000});
      await electron.evaluate(({app,BrowserWindow}) => {
        const main = BrowserWindow.getAllWindows()[0].webContents.session;
        globalThis.providerReviewFixtureRequests = 0;
        app.on('web-contents-created', (_event, contents) => {
          if (contents.session === main) return;
          contents.session.protocol.handle('https', incoming => {
            const url = new URL(incoming.url);
            if (url.href !== 'https://www.vinted.co.uk/member/general/search?search_text=provider_fixture_shop') {
              return new Response(null, {status:404});
            }
            globalThis.providerReviewFixtureRequests++;
            return new Response('<div data-testid="user-search-grid-item--title"><span data-testid="profile-username">provider_fixture_shop</span></div>',
              {headers:{'content-type':'text/html'}});
          });
        });
      });
      await page.getByRole('button',{name:'邮箱账号',exact:true}).click();
      await page.getByLabel('账号 ID',{exact:true}).fill(String(account.id));
      const providerRow = page.getByRole('row').filter({hasText:'page21@example.test'});
      await providerRow.getByText(/下次复查/).waitFor();
      await page.locator('main').screenshot({path:path.join(data,'provider-review-readback.png')});
      schedule.prepare("UPDATE public_reviews SET retry_at=1 WHERE account_id=? AND policy='wallet-day3'").run(account.id);
      await providerRow.getByText(/公开可见/).waitFor({timeout:25000});
      const finished = schedule.prepare("SELECT state,attempts,lease_token FROM public_reviews WHERE account_id=? AND policy='wallet-day3'").get(account.id);
      assert.deepEqual([finished.state,finished.attempts,finished.lease_token],['done',2,null]);
      assert.equal(await electron.evaluate(()=>globalThis.providerReviewFixtureRequests),1);
      const persisted = schedule.prepare('SELECT shop_status,review_result FROM accounts WHERE id=?').get(account.id);
      assert.equal(persisted.shop_status,'已封禁');
      assert.equal(JSON.parse(persisted.review_result).state,'visible');
      console.log('The packaged app recovered an expired scheduled review on restart and saved one public result without changing the ban state.');
    } finally {
      schedule.close();
    }
  }
  const removableEmail = 'remove@example.test';
  const removableIds = await page.evaluate(async email => {
    const ids = {};
    for (const country of ['GB', 'FR']) {
      await window.desktop.importDroppedFile(country, 'delete-fixture.txt',
        new TextEncoder().encode(email + '----test-password----backup@example.test\n').buffer);
      ids[country] = (await window.desktop.snapshot(country)).accounts.find(row => row.email === email).id;
    }
    return ids;
  }, removableEmail);
  await page.getByRole('button', { name: '邮箱账号', exact: true }).click();
  await page.getByRole('combobox', { name: '国家站点' }).selectOption('GB');
  await page.getByLabel('账号 ID', { exact: true }).fill(String(removableIds.GB));
  const remove = page.getByRole('button', { name: `删除 ${removableEmail}`, exact: true });
  await remove.waitFor();
  await electron.evaluate(({ dialog }) => {
    globalThis.deleteFixtureMessage = null;
    globalThis.deleteFixtureResponse = 0;
    dialog.showMessageBox = async (_owner, options) => {
      globalThis.deleteFixtureMessage = options.message;
      return { response: globalThis.deleteFixtureResponse };
    };
  });
  await remove.click();
  await waitForValue(() => electron.evaluate(() => globalThis.deleteFixtureMessage), 5000, 'Missing account deletion dialog');
  assert.match(await electron.evaluate(() => globalThis.deleteFixtureMessage), /英国站账号 remove@example\.test/);
  assert.ok((await page.evaluate(() => window.desktop.snapshot('GB'))).accounts.some(row => row.id === removableIds.GB));
  await electron.evaluate(() => { globalThis.deleteFixtureResponse = 1; });
  await remove.click();
  await page.getByRole('status').getByText(`已删除邮箱账号 ${removableEmail}。`, { exact: true }).waitFor();
  await remove.waitFor({ state: 'detached' });
  const french = await page.evaluate(() => window.desktop.snapshot('FR'));
  assert.ok(french.accounts.some(row => row.id === removableIds.FR));
  console.log('Account deletion honored native confirmation and kept the other country isolated.');
  await page.evaluate(() => window.desktop.importDroppedFile('GB', 'reconcile.txt',
    new TextEncoder().encode('reconcile@example.test----fixture-only----recovery@example.test\n').buffer));
  const reconcile = openFixtureDatabase('business.sqlite3');
  let recoveryId;
  try {
    recoveryId = reconcile.prepare("SELECT id FROM accounts WHERE email='reconcile@example.test'").get().id;
    reconcile.prepare("UPDATE accounts SET registration_state='review',shop_status='待复核' WHERE id=?").run(recoveryId);
  } finally {
    reconcile.close();
  }
  await page.getByLabel('账号 ID', { exact: true }).fill(String(recoveryId));
  await page.getByRole('checkbox', { name: '选择 reconcile@example.test' }).check();
  await page.getByRole('combobox', { name: '选择任务' }).selectOption('vinted.account_review');
  const shopCandidate = page.getByLabel('待核实店铺名', { exact: true });
  await shopCandidate.fill('fixture.recovery');
  assert.ok(await page.getByRole('button', { name: '加入队列', exact: true }).isDisabled());
  await assert.rejects(page.evaluate(id => window.desktop.enqueue('GB', 'vinted.account_review', [id],
    'f'.repeat(24), undefined, 'fixture.recovery'), recoveryId), /指定|iPhone/);
  assert.equal((await page.evaluate(() => window.desktop.snapshot('GB'))).accounts.find(row => row.id === recoveryId).shop_name, null);
  await page.getByRole('checkbox', { name: '选择 reconcile@example.test' }).uncheck();
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  const storedAccount = page.getByLabel('账号 ID', { exact: true });
  await storedAccount.fill(String(imported.accounts.find(row => row.email === 'fixture@example.test').id));
  await page.getByRole('checkbox', { name: '选择 fixture@example.test' }).check();
  assert.equal(await shopCandidate.count(), 0);
  console.log('Recovery input is scoped to the unresolved account and requires explicit device selection.');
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
