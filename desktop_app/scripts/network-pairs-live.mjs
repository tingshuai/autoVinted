import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import pg from 'pg';
import { BitBrowserApi } from '../dist-electron/adapters.js';
import { closeAccountWindow } from '../dist-electron/window-cleanup.js';

const supplied = {
  refreshUrl: process.env.VINTED_PROBE_URL,
  socks5: process.env.VINTED_TEST_PROXY,
  intervalMinutes: 5,
};
assert.ok(supplied.refreshUrl && supplied.socks5, 'Live test pair must be provided in the environment');
const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329), user: 'autovinted' };
const admin = new pg.Pool({ ...connection, database: 'postgres' });
const production = new pg.Pool({ ...connection, database: 'autovinted' });
const api = new BitBrowserApi();
const tag = randomUUID().slice(0, 8);
const name = 'desktop_network_live_' + tag;
const profile = await mkdtemp(path.join('D:/CodexData/CodexDownloads/vinted-test-evidence', 'network-live-'));
const evidence = (action, details = {}) => console.log('EVIDENCE ' + JSON.stringify({action,country:'GB',...details}));
let db;
let app;
let created = false;
try {
  const { rows: [saved] } = await production.query("SELECT refresh_url AS \"refreshUrl\",socks5 FROM country_config WHERE country_code='GB'");
  assert.ok(saved.refreshUrl && saved.socks5, 'Existing UK pair is incomplete');
  const profiles = await api.list();
  assert.ok(profiles.some(profile => profile.name === 'VintedDesktop-Profile-001'), 'BitBrowser baseline profile missing');
  await admin.query(`CREATE DATABASE ${name}`);
  created = true;
  db = new pg.Pool({ ...connection, database: name });
  const { VINTED_PROBE_URL, VINTED_TEST_PROXY, ...childEnv } = process.env;
  app = await electron.launch({
    executablePath: electronPath, args: [`--user-data-dir=${profile}`, '.'],
    env: { ...childEnv, VINTED_DESKTOP_DATABASE: name, VINTED_DESKTOP_DB_PORT: String(connection.port), VITE_DEV_SERVER_URL: '' },
  });
  const page = await app.firstWindow();
  await page.evaluate(pairs => window.desktop.setNetworkPairs(pairs, 'GB'), [{...saved,intervalMinutes:5},supplied]);
  const { rows:[source] } = await db.query("INSERT INTO email_imports(filename,country_code) VALUES($1,'GB') RETURNING id", [`network-test-${tag}.txt`]);
  const rows = [];
  for (let i = 0; i < 2; i++) {
    const email = `desktop-fixture-${tag}-${i}@example.invalid`;
    const { rows:[account] } = await db.query(`INSERT INTO email_accounts(import_id,email,country_code,fields)
      VALUES($1,$2,'GB',$3) RETURNING id`, [source.id,email,JSON.stringify({shop_email:{value:email},shop_status:{value:'未注册'}})]);
    rows.push({row:Number(account.id)});
  }
  await page.evaluate(rows => window.desktop.start(rows,2,'GB'), rows);
  const deadline = Date.now() + 18 * 60_000;
  let simultaneous = false;
  let completed = false;
  const opened = new Set();
  while (Date.now() < deadline) {
    const { rows: leases } = await db.query('SELECT window_id,retain_until FROM desktop_network_windows ORDER BY account_id');
    const active = [];
    for (const lease of leases) {
      if (lease.window_id && await api.pids(lease.window_id)) {
        if (!opened.has(lease.window_id)) evidence('Observed one real window process', {window:lease.window_id});
        opened.add(lease.window_id);
        active.push(lease.window_id);
      }
    }
    if (active.length === 2 && !simultaneous) {
      simultaneous = true;
      evidence('Both BitBrowser window processes were alive under two distinct reserved pairs', {windowCount:2,windows:active});
    }
    const events = await page.evaluate(() => window.desktop.getCountryEvents('GB'));
    const queue = events.find(event => event.type === 'queue');
    if (queue?.status === 'completed' && !leases.length) {
      const terminals = events.filter(event => event.type === 'account').map(event => event.account.status);
      assert.ok(!terminals.includes('失败'), 'One or more live queue rows failed; inspect Recorder');
      completed = true;
      break;
    }
    await delay(2000);
  }
  assert.equal(opened.size, 2, 'Both independent live windows must be observed');
  assert.ok(simultaneous, 'Two-window overlap was not observed');
  assert.ok(completed, 'Queue did not finish by its deadline');
  for (const id of opened) assert.equal(await api.pids(id), null);
  evidence('The live queue completed and both opened windows were verified closed', {windowCount:opened.size});
} finally {
  await app?.close();
  if (db) {
    const { rows } = await db.query('SELECT window_id FROM desktop_network_windows WHERE window_id IS NOT NULL');
    for (const {window_id} of rows) await closeAccountWindow(api,window_id);
    await db.end();
  }
  await production.end();
  if (created) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end();
}
