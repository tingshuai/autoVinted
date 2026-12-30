import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import electronPath from 'electron';
import pg from 'pg';
import { bindRegistrationNetwork, getNetworkPairs, networkPairKey, reserveNetworkPair, saveNetworkPairs, LEGACY_DEVICE_ID, NoNetworkPair } from '../dist-electron/network-config.js';
import { scheduleBanReviews, claimBanReview, finishBanReview } from '../dist-electron/ban-review.js';
import { paymentProviderFromDisclosure } from '../dist-electron/wallet-provider.js';

const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329), user: 'autovinted' };
const name = 'desktop_network_fixture_' + randomUUID().slice(0, 8);
const admin = new pg.Pool({ ...connection, database: 'postgres' });
const profile = await mkdtemp(path.join('D:/CodexData/CodexDownloads/vinted-test-evidence', 'network-pairs-'));
const evidence = (action, fields = {}) => console.log('EVIDENCE ' + JSON.stringify({ action, country: 'GB', fixture: true, ...fields }));
const first = { refreshUrl: 'https://first.example.invalid/', socks5: 'first.example.invalid:1080', intervalMinutes: 5 };
let db;
let app;
let created = false;
const openWindows = new Set(['retained-window']);
const closeAttempts = new Set();
let holdRetainedProcess = false;
const api = createServer(async (request,response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  const { ids = [], id } = JSON.parse(body || '{}');
  if (request.url === '/browser/close') {
    closeAttempts.add(id);
    if (id !== 'retained-window' || !holdRetainedProcess) openWindows.delete(id);
  }
  const data = request.url === '/browser/pids/alive'
    ? Object.fromEntries(ids.filter(window => openWindows.has(window)).map(window => [window, 200]))
    : request.url === '/browser/detail' && id === 'banned-window'
      ? { id, proxyType: 'socks5', host: 'second.example.invalid', port: 1080, proxyUserName: 'fixture' }
      : {};
  response.setHeader('Content-Type','application/json');
  response.end(JSON.stringify({success:true,data}));
});
await new Promise(resolve => api.listen(0,'127.0.0.1',resolve));
const launch = () => electron.launch({
  executablePath: electronPath, args: [`--user-data-dir=${profile}`, '.'],
  env: { ...process.env, VINTED_DESKTOP_DATABASE: name, VINTED_DESKTOP_DB_PORT: String(connection.port), VITE_DEV_SERVER_URL: '',
    BITBROWSER_API_URL:`http://127.0.0.1:${api.address().port}` },
});
try {
  await admin.query(`CREATE DATABASE ${name}`);
  created = true;
  db = new pg.Pool({ ...connection, database: name });
  app = await launch();
  const page = await app.firstWindow();
  const reserve = (id, windowId, token, keepOpen) =>
    reserveNetworkPair(db, 'GB', id, windowId, token, keepOpen);
  const settings = page.getByRole('button', { name: '系统配置', exact: true });
  await settings.click();
  await expect(page.getByRole('button', { name: '删除第 1 行配置' })).toBeDisabled();
  await expect(page.getByLabel('刷新间隔（分钟）')).toHaveValue('5');
  const notes = page.getByRole('textbox', { name: '配置对备注', exact: true });
  await expect(notes).toHaveValue('');
  await page.getByLabel('刷新链接').fill(first.refreshUrl);
  await page.getByLabel('SOCKS5 配置').fill(first.socks5);
  await notes.fill('伦敦主线路');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('combobox', {name:'并发上限'})).toHaveValue('1');
  await settings.click();
  await expect(notes).toHaveValue('伦敦主线路');
  await page.getByRole('button', { name: '在第 1 行后添加配置' }).click();
  await expect(page.getByLabel('刷新间隔（分钟）').nth(1)).toHaveValue('5');
  await page.getByLabel('刷新链接').nth(1).fill('http://second.example.invalid:18080/r/fixture');
  await page.getByLabel('SOCKS5 配置').nth(1).fill('second.example.invalid:1080:fixture:fixture');
  await page.getByLabel('刷新间隔（分钟）').nth(1).fill('7');
  await notes.nth(1).fill('备用线路');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('combobox', {name:'并发上限'})).toHaveValue('2');
  await settings.click();
  await expect(page.getByLabel('刷新间隔（分钟）').nth(1)).toHaveValue('7');
  await expect(notes.nth(1)).toHaveValue('备用线路');
  await page.getByRole('button', { name: '在第 1 行后添加配置' }).click();
  await expect(page.getByLabel('刷新链接').nth(1)).toBeFocused();
  await expect(notes.nth(2)).toHaveValue('备用线路');
  await page.getByRole('button', { name: '删除第 2 行配置' }).click();
  await expect(notes.nth(1)).toHaveValue('备用线路');
  const screenshot = path.join(profile, 'settings-two-pairs.png');
  await page.screenshot({ path: screenshot });
  await notes.first().fill('未保存的备注');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await settings.click();
  await expect(notes.first()).toHaveValue('伦敦主线路');
  await notes.nth(1).fill('');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  const pairs = await getNetworkPairs(db, 'GB');
  assert.deepEqual(pairs.map(pair => pair.note), ['伦敦主线路', '']);
  const {note: _note, ...legacyInput} = pairs[0];
  const [preserved] = await saveNetworkPairs(db, 'GB', [legacyInput, pairs[1]]);
  assert.equal(preserved.note, '伦敦主线路');
  assert.equal(networkPairKey(preserved), networkPairKey(first));
  await saveNetworkPairs(db, 'GB', [pairs[0], { ...pairs[1], intervalMinutes: 9 }]);
  await settings.click();
  await expect(page.getByLabel('刷新间隔（分钟）').nth(1)).toHaveValue('9');
  evidence('Electron settings save, reload, clear and cancel notes, preserve row identity and derive concurrency', { screenshot });

  const { rows: [source] } = await db.query("INSERT INTO email_imports(filename,country_code) VALUES('fixture.txt','GB') RETURNING id");
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,fields)
    SELECT n,$1,'fixture-'||n||'@example.invalid','GB',
      '{"shop_status":{"label":"店铺状态","value":"未注册"}}'::jsonb FROM generate_series(1,4) n`,[source.id]);
  await db.query("SELECT setval(pg_get_serial_sequence('email_accounts','id'),(SELECT max(id) FROM email_accounts))");
  await saveNetworkPairs(db, 'GB', [first]);
  const one = await Promise.allSettled([1, 2].map(row => reserve(row, `window-${row}`, randomUUID(), false)));
  assert.equal(one.filter(entry => entry.status === 'fulfilled').length, 1,
    one.map(entry=>entry.status==='rejected'?String(entry.reason):'allocated').join(' | '));
  assert.ok(one.find(entry => entry.status === 'rejected').reason instanceof NoNetworkPair);
  await saveNetworkPairs(db, 'GB', pairs);
  const two = await Promise.allSettled([3, 4].map(row => reserve(row, `window-${row}`, randomUUID(), false)));
  assert.equal(two.filter(entry => entry.status === 'fulfilled').length, 1);
  await assert.rejects(saveNetworkPairs(db, 'GB', [first]), /结束正在使用/);
  assert.equal((await db.query('SELECT count(DISTINCT pair_key)::int n FROM desktop_network_windows')).rows[0].n, 2);
  evidence('Atomic PostgreSQL reservations cap one and two simultaneous windows and protect occupied pairs');

  const accountRemark = '[2026-12-01 09:00:00 UTC] 账号记录';
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,bitbrowser_window_id,fields,bitbrowser_device_id)
    VALUES (50,$1,'spare@example.invalid','GB','spare-window',$2,$3)`, [source.id, {
      shop_email:{value:'spare@example.invalid'}, shop_status:{value:'未注册'},
      registration_remark:{value:accountRemark},
    }, LEGACY_DEVICE_ID]);
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,bitbrowser_window_id,fields,bitbrowser_device_id)
    VALUES (51,$1,'banned@example.invalid','GB','banned-window',$2,$3)`, [source.id, {
      shop_email:{value:'banned@example.invalid'}, shop_status:{value:'已封禁'},
    }, LEGACY_DEVICE_ID]);
  await page.keyboard.press('Escape');
  await page.getByLabel('邮箱账号', {exact:true}).click();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  const spare = page.locator('tr').filter({hasText:'spare@example.invalid'});
  async function expectSpareActions(enabled) {
    await spare.getByRole('button', {name:'启动', exact:true}).click();
    await expect(page.getByRole('menuitem', {name:'比特启动', exact:true})).toBeEnabled({enabled});
    await page.keyboard.press('Escape');
    for (const name of ['打开','邮箱注册']) {
      await expect(spare.getByRole('button', {name, exact:true})).toBeEnabled({enabled});
    }
  }
  await expect(page.getByRole('columnheader', { name: '网络配置', exact: true })).toBeVisible();
  await expect(spare.getByRole('cell', { name: '未绑定', exact: true })).toBeVisible();
  const banned = page.locator('tr').filter({hasText:'banned@example.invalid'});
  const appeal = banned.getByRole('button',{name:'申诉',exact:true});
  await expect(banned.getByRole('cell', { name: '第 2 行（历史匹配）', exact: true })).toBeVisible();
  await expectSpareActions(false);
  await expect(appeal).toBeDisabled();
  await db.query('DELETE FROM desktop_network_windows WHERE pair_key=(SELECT pair_key FROM desktop_network_windows LIMIT 1)');
  await expectSpareActions(true);
  await expect(appeal).toBeEnabled();
  evidence('All four eligible row actions reflect occupied pairs and recover when a pair is released');

  await db.query('DELETE FROM desktop_network_windows');
  await page.evaluate(config => window.desktop.setNetworkPairs(config, 'GB'),
    [pairs[0], pairs[1], { ...pairs[1], id: undefined, refreshUrl: 'https://different.example.invalid/' }]);
  await expect(banned.getByRole('cell', { name: '未绑定', exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.desktop.getHistoricalNetworkRows(['51'], 'GB')), {});
  await page.evaluate(config => window.desktop.setNetworkPairs(config, 'GB'), [{...pairs[0], note:'配置对独立备注'}]);
  assert.equal((await getNetworkPairs(db, 'GB'))[0].note, '配置对独立备注');
  const accountList = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  assert.equal(accountList.emails.find(account => account.email === 'spare@example.invalid').fields.registration_remark.value, accountRemark);
  assert.deepEqual(await page.evaluate(() => window.desktop.getHistoricalNetworkRows(['51'], 'GB')), {});
  await expect(banned.getByRole('cell', { name: '未绑定', exact: true })).toBeVisible();
  await page.evaluate(config => window.desktop.setNetworkPairs(config, 'GB'), pairs);
  await expect(banned.getByRole('cell', { name: '第 2 行（历史匹配）', exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.desktop.getHistoricalNetworkRows(['50', '51'], 'GB')), { 51: 2 });
  assert.equal((await db.query('SELECT registration_network_pair_key FROM email_accounts WHERE id=51')).rows[0].registration_network_pair_key, null);
  evidence('Historical SOCKS5 lookup displays unique saved-profile matches, hides ambiguous and missing matches, and leaves the registration binding unchanged');
  const originalKey = networkPairKey(pairs[1]);
  const otherToken = randomUUID();
  await reserve(51, 'banned-window', otherToken, false);
  const registrationToken = randomUUID();
  const registeredPair = await reserve(50, 'spare-window', registrationToken, false);
  assert.equal(registeredPair.key, originalKey);
  await bindRegistrationNetwork(db, 'GB', 50, 'spare-window', registrationToken);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(spare.getByRole('cell', { name: '第 2 行', exact: true })).toBeVisible();
  const displayedAccounts = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  const displayed = displayedAccounts.emails.find(account => account.email === 'spare@example.invalid');
  assert.equal(displayed.network_config_row, 2);
  for (const secret of [originalKey, pairs[1].refreshUrl, pairs[1].socks5]) {
    assert.ok(!JSON.stringify(displayed).includes(secret));
  }
  await assert.rejects(bindRegistrationNetwork(db, 'GB', 50, 'spare-window', otherToken), /停止提交/);
  await db.query('DELETE FROM desktop_network_windows');
  assert.equal((await db.query('SELECT registration_network_pair_key FROM email_accounts WHERE id=50')).rows[0].registration_network_pair_key, originalKey);
  const reopened = await reserve(50, 'spare-window', randomUUID(), true);
  assert.equal(reopened.key, originalKey);
  assert.equal(reopened.reusedOpenWindow, false);
  await db.query('DELETE FROM desktop_network_windows');
  await page.evaluate(config => window.desktop.setNetworkPairs(config, 'GB'), [pairs[1], pairs[0]]);
  await expect(spare.getByRole('cell', { name: '第 1 行', exact: true })).toBeVisible();
  await reserve(51, 'banned-window', randomUUID(), false);
  await assert.rejects(reserve(50, 'spare-window', randomUUID(), false),
    error => error instanceof NoNetworkPair && /原有/.test(error.message));
  await expectSpareActions(false);
  const blockedScreenshot = path.join(profile, 'bound-pair-busy.png');
  await page.screenshot({ path: blockedScreenshot, fullPage: true });
  await db.query('DELETE FROM desktop_network_windows');
  await expect(spare.getByRole('button',{name:'打开',exact:true})).toBeEnabled();
  await page.evaluate(config => window.desktop.setNetworkPairs(config, 'GB'), [pairs[0]]);
  await expect(spare.getByRole('cell', { name: '原配置已移除', exact: true })).toBeVisible();
  await assert.rejects(reserve(50, 'spare-window', randomUUID(), false), /请恢复原配置对/);
  await page.evaluate(config => window.desktop.setNetworkPairs(config, 'GB'), [pairs[0], { ...pairs[1], intervalMinutes: 11 }]);
  await expect(spare.getByRole('cell', { name: '第 2 行', exact: true })).toBeVisible();
  evidence('Account network column shows current system row, missing and unbound states without disclosing configuration secrets');
  assert.equal((await reserve(50, 'spare-window', randomUUID(), false)).pair.intervalMinutes, 11);
  await db.query('DELETE FROM desktop_network_windows');
  evidence('Registration pair survives window release, blocks fallback when occupied or deleted, and restores with the original pair', { screenshot: blockedScreenshot });

  assert.equal(paymentProviderFromDisclosure('Your Vinted Balance is managed by Mango Pay and its terms mention VintedPay.'), 'MangoPay');
  assert.equal(paymentProviderFromDisclosure('Your Vinted Balance is managed by Vinted Pay; privacy: MangoPay'), 'VintedPay');
  const at = '2040-01-31T12:00:00.000Z';
  const ids = [];
  for (const payment of ['MangoPay', 'VintedPay']) {
    const fields = JSON.stringify({ payment_method: {value:payment}, registration_submitted_at:{value:at}, shop_status:{value:'已申诉'} });
    const { rows: [account] } = await db.query(`INSERT INTO email_accounts(import_id,email,country_code,bitbrowser_window_id,fields)
      VALUES ($1,$2,'GB',$3,$4) RETURNING id`, [source.id, `${payment}@example.invalid`, payment, fields]);
    ids.push(account.id);
    await scheduleBanReviews(db, 'GB', account.id, payment, at, 1, 'https://www.vinted.co.uk/');
    await scheduleBanReviews(db, 'GB', account.id, payment, at, 1, 'https://www.vinted.co.uk/');
  }
  const { rows: reviews } = await db.query('SELECT id,account_id,due_at FROM desktop_ban_reviews ORDER BY due_at,id');
  assert.deepEqual(reviews.map(row => [row.account_id, row.due_at.toISOString()]), [
    [ids[0], '2040-02-03T12:00:00.000Z'], [ids[1], '2040-02-03T12:00:00.000Z'],
    [ids[0], '2040-02-29T12:00:00.000Z'],
  ]);
  await db.query("UPDATE desktop_ban_reviews SET next_attempt_at=now()-interval '1 second' WHERE id=$1", [reviews[0].id]);
  const due = await claimBanReview(db);
  assert.equal(due.id, reviews[0].id);
  await finishBanReview(db, due);
  assert.equal(await claimBanReview(db), undefined);
  evidence('Both providers schedule day three and MangoPay adds the UTC calendar month review');

  await db.query('DELETE FROM desktop_network_windows');
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,fields)
    SELECT n,$1,'retained-'||n||'@example.invalid','GB',
      '{"shop_status":{"label":"店铺状态","value":"未注册"}}'::jsonb
    FROM unnest(ARRAY[100,101,102]) AS n`,[source.id]);
  const retained = randomUUID();
  const closed = randomUUID();
  await reserve(100,'retained-window',retained,false);
  await reserve(101,'closed-window',closed,false);
  await db.query(`UPDATE desktop_network_windows SET owner_pid=0,retain_until=now()+interval '1 minute'
    WHERE run_token=ANY($1::uuid[])`, [[retained,closed]]);
  await app.close();
  app = await launch();
  const restored = await app.firstWindow();
  const availability = () => restored.evaluate(() => window.desktop.getNetworkAvailability('GB'));
  await expect.poll(availability).toMatchObject({total:2,free:1,occupiedAccounts:[100]});
  await restored.getByRole('button', { name: '展开消息栏' }).click();
  await restored.getByRole('tab', { name: /^刷新 IP/ }).click();
  const refreshRows = restored.getByRole('tabpanel', { name: /^刷新 IP/ }).locator('article');
  await expect(refreshRows).toHaveCount(2);
  await expect(restored.getByRole('checkbox',{name:'配置对 1 允许分配给账号'})).toBeChecked();
  await expect(restored.getByRole('checkbox',{name:'配置对 2 允许分配给账号'})).toBeChecked();
  await expect(refreshRows.first()).toContainText('账号行 100');
  await expect(refreshRows.first().locator('.refresh-occupancy')).toHaveText('占用');
  assert.ok(openWindows.has('retained-window'));
  const expiredOrphan = randomUUID();
  openWindows.add('expired-orphan');
  await reserve(102,'expired-orphan',expiredOrphan,false);
  await db.query(`UPDATE desktop_network_windows SET retain_until=now()-interval '1 second',
    owner_pid=CASE WHEN run_token=$1 THEN $3 ELSE 0 END WHERE run_token IN ($1,$2)`,
    [retained,expiredOrphan,process.pid]);
  await expect.poll(() => closeAttempts.has('expired-orphan'),{timeout:10_000}).toBe(true);
  await expect.poll(availability,{timeout:10_000}).toMatchObject({total:2,free:1,occupiedAccounts:[100]});
  assert.ok(!closeAttempts.has('retained-window'),'An expired interval must not close a live owner’s window');
  evidence('Expired interval leaves the live owner’s workflow window allocated while an expired orphan is closed');

  holdRetainedProcess = true;
  await db.query("UPDATE desktop_network_windows SET owner_pid=0 WHERE run_token=$1",[retained]);
  await expect.poll(() => closeAttempts.has('retained-window'),{timeout:10_000}).toBe(true);
  assert.ok(openWindows.has('retained-window'));
  await expect.poll(availability).toMatchObject({total:2,free:1,occupiedAccounts:[100],blockedAccounts:[]});
  holdRetainedProcess = false;
  await expect.poll(availability,{timeout:10_000}).toMatchObject({total:2,free:2,occupiedAccounts:[]});
  await expect(refreshRows.first()).toContainText('空闲');
  assert.equal(openWindows.size,0);
  assert.equal((await reserve(50, 'spare-window', randomUUID(), false)).key, originalKey);
  evidence('Application restart reconciles closed windows and preserves a live lease until retention expires');

  await db.query('DELETE FROM desktop_network_windows');
  const secondSelection=restored.getByRole('checkbox',{name:'配置对 2 允许分配给账号'});
  await expect(secondSelection).toBeChecked();
  await secondSelection.uncheck();
  await expect(secondSelection).not.toBeChecked();
  await expect.poll(async()=>(await getNetworkPairs(db,'GB'))[1].enabled).toBe(false);
  await expect.poll(availability).toMatchObject({total:1,free:1,blockedAccounts:[50]});
  await assert.rejects(reserve(50,'spare-window',randomUUID(),false),
    error=>error instanceof NoNetworkPair&&/未勾选/.test(error.message));
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,bitbrowser_window_id,
    bitbrowser_device_id,registration_network_pair_key,fields)
    VALUES(60,$1,'cleanup@example.invalid','GB','cleanup-window',$2,$3,$4::jsonb)`,
    [source.id,LEGACY_DEVICE_ID,originalKey,JSON.stringify({
      shop_email:{value:'cleanup@example.invalid'},shop_status:{value:'未注册'},
      registration_unregistered_confirmed:{value:'true'},
      registration_cleanup_state:{value:'failed'},registration_rejected:{value:'session-blocked-http-403'},
      registration_response_status:{value:'403'},registration_response_path:{value:'/web/api/auth/email-register'},
      registration_submitted_at:{value:'2026-12-29T01:00:00Z'},
      registration_cleanup_submission_at:{value:'2026-12-29T01:00:00Z'},
    })]);
  await expect.poll(async()=>(await availability()).blockedAccounts.includes(60)).toBe(true);
  await restored.getByLabel('邮箱账号',{exact:true}).click();
  await restored.getByRole('button',{name:'刷新',exact:true}).click();
  const cleanupRow=restored.locator('tr').filter({hasText:'cleanup@example.invalid'});
  await expect(cleanupRow.getByRole('button',{name:'打开',exact:true})).toBeEnabled();
  await restored.getByLabel('工作台',{exact:true}).click();
  evidence('Explicit unregistered window cleanup remains accessible when its original pair is unchecked');
  const reordered=await getNetworkPairs(db,'GB');
  await saveNetworkPairs(db,'GB',[reordered[1],reordered[0]]);
  await expect(restored.getByRole('checkbox',{name:'配置对 1 允许分配给账号'})).not.toBeChecked();
  const selectionScreenshot=path.join(profile,'pair-selection.png');
  await restored.screenshot({path:selectionScreenshot});
  await app.close();app=await launch();
  const selectionRestored=await app.firstWindow();
  await selectionRestored.getByRole('button',{name:'展开消息栏'}).click();
  await selectionRestored.getByRole('tab',{name:/^刷新 IP/}).click();
  const firstSelection=selectionRestored.getByRole('checkbox',{name:'配置对 1 允许分配给账号'});
  await expect(firstSelection).not.toBeChecked();
  await firstSelection.check();
  await expect(firstSelection).toBeChecked();
  await expect.poll(async()=>(await getNetworkPairs(db,'GB'))[0].enabled).toBe(true);
  assert.equal((await reserve(50,'spare-window',randomUUID(),false)).key,originalKey);
  evidence('Checkbox persists across reorder and restart, blocks a bound account, and re-enables its original pair',
    {screenshot:selectionScreenshot});
  await db.query('ALTER TABLE desktop_network_pair_selection ADD CONSTRAINT fixture_selection_enabled CHECK (enabled)');
  try {
    await firstSelection.click();
    await expect(selectionRestored.getByRole('alert')).toContainText(/check constraint|约束/);
    await expect(firstSelection).toBeChecked();
    assert.equal((await getNetworkPairs(db,'GB'))[0].enabled,true);
    evidence('A rejected selection write restores the checkbox and leaves the online choice unchanged');
  } finally {
    await db.query('ALTER TABLE desktop_network_pair_selection DROP CONSTRAINT fixture_selection_enabled');
  }
} finally {
  await app?.close();
  api.close();
  await db?.end();
  if (created) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end();
}
