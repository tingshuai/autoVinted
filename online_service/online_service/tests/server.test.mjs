import test from 'node:test';
import assert from 'node:assert/strict';
import { createOnlineService } from '../src/server.mjs';
import { hashPassword } from '../src/security.mjs';

test('authenticated SQL transport protects access, keeps connection identity and revokes sessions', async () => {
  const password = 'operator secret password';
  const stored = hashPassword(password);
  const sessions = new Map();
  const queryCalls = [];
  const released = [];
  const authPool = {
    async query(sql, values = []) {
      if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (sql.includes('FROM online_auth_users WHERE')) return { rows: [{ id: 'user-id', password_salt: stored.salt, password_hash: stored.hash, disabled: false }] };
      if (sql.includes('INSERT INTO online_auth_sessions')) {
        sessions.set(values[0], { user_id: values[1] }); return { rowCount: 1 };
      }
      if (sql.includes('FROM online_auth_sessions s JOIN')) {
        return { rows: sessions.has(values[0]) ? [{ user_id: 'user-id', username: 'operator' }] : [] };
      }
      if (sql.includes('UPDATE online_auth_sessions')) {
        if (!sessions.has(values[0])) return { rowCount: 0 };
        sessions.delete(values[0]); sessions.set(values[1], { user_id: 'user-id' });
        return { rowCount: 1 };
      }
      if (sql.includes('DELETE FROM online_auth_sessions WHERE token_hash')) {
        sessions.delete(values[0]); return { rowCount: 1 };
      }
      if (sql.includes('DELETE FROM online_auth_sessions WHERE expires_at')) return { rowCount: 0 };
      throw new Error('Unexpected auth query');
    },
    async end() {},
  };
  const businessPool = {
    async query(config) { queryCalls.push({ pool: true, config }); return { rows: [{ data: Buffer.from([1, 2]), time: new Date('2026-01-01T00:00:00.000Z') }], rowCount: 1 }; },
    async connect() {
      return {
        async query(config) { queryCalls.push({ pool: false, config }); return { rows: [{ count: '7' }], rowCount: 1 }; },
        release(destroy) { released.push(destroy); },
      };
    },
    async end() {},
  };
  const service = createOnlineService({ authPool, businessPool });
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${service.server.address().port}`;
  const call = async (method, route, body, token, tls = true) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...(tls ? { 'x-forwarded-proto': 'https' } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.equal((await call('POST', '/api/v1/sessions', { username: 'operator', password }, undefined, false)).status, 403);
    assert.equal((await call('POST', '/api/v1/sessions', { username: 'operator', password: 'wrong' })).status, 401);
    const login = await call('POST', '/api/v1/sessions', { username: 'operator', password });
    assert.equal(login.status, 200);
    const token = login.body.token;
    assert.equal((await call('POST', '/api/v1/sql/query', { sql: 'SELECT 1' })).status, 401);
    assert.equal((await call('POST', '/api/v1/sql/query', { sql: 'CREATE TABLE x(a int)' }, token)).status, 400);
    const direct = await call('POST', '/api/v1/sql/query', {
      sql: 'SELECT $1::bytea AS data', values: [{ __autovintedType: 'bytea', base64: 'AQI=' }],
    }, token);
    assert.equal(direct.status, 200);
    assert.deepEqual(direct.body, { rows: [{ data: { __autovintedType: 'bytea', base64: 'AQI=' }, time: { __autovintedType: 'date', value: '2026-01-01T00:00:00.000Z' } }], rowCount: 1 });
    assert.equal(queryCalls[0].config.queryMode, 'extended');
    assert.deepEqual(queryCalls[0].config.values[0], Buffer.from([1, 2]));
    const opened = await call('POST', '/api/v1/sql/connections', undefined, token);
    assert.equal(opened.status, 200);
    const connectionId = opened.body.connectionId;
    assert.equal((await call('POST', '/api/v1/sql/query', { sql: 'BEGIN', connectionId }, token)).status, 200);
    assert.equal(queryCalls[1].pool, false);
    assert.equal((await call('DELETE', `/api/v1/sql/connections/${connectionId}`, undefined, token)).status, 200);
    assert.deepEqual(released, [true]);
    assert.equal((await call('POST', '/api/v1/sql/query', { sql: 'COMMIT', connectionId }, token)).status, 404);
    const refreshed = await call('POST', '/api/v1/sessions/refresh', undefined, token);
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.body.token, token);
    assert.equal((await call('POST', '/api/v1/sql/query', { sql: 'SELECT 1' }, token)).status, 401);
    assert.equal((await call('DELETE', '/api/v1/sessions/current', undefined, refreshed.body.token)).status, 200);
    assert.equal((await call('POST', '/api/v1/sql/query', { sql: 'SELECT 1' }, refreshed.body.token)).status, 401);
  } finally {
    await service.close();
  }
});
