import test from 'node:test';
import assert from 'node:assert/strict';
import { registrationEligibility, assertRegistrationEligible, migrateRegistrationFacts } from '../dist-electron/registration-eligibility.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { accountForRegistration } from '../dist-electron/shared.js';

test('confirmed registration survives subsequent and future status changes', () => {
  const accepted = registrationFieldPatch({ status: '待验证邮箱', submitted: true, remark: '' });
  assert.equal(accepted.registration_confirmed.value, 'true');
  for (const status of ['未知', '注册失败', '未注册', '将来增加的状态']) {
    const fields = { ...accepted, ...registrationFieldPatch({ status: '未知', remark: '' }), shop_status: { value: status } };
    assert.equal(registrationEligibility(fields), 'registered');
    assert.throws(() => assertRegistrationEligible(fields), /不得再次注册/);
  }
});

test('ambiguous submissions and historical evidence require review without inferring success', () => {
  for (const key of ['registration_submitted_at', 'registration_attempt', 'registration_password_attempt', 'shop_name', 'shop_password', 'registration_date']) {
    const fields = { shop_status: { value: '未注册' }, [key]: { value: 'historical-evidence' } };
    assert.equal(registrationEligibility(fields), 'review');
    assert.throws(() => accountForRegistration({ row: 1, windowId: 'bound' }, { id: 1, bitbrowser_window_id: 'bound', fields }), /先使用.*打开.*复核/);
  }
  assert.equal(registrationEligibility({ shop_status: '未知' }), 'review');
  assert.equal(registrationEligibility({ shop_status: 'session blocked' }), 'review');
  assert.throws(() => assertRegistrationEligible({ shop_status: 'session blocked' }), /先使用.*打开.*复核/);
  assert.equal(registrationEligibility({ shop_status: 'session blocked', registration_confirmed: 'true' }), 'registered');
  assert.equal(registrationEligibility({ shop_status: '新状态' }), 'review');
  assert.equal(registrationEligibility({}), 'review');
  const beforeSubmit = registrationFieldPatch({ status: '未知', remark: '', registrationSubmittedAt: new Date().toISOString() });
  assert.equal(beforeSubmit.registration_confirmed, undefined);
});

test('only clearly unregistered accounts without submission evidence are eligible', () => {
  for (const status of ['未注册', '注册失败']) {
    assert.equal(registrationEligibility({ shop_status: status }), 'eligible');
    assertRegistrationEligible({ shop_status: { value: status } });
  }
  for (const status of ['已注册', '已封禁', '正常', '已申诉', '未核实', '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID', '待验手机']) {
    assert.equal(registrationEligibility({ shop_status: status }), 'registered');
  }
});

test('empty imported registration columns are not evidence of a prior submission', () => {
  const fields = Object.fromEntries(['shop_name','shop_password','registration_date','registration_submitted_at','registration_attempt','registration_password_attempt'].map(key => [key, { label: key, value: null }]));
  fields.shop_status = { value: '未注册' };
  assert.equal(registrationEligibility(fields), 'eligible');
  fields.registration_submitted_at = { value: '2026-12-24T11:00:00.000Z' };
  assert.equal(registrationEligibility(fields), 'review');
});

test('historical migration persists registration facts by country, is idempotent and preserves unknown results', async () => {
  const rows = [
    { id: 1, country_code: 'GB', fields: { shop_status: { value: '待验证邮箱' } } },
    { id: 2, country_code: 'IT', fields: { shop_status: { value: '已封禁' } } },
    { id: 3, country_code: 'GB', fields: { shop_status: { value: '未知' }, registration_submitted_at: { value: 'timestamp' } } },
    { id: 4, country_code: 'GB', fields: { shop_status: { value: '未注册' } } },
  ];
  const writes = [];
  const db = { async query(sql, values) {
    if (sql.startsWith('SELECT')) return { rows };
    const row = rows.find(row => row.id === values[0] && row.country_code === values[1]);
    assert.ok(row);
    assert.match(sql, /country_code=\$2/);
    row.fields.registration_confirmed = { value: 'true' };
    writes.push(values);
    return { rowCount: 1 };
  } };
  await migrateRegistrationFacts(db);
  await migrateRegistrationFacts(db);
  assert.deepEqual(writes, [[1, 'GB'], [2, 'IT']]);
  assert.equal(registrationEligibility(rows[2].fields), 'review');
  assert.equal(registrationEligibility(rows[3].fields), 'eligible');
});
