import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { request as requestHttp } from 'node:http';
import { createServer } from 'node:https';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { createOnlineService } from '../../online_service/src/server.mjs';
import { hashPassword } from '../../online_service/src/security.mjs';
import { migrateCountries } from '../dist-electron/countries.js';
import { initializeNetworkConfig } from '../dist-electron/network-config.js';
import { initializeBanReviews } from '../dist-electron/ban-review.js';
import { initializeAutoAppeals } from '../dist-electron/auto-appeal.js';
import { initializeEmailImportIdentity } from '../dist-electron/email-import.js';

const [host, port, certPath, keyPath, clientManifest] = process.argv.slice(2);
assert.ok(host && port && certPath && keyPath && clientManifest,
  'Usage: node scripts/packaged-recorder-stage.mjs HOST PORT CERT KEY CLIENT_MANIFEST');
assert.ok(process.env.AUTOVINTED_RECORDER_FIXTURE_PGPORT, 'Set the isolated test PostgreSQL port explicitly');
const connection = { host: '127.0.0.1', port: Number(process.env.AUTOVINTED_RECORDER_FIXTURE_PGPORT), user: 'autovinted' };
const databaseName = 'autovinted_recorder_fixture_' + randomBytes(6).toString('hex');
const admin = new pg.Pool({ ...connection, database: 'postgres' });
await admin.query(`CREATE DATABASE ${databaseName}`);
const db = new pg.Pool({ ...connection, database: databaseName });
db.on('error', error => console.error('Fixture database connection:', error.code));
const users = [{ id: 801, email: 'record-one@example.invalid' }, { id: 802, email: 'record-two@example.invalid' }];
const username = 'recorder-fixture';
const password = randomBytes(24).toString('hex');
const fixtureKey = randomBytes(24).toString('hex');
const prefix = `/recorder-fixture/${fixtureKey}`;
let api, tls, gate, heldConnection;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function state() {
  const accounts = await db.query(`SELECT id, fields->'shop_status'->>'value' AS status,
    fields->'registration_confirmed'->>'value' AS registered, bitbrowser_window_id AS window
    FROM email_accounts ORDER BY id`);
  const activity = await db.query(`SELECT
    (SELECT count(*)::int FROM desktop_network_windows) AS leases,
    (SELECT count(*)::int FROM desktop_network_refresh_results) AS refreshes,
    (SELECT count(*)::int FROM country_workflow_runs) AS runs`);
  return { accounts: accounts.rows, ...activity.rows[0], heldAfterCommit: Boolean(gate?.heldAfterCommit) };
}

async function proxy(req, res, path) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) return send(res, 413, { error: 'Fixture request too large' });
    chunks.push(chunk);
  }
  const payload = Buffer.concat(chunks);
  const query = path === '/api/v1/sql/query' && payload.length ? JSON.parse(payload) : null;
  const upstream = requestHttp({ host: '127.0.0.1', port: api.server.address().port, path, method: req.method,
    headers: { ...req.headers, 'x-forwarded-proto': 'https' } }, result => {
    void (async () => {
      if (result.statusCode === 200 && query && gate) {
        if (query.sql.startsWith('UPDATE email_accounts SET fields = fields ||') && String(query.values?.[1]) === String(users[1].id)) {
          const fields = JSON.parse(query.values[0]);
          if (fields.shop_status?.value === '待验证手机号') heldConnection = query.connectionId;
        }
        if (heldConnection && query.connectionId === heldConnection && query.sql === 'COMMIT') {
          heldConnection = undefined;
          gate.heldAfterCommit = true;
          await Promise.race([gate.released, delay(8_000)]);
          gate = undefined;
        }
      }
      if (!res.destroyed) {
        res.writeHead(result.statusCode, result.headers);
        result.pipe(res);
      } else result.resume();
    })().catch(() => { if (!res.headersSent) send(res, 500, { error: 'Fixture probe failed' }); });
  });
  upstream.on('error', () => { if (!res.headersSent) send(res, 502, { error: 'Fixture database service unavailable' }); });
  upstream.end(payload.length ? payload : undefined);
}

try {
  await db.query(`CREATE TABLE email_imports(id BIGSERIAL PRIMARY KEY, filename TEXT NOT NULL,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), email_count INT NOT NULL);
    CREATE TABLE email_accounts(id BIGSERIAL PRIMARY KEY, import_id BIGINT NOT NULL REFERENCES email_imports(id),
      email TEXT NOT NULL, fields JSONB NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true,
      ip_refresh_url TEXT, bitbrowser_window_id TEXT, bitbrowser_window_seq TEXT,
      xinlan_imported BOOLEAN, xinlan_verified_group TEXT, xinlan_inventory_confirmed BOOLEAN, UNIQUE(import_id,email))`);
  const client = await db.connect();
  try { await migrateCountries(client, { refreshUrl: '', socks5: '', intervalMinutes: 1 }); }
  finally { client.release(); }
  await initializeNetworkConfig(db);
  await db.query(await readFile(new URL('../../online_service/migrations/004_network_window_observation.sql', import.meta.url), 'utf8'));
  await initializeBanReviews(db);
  await initializeAutoAppeals(db);
  await initializeEmailImportIdentity(db);
  await db.query(await readFile(new URL('../../online_service/schema.sql', import.meta.url), 'utf8'));
  const { salt, hash } = hashPassword(password);
  await db.query('INSERT INTO online_auth_users(id,username,password_salt,password_hash) VALUES($1,$2,$3,$4)',
    [randomUUID(), username, salt, hash]);
  await db.query("INSERT INTO email_imports(id,country_code,filename,email_count) VALUES(1,'GB','recorder-fixture.txt',2)");
  for (const { id, email } of users) {
    await db.query("INSERT INTO email_accounts(id,import_id,country_code,email,fields) VALUES($1,1,'GB',$2,$3)",
      [id, email, { shop_status: { value: '未注册' }, shop_email: { value: email } }]);
  }
  await db.query("SELECT setval('email_imports_id_seq',1), setval('email_accounts_id_seq',802)");
  const apiAuth = new pg.Pool({ ...connection, database: databaseName });
  const apiBusiness = new pg.Pool({ ...connection, database: databaseName });
  for (const pool of [apiAuth, apiBusiness]) pool.on('error', error => console.error('Fixture API database connection:', error.code));
  api = createOnlineService({ authPool: apiAuth, businessPool: apiBusiness });
  await new Promise(resolve => api.server.listen(0, '127.0.0.1', resolve));
  tls = createServer({ cert: await readFile(certPath), key: await readFile(keyPath) }, (req, res) => {
    const path = req.url.startsWith(prefix) ? req.url.slice(prefix.length) : '';
    void (async () => {
      const assets = {
        '/assets/runner.zip': join(dirname(clientManifest), 'runner.zip'),
        '/assets/fixture.json': clientManifest,
        '/assets/7za.exe': process.env.AUTOVINTED_RECORDER_FIXTURE_7ZA,
      };
      if (req.method === 'GET' && assets[path]) {
        const length = (await stat(assets[path])).size;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': length, 'Cache-Control': 'no-store' });
        createReadStream(assets[path]).pipe(res);
        return;
      }
      if (path.startsWith('/api/v1/')) return await proxy(req, res, path);
      if (req.method === 'GET' && path === '/state') return send(res, 200, await state());
      if (req.method === 'POST' && path === '/arm' && !gate) {
        const { promise, resolve } = Promise.withResolvers();
        gate = { released: promise, release: resolve, heldAfterCommit: false };
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && path === '/release' && gate?.heldAfterCommit) {
        gate.release();
        return send(res, 200, { ok: true });
      }
      send(res, 404, { error: 'Fixture route unavailable' });
    })().catch(() => { if (!res.headersSent) send(res, 500, { error: 'Fixture request failed' }); });
  });
  await new Promise((resolve, reject) => { tls.once('error', reject); tls.listen(Number(port), host, resolve); });
  await writeFile(clientManifest, JSON.stringify({ base: `https://${host}:${port}${prefix}`, username, password, users }), { flag: 'wx' });
  console.log('Disposable Recorder HTTPS stage ready');
  await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
} catch (error) {
  console.error('Cannot run disposable Recorder HTTPS stage:', error.message, error.code ?? '');
  process.exitCode = 1;
} finally {
  gate?.release();
  tls?.closeAllConnections();
  if (tls?.listening) await new Promise(resolve => tls.close(resolve));
  await api?.close();
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
}
