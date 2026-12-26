import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeValues, encodeValue, queryConfig, validateSql } from '../src/protocol.mjs';
import { hashPassword, newToken, normalizeEmail, tokenHash, verifyPassword } from '../src/security.mjs';

test('password verification and token digest do not expose the password or token', () => {
  const password = 'a long private operator password';
  const stored = hashPassword(password);
  assert.equal(verifyPassword(password, stored.salt, stored.hash), true);
  assert.equal(verifyPassword('wrong password', stored.salt, stored.hash), false);
  assert.equal(verifyPassword(password, undefined, undefined), false);
  const token = newToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(tokenHash(token), token);
  assert.notEqual(tokenHash(token), tokenHash(newToken()));
});

test('SQL transport preserves bytea and forces extended single-statement protocol', () => {
  const bytes = Buffer.from([0, 1, 2, 255]);
  const encoded = encodeValue({ data: bytes, when: new Date('2026-01-01T00:00:00.000Z') });
  assert.deepEqual(encoded, { data: { __autovintedType: 'bytea', base64: 'AAEC/w==' }, when: { __autovintedType: 'date', value: '2026-01-01T00:00:00.000Z' } });
  const [decoded] = decodeValues([encoded.data]);
  assert.deepEqual(decoded, bytes);
  assert.deepEqual(queryConfig('SELECT $1::bytea AS data', [encoded.data]), {
    text: 'SELECT $1::bytea AS data', values: [bytes], queryMode: 'extended',
  });
  assert.throws(() => decodeValues([{ __autovintedType: 'bytea', base64: '!' }]));
});

test('SQL guard rejects migration and session-configuration commands', () => {
  for (const sql of ['CREATE TABLE x(a int)', 'ALTER ROLE x', 'SET statement_timeout=0', 'COPY x TO STDOUT', 'DO $$ BEGIN END $$', '', 'SELECT \0']) {
    assert.throws(() => validateSql(sql));
  }
  assert.equal(validateSql('BEGIN'), 'BEGIN');
  assert.equal(normalizeEmail(' A@Example.com ').key, 'a@example.com');
});
