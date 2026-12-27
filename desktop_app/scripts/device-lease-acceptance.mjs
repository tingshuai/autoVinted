import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { bindRegistrationNetwork, initializeNetworkConfig, networkPairKey, NoNetworkPair,
  reserveNetworkPair, saveNetworkPairs } from '../dist-electron/network-config.js';
import { claimAutoAppeal, initializeAutoAppeals, recoverAutoAppeals, scheduleAutoAppeal } from '../dist-electron/auto-appeal.js';
import { reconcileWindowLeases, windowOccupancy } from '../dist-electron/network-window-observation.js';

const connection = {
  host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45432), user: 'autovinted',
};
const name = `autovinted_device_lease_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const admin = new pg.Pool({ ...connection, database: 'postgres' });
const deviceA = randomUUID();
const deviceB = randomUUID();
const pairA = { refreshUrl: 'https://a.example.invalid/refresh', socks5: 'a.example.invalid:1080', intervalMinutes: 5 };
const pairB = { refreshUrl: 'https://b.example.invalid/refresh', socks5: 'b.example.invalid:1080', intervalMinutes: 5 };
let db;
let created = false;
try {
  await admin.query(`CREATE DATABASE ${name}`);
  created = true;
  db = new pg.Pool({ ...connection, database: name });
  await db.query(`CREATE TABLE countries(code TEXT PRIMARY KEY);
    INSERT INTO countries(code) VALUES('GB');
    CREATE TABLE country_config(country_code TEXT PRIMARY KEY,refresh_url TEXT NOT NULL,socks5 TEXT NOT NULL);
    CREATE TABLE email_accounts(id BIGINT PRIMARY KEY,country_code TEXT NOT NULL,bitbrowser_window_id TEXT);
    INSERT INTO email_accounts VALUES(1,'GB','same-window');
    CREATE TABLE desktop_network_windows(pair_key TEXT PRIMARY KEY,country_code TEXT NOT NULL REFERENCES countries(code),
      account_id BIGINT NOT NULL,window_id TEXT UNIQUE,run_token UUID NOT NULL,owner_pid INTEGER NOT NULL,
      keep_open BOOLEAN NOT NULL,UNIQUE(country_code,account_id))`);
  await db.query('INSERT INTO country_config VALUES($1,$2,$3)', ['GB', pairA.refreshUrl, pairA.socks5]);
  await db.query('INSERT INTO desktop_network_windows VALUES($1,$2,$3,$4,$5,0,true)',
    [networkPairKey(pairA), 'GB', 1, 'same-window', randomUUID()]);
  await initializeNetworkConfig(db);
  assert.equal((await db.query('SELECT bitbrowser_device_id FROM email_accounts WHERE id=1')).rows[0].bitbrowser_device_id,
    'legacy-local');
  assert.equal((await db.query('SELECT device_id FROM desktop_network_windows WHERE account_id=1')).rows[0].device_id,
    'legacy-local');
  await db.query('UPDATE email_accounts SET bitbrowser_device_id=$1 WHERE id=1', [deviceA]);
  await db.query('UPDATE desktop_network_windows SET device_id=$1 WHERE account_id=1', [deviceA]);
  const tokenA = randomUUID();
  await reserveNetworkPair(db, 'GB', 1, 'same-window', tokenA, true, undefined, undefined, deviceA);
  await assert.rejects(reserveNetworkPair(db, 'GB', 1, 'same-window', randomUUID(), true,
    undefined, undefined, deviceB), /另一台设备/);
  await assert.rejects(bindRegistrationNetwork(db, 'GB', 1, 'same-window', tokenA, deviceB), /停止提交/);
  await bindRegistrationNetwork(db, 'GB', 1, 'same-window', tokenA, deviceA);

  await db.query('INSERT INTO email_accounts(id,country_code,bitbrowser_window_id,bitbrowser_device_id) VALUES(2,$1,$2,$3)',
    ['GB', 'same-window', deviceB]);
  await assert.rejects(reserveNetworkPair(db, 'GB', 2, 'same-window', randomUUID(), false,
    undefined, undefined, deviceB), error => error instanceof NoNetworkPair);
  await saveNetworkPairs(db, 'GB', [pairA, pairB]);
  await reserveNetworkPair(db, 'GB', 2, 'same-window', randomUUID(), false, undefined, undefined, deviceB);
  const leases = (await db.query('SELECT pair_key,device_id,window_id FROM desktop_network_windows ORDER BY pair_key')).rows;
  assert.equal(leases.length, 2);
  assert.deepEqual(new Set(leases.map(row => row.device_id)), new Set([deviceA, deviceB]));
  assert.deepEqual(new Set(leases.map(row => row.window_id)), new Set(['same-window']));
  assert.equal((await db.query('SELECT registration_network_pair_key FROM email_accounts WHERE id=1')).rows[0]
    .registration_network_pair_key, networkPairKey(pairA));

  const leaseFor = async device => (await db.query('SELECT * FROM desktop_network_windows WHERE device_id=$1', [device])).rows[0];
  const observer = {
    deviceId: deviceA,
    deviceName: 'WINDOWS-A',
    active: () => false,
    otherOwnerRunning: () => false,
    windowRunning: async () => true,
    closeWindow: async () => { assert.fail('A retained or unverified window must stay open'); },
  };
  const results = { status: 'fixture', finishedAt: 42 };
  await db.query('INSERT INTO desktop_network_refresh_results VALUES($1,$2,$3)', ['GB', networkPairKey(pairA), results]);
  await reconcileWindowLeases(db, observer);
  const checked = await leaseFor(deviceA);
  const current = windowOccupancy(checked, checked.window_observation.reportedAt);
  assert.equal(current.state, 'in-use');
  assert.equal(current.deviceName, 'WINDOWS-A');
  assert.equal(current.windowId, 'same-window');
  assert.equal(checked.owner_pid, 0);
  assert.equal((await leaseFor(deviceB)).window_observation, null);
  assert.equal(windowOccupancy(checked, checked.window_observation.reportedAt + 30_000).state, 'pending-verification');

  await reconcileWindowLeases(db, { ...observer, windowRunning: async () => null });
  const uncertain = await leaseFor(deviceA);
  assert.equal(windowOccupancy(uncertain, uncertain.window_observation.reportedAt).state, 'pending-verification');
  assert.equal(uncertain.window_observation.lastCheckedAt, current.lastCheckedAt);
  await assert.rejects(reserveNetworkPair(db, 'GB', 1, 'same-window', randomUUID(), true,
    undefined, undefined, deviceB), /另一台设备/);

  const replacement = randomUUID();
  await reconcileWindowLeases(db, { ...observer, windowRunning: async () => {
    await reserveNetworkPair(db, 'GB', 1, 'same-window', replacement, true, undefined, undefined, deviceA);
    return false;
  } });
  const currentLease = await leaseFor(deviceA);
  assert.equal(currentLease.run_token, replacement);
  assert.equal(windowOccupancy(currentLease, Date.now()).lastCheckedAt, undefined);
  await reconcileWindowLeases(db, { ...observer, windowRunning: async () => false });
  assert.equal(await leaseFor(deviceA), undefined);
  assert.equal((await leaseFor(deviceB)).window_id, 'same-window');
  assert.equal((await db.query('SELECT bitbrowser_window_id FROM email_accounts WHERE id=1')).rows[0].bitbrowser_window_id, 'same-window');
  assert.deepEqual((await db.query('SELECT event FROM desktop_network_refresh_results')).rows[0].event, results);

  await db.query(`ALTER TABLE email_accounts ADD CONSTRAINT email_accounts_country_id UNIQUE(country_code,id);
    ALTER TABLE email_accounts ADD COLUMN fields JSONB NOT NULL DEFAULT '{"shop_status":{"value":"已封禁"}}'::jsonb`);
  await initializeAutoAppeals(db);
  await scheduleAutoAppeal(db, 'GB', 1, 'same-window', 'fixture');
  await scheduleAutoAppeal(db, 'GB', 2, 'same-window', 'fixture');
  const busy = { accounts: [], windows: [] };
  const ownJob = await claimAutoAppeal(db, busy, deviceA);
  assert.equal(String(ownJob?.account_id), '1');
  await recoverAutoAppeals(db, deviceB);
  assert.equal((await db.query('SELECT state FROM desktop_auto_appeals WHERE id=$1', [ownJob.id])).rows[0].state,
    'running');
  const otherJob = await claimAutoAppeal(db, busy, deviceB);
  assert.equal(String(otherJob?.account_id), '2');
  await recoverAutoAppeals(db, deviceA);
  assert.equal((await db.query('SELECT state FROM desktop_auto_appeals WHERE id=$1', [ownJob.id])).rows[0].state,
    'pending');
  assert.equal((await db.query('SELECT state FROM desktop_auto_appeals WHERE id=$1', [otherJob.id])).rows[0].state,
    'running');
  console.log('PASS: device isolation, global exclusivity, verified and stale observations, ambiguous window retention, late release guard, binding/history retention, and device-owned appeals');
} finally {
  await db?.end();
  if (created) {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  }
  await admin.end();
}
