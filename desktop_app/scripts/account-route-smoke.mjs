import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// Only the generated acceptance database receives fixtures and the migration.
const options = { host: '127.0.0.1', port: Number(process.env.AUTOVINTED_TEST_DB_PORT || 54329), user: 'autovinted' };
const database = 'bit_ios_route_' + randomUUID().replaceAll('-', '');
const admin = new pg.Client({ ...options, database: 'postgres' });
const pool = new pg.Pool({ ...options, database, max: 3, options: '-c statement_timeout=5000' });
const migration = await readFile(new URL('../../online_service/migrations/006_account_routes.sql', import.meta.url), 'utf8');
const firstDevice = '00008030-0000000000000001';
const otherDevice = '00008030-0000000000000002';
const bindIos = "UPDATE email_accounts SET registration_route='ios',ios_device_udid=$2 WHERE country_code='GB' AND id=$1";
const bindBit = "UPDATE email_accounts SET bitbrowser_window_id='window-1',bitbrowser_device_id='desktop-1' WHERE country_code='GB' AND id=$1";
const reserveBit = "INSERT INTO desktop_network_windows(country_code,account_id) VALUES ('GB',$1)";

async function race(first, firstArgs, second, secondArgs, expectedError) {
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query('BEGIN');
    await a.query(first, firstArgs);
    const pending = assert.rejects(b.query(second, secondArgs), expectedError);
    // Observe a real PostgreSQL lock wait before committing the winner.
    let waiting = false;
    for (let poll = 0; poll < 100 && !waiting; poll++) {
      const { rows } = await pool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [b.processID]);
      waiting = rows[0]?.wait_event_type === 'Lock';
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    await a.query('COMMIT');
    await pending;
    assert.ok(waiting, 'second connection was blocked by the first transaction');
  } finally {
    await a.query('ROLLBACK');
    a.release();
    b.release();
  }
}

await admin.connect();
let created = false;
try {
  await admin.query('CREATE DATABASE ' + database);
  created = true;
  await pool.query(`CREATE TABLE email_accounts(
    country_code text NOT NULL DEFAULT 'GB', id int PRIMARY KEY,
    fields jsonb DEFAULT '{"shop_status":{"value":"未注册"}}', registration_network_pair_key text,
    bitbrowser_window_id text, bitbrowser_window_seq text, bitbrowser_device_id text);
    CREATE TABLE desktop_network_windows(country_code text, account_id int, PRIMARY KEY(country_code, account_id));
    INSERT INTO email_accounts(id) SELECT generate_series(1,10);
    UPDATE email_accounts SET bitbrowser_window_id='legacy-window' WHERE id=1;
    UPDATE email_accounts SET fields=fields || '{"registration_submitted_at":{"value":"2026-01-01"}}' WHERE id=2;
    UPDATE email_accounts SET bitbrowser_window_seq='7' WHERE id=3;`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(migration);
    await client.query('COMMIT');
  } finally { client.release(); }
  const { rows } = await pool.query('SELECT registration_route FROM email_accounts WHERE id<=4 ORDER BY id');
  assert.deepEqual(rows.map(row => row.registration_route), ['bit', 'review', 'review', null]);
  const inserted = await pool.query(`INSERT INTO email_accounts(id,registration_route,ios_device_udid)
    VALUES (11,'ios',$1) RETURNING registration_route,ios_device_udid`, [firstDevice]);
  assert.equal(inserted.rows[0].ios_device_udid, firstDevice);
  assert.deepEqual((await pool.query("INSERT INTO email_accounts(id) VALUES (12) RETURNING registration_route")).rows,
    [{ registration_route: null }]);
  await assert.rejects(pool.query(bindIos, [1, firstDevice]), /路线/);
  await assert.rejects(pool.query(bindIos, [2, firstDevice]), /路线/);
  await assert.rejects(pool.query(bindBit, [3]), /待核实/);
  await assert.rejects(pool.query(bindIos, [4, 'invalid']), error => error.code === '23514');
  await pool.query(bindIos, [4, firstDevice]);
  await assert.rejects(pool.query(bindBit, [4]), /iOS/);
  await assert.rejects(pool.query(bindIos, [4, otherDevice]), /设备/);
  await pool.query(bindIos, [4, firstDevice]);
  const saved = await pool.query("SELECT registration_route,ios_device_udid FROM email_accounts WHERE id=4");
  assert.deepEqual(saved.rows[0], {registration_route:'ios', ios_device_udid:firstDevice});
  await race(bindIos, [5, firstDevice], reserveBit, [5], /比特任务/);
  await race(reserveBit, [6], bindIos, [6, firstDevice], /比特任务/);
  await race(bindBit, [7], bindIos, [7, firstDevice], /路线/);
  await pool.query("DELETE FROM desktop_network_windows WHERE account_id=6");
  await pool.query(bindIos, [6, firstDevice]);
  await assert.rejects(pool.query("UPDATE email_accounts SET bitbrowser_window_id=NULL WHERE id=7"), /比特窗口/);
  console.log('Passed: historical and ambiguous rows, immutable bindings, malformed UDID, idempotent replay, three two-connection races, unbound lease release.');
} finally {
  await pool.end();
  try { if (created) await admin.query('DROP DATABASE ' + database); }
  finally { await admin.end(); }
}
