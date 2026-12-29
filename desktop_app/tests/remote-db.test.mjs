import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemotePool } from '../dist-electron/remote-db.js';
import { decodeValues } from '../../online_service/src/protocol.mjs';

test('a rejected refresh after sleep clears the session and allows a new login', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let refreshCount = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/sessions')) return Response.json({ token: 'fixture-' + now,
      expiresAt: new Date(now + 15 * 60_000).toISOString() });
    if (path.endsWith('/sessions/refresh')) {
      refreshCount++;
      return Response.json({ error: 'Session expired or invalid' }, { status: 401 });
    }
    assert.ok(path.endsWith('/sql/query'));
    return Response.json({ rows: [{ ready: 1 }], rowCount: 1 });
  });
  const db = new RemotePool('https://example.test/api/v1');
  await db.login('fixture', 'fixture');
  now += 16 * 60_000;
  await assert.rejects(db.ping(), /expired/);
  assert.equal(refreshCount, 1);
  assert.equal(db.authenticated, false);
  await db.login('fixture', 'fixture');
  await db.ping();
  assert.equal(db.authenticated, true);
});

test('packaged transport rejects plaintext and preserves auth, bytea, transactions, and token refresh', async () => {
  assert.throws(() => new RemotePool('http://example.test/api/v1'), /HTTPS/);
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method: init.method, auth: init.headers.Authorization, body });
    if (path === '/api/v1/sessions') return Response.json({ token: 'first', expiresAt: new Date(Date.now() + 1000).toISOString() });
    if (path === '/api/v1/sessions/refresh') return Response.json({ token: 'second', expiresAt: new Date(Date.now() + 600000).toISOString() });
    if (path === '/api/v1/sql/connections') return Response.json({ connectionId: 'connection-1' });
    if (path === '/api/v1/sql/query') {
      decodeValues(body.values);
      return Response.json({ rows: [{
        bytes: { __autovintedType: 'bytea', base64: 'AQID' },
        ready_at: { __autovintedType: 'date', value: '2026-12-27T06:30:00.000Z' },
      }], rowCount: 1 });
    }
    if (path === '/api/v1/sql/connections/connection-1') return Response.json({ ok: true });
    throw new Error(`Unexpected ${path}`);
  };
  try {
    const db = new RemotePool('https://example.test/api/v1');
    await db.login('operator', 'private-password');
    const client = await db.connect();
    const result = await client.query('SELECT $1::bytea', [Buffer.from([4, 5])]);
    assert.deepEqual(result.rows[0].bytes, Buffer.from([1, 2, 3]));
    assert.equal(result.rowCount, 1);
    assert.equal(calls.filter(call => call.path === '/api/v1/sessions/refresh').length, 1);
    assert.equal(calls.at(-1).body.connectionId, 'connection-1');
    assert.equal(calls.at(-1).body.values[0].base64, 'BAU=');
    assert.equal(calls.at(-1).auth, 'Bearer second');
    const readyAt = new Date('2026-12-27T06:30:00.000Z');
    const saved = await client.query('SELECT $1::timestamptz AS ready_at', [readyAt]);
    assert.equal(calls.at(-1).body.values[0], readyAt.toISOString());
    assert.deepEqual(saved.rows[0].ready_at, readyAt);
    client.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(calls.some(call => call.path === '/api/v1/sql/connections/connection-1' && call.method === 'DELETE'));
    await db.end();
    assert.equal(db.authenticated, false);
  } finally { globalThis.fetch = originalFetch; }
});
