import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareRegistrationAttempt, requireSchemaForRegistrationRetry } from '../dist-electron/registration-attempt.js';

test('a first attempt on its assigned or unassigned route does not query migration 012', async () => {
  const db = { query: () => assert.fail('unexpected schema check') };
  for (const route of ['bit', 'ios']) {
    for (const assigned of [route, null]) {
      await requireSchemaForRegistrationRetry(db, {
        fields: { shop_status: { value: '未注册' } }, registration_route: assigned,
      }, route);
    }
  }
});

test('restored manual retries and route changes stop before any write when 012 is missing', async () => {
  for (const account of [
    { registration_route: 'ios', fields: { shop_status: '未注册', registration_retry_manual_only: 'true' } },
    { registration_route: 'ios', fields: { shop_status: '注册失败', registration_failure_kind: 'pre-submission' } },
    { registration_route: 'bit', fields: { shop_status: '未注册' } },
  ]) {
    const queries = [];
    const db = { async query(sql) {
      queries.push(sql);
      if (sql.includes('FOR UPDATE')) return { rows: [account] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
      assert.match(sql, /has_table_privilege/);
      return { rows: [{ ready: null }] };
    } };
    await assert.rejects(prepareRegistrationAttempt(db, 'GB', 1, 'ios', true), /迁移 012/);
    assert.equal(queries.length, 3);
    assert.ok(queries.every(sql => sql.startsWith('SELECT')));
  }
});
