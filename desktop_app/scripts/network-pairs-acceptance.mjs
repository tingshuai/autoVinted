import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import electronPath from 'electron';
import pg from 'pg';
import { getNetworkPairs, reserveNetworkPair, saveNetworkPairs, NoNetworkPair } from '../dist-electron/network-config.js';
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
    ? Object.fromEntries(ids.filter(window => openWindows.has(window)).map(window => [window, 200])) : {};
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
  const settings = page.getByRole('button', { name: '系统配置' });
  await settings.click();
  await expect(page.getByRole('button', { name: '删除第 1 行配置' })).toBeDisabled();
  await expect(page.getByLabel('刷新间隔（分钟）')).toHaveValue('5');
  await page.getByLabel('刷新链接').fill(first.refreshUrl);
  await page.getByLabel('SOCKS5 配置').fill(first.socks5);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('combobox', {name:'并发上限'})).toHaveValue('1');
  await settings.click();
  await page.getByRole('button', { name: '在第 1 行后添加配置' }).click();
  await expect(page.getByLabel('刷新间隔（分钟）').nth(1)).toHaveValue('5');
  await page.getByLabel('刷新链接').nth(1).fill('http://second.example.invalid:18080/r/fixture');
  await page.getByLabel('SOCKS5 配置').nth(1).fill('second.example.invalid:1080:fixture:fixture');
  await page.getByLabel('刷新间隔（分钟）').nth(1).fill('7');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('combobox', {name:'并发上限'})).toHaveValue('2');
  await settings.click();
  await expect(page.getByLabel('刷新间隔（分钟）').nth(1)).toHaveValue('7');
  const screenshot = path.join(profile, 'settings-two-pairs.png');
  await page.screenshot({ path: screenshot });
  await page.keyboard.press('Escape');
  const pairs = await getNetworkPairs(db, 'GB');
  await saveNetworkPairs(db, 'GB', [pairs[0], { ...pairs[1], intervalMinutes: 9 }]);
  await settings.click();
  await expect(page.getByLabel('刷新间隔（分钟）').nth(1)).toHaveValue('9');
  evidence('Electron settings add, save, reload and derive concurrency', { screenshot });

  await saveNetworkPairs(db, 'GB', [first]);
  const one = await Promise.allSettled([1, 2].map(row => reserveNetworkPair(db, 'GB', row, `window-${row}`, randomUUID(), false)));
  assert.equal(one.filter(entry => entry.status === 'fulfilled').length, 1);
  assert.ok(one.find(entry => entry.status === 'rejected').reason instanceof NoNetworkPair);
  await saveNetworkPairs(db, 'GB', pairs);
  const two = await Promise.allSettled([3, 4].map(row => reserveNetworkPair(db, 'GB', row, `window-${row}`, randomUUID(), false)));
  assert.equal(two.filter(entry => entry.status === 'fulfilled').length, 1);
  await assert.rejects(saveNetworkPairs(db, 'GB', [first]), /关闭正在使用/);
  assert.equal((await db.query('SELECT count(DISTINCT pair_key)::int n FROM desktop_network_windows')).rows[0].n, 2);
  evidence('Atomic PostgreSQL reservations cap one and two simultaneous windows and protect occupied pairs');

  const { rows: [source] } = await db.query("INSERT INTO email_imports(filename,country_code) VALUES('fixture.txt','GB') RETURNING id");
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,bitbrowser_window_id,fields)
    VALUES (50,$1,'spare@example.invalid','GB','spare-window',$2)`, [source.id, {
      shop_email:{value:'spare@example.invalid'}, shop_status:{value:'未注册'},
    }]);
  await db.query(`INSERT INTO email_accounts(id,import_id,email,country_code,bitbrowser_window_id,fields)
    VALUES (51,$1,'banned@example.invalid','GB','banned-window',$2)`, [source.id, {
      shop_email:{value:'banned@example.invalid'}, shop_status:{value:'已封禁'},
    }]);
  await page.keyboard.press('Escape');
  await page.getByLabel('邮箱账号', {exact:true}).click();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  const spare = page.locator('tr').filter({hasText:'spare@example.invalid'});
  const appeal = page.locator('tr').filter({hasText:'banned@example.invalid'}).getByRole('button',{name:'申诉',exact:true});
  for (const name of ['启动','打开','邮箱注册']) await expect(spare.getByRole('button',{name,exact:true})).toBeDisabled();
  await expect(appeal).toBeDisabled();
  await db.query('DELETE FROM desktop_network_windows WHERE pair_key=(SELECT pair_key FROM desktop_network_windows LIMIT 1)');
  for (const name of ['启动','打开','邮箱注册']) await expect(spare.getByRole('button',{name,exact:true})).toBeEnabled();
  await expect(appeal).toBeEnabled();
  evidence('All four eligible row actions reflect occupied pairs and recover when a pair is released');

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
  const { rows: reviews } = await db.query('SELECT id,account_id,due_at FROM desktop_ban_reviews ORDER BY due_at');
  assert.deepEqual(reviews.map(row => [row.account_id, row.due_at.toISOString()]), [
    [ids[0], '2040-02-01T12:00:00.000Z'], [ids[0], '2040-02-07T12:00:00.000Z'],
    [ids[0], '2040-02-29T12:00:00.000Z'], [ids[0], '2040-06-30T12:00:00.000Z'],
  ]);
  await db.query("UPDATE desktop_ban_reviews SET next_attempt_at=now()-interval '1 second' WHERE id=$1", [reviews[0].id]);
  assert.equal(await claimBanReview(db, {accounts:[`GB:${ids[0]}`],windows:[]}), undefined);
  const due = await claimBanReview(db);
  assert.equal(due.id, reviews[0].id);
  await finishBanReview(db, due);
  assert.equal(await claimBanReview(db), undefined);
  evidence('MangoPay-only review schedule uses UTC calendar months, skips occupied accounts and finishes once');

  await db.query('DELETE FROM desktop_network_windows');
  const retained = randomUUID();
  const closed = randomUUID();
  await reserveNetworkPair(db,'GB',100,'retained-window',retained,false);
  await reserveNetworkPair(db,'GB',101,'closed-window',closed,false);
  await db.query(`UPDATE desktop_network_windows SET owner_pid=0,retain_until=now()+interval '1 minute'
    WHERE run_token=ANY($1::uuid[])`, [[retained,closed]]);
  await app.close();
  app = await launch();
  const restored = await app.firstWindow();
  const availability = () => restored.evaluate(() => window.desktop.getNetworkAvailability('GB'));
  await expect.poll(availability).toMatchObject({total:2,free:1,occupiedAccounts:[100]});
  assert.ok(openWindows.has('retained-window'));
  const expiredOrphan = randomUUID();
  openWindows.add('expired-orphan');
  await reserveNetworkPair(db,'GB',102,'expired-orphan',expiredOrphan,false);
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
  assert.deepEqual(await availability(),{total:2,free:1,occupiedAccounts:[100]});
  holdRetainedProcess = false;
  await expect.poll(availability,{timeout:10_000}).toMatchObject({total:2,free:2,occupiedAccounts:[]});
  assert.equal(openWindows.size,0);
  evidence('Application restart reconciles closed windows and preserves a live lease until retention expires');
} finally {
  await app?.close();
  api.close();
  await db?.end();
  if (created) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end();
}
