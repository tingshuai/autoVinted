import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingVerificationFromSettings } from '../dist-electron/verification-status.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';

test('pending verification follows email, missing phone, identity priority', () => {
  const email = "You haven't confirmed your email address. Confirm email.";
  const phone = 'Add your phone number for extra security';
  const identity = 'Verify your identity';
  assert.equal(pendingVerificationFromSettings(`${email}\n${phone}\n${identity}`).status, '待验证邮箱');
  assert.equal(pendingVerificationFromSettings(`${phone}\n${identity}`).status, '待验证手机号');
  assert.equal(pendingVerificationFromSettings('Phone number\nVerify').status, '待验证手机号');
  assert.equal(pendingVerificationFromSettings(identity).status, '待验证身份ID');
  assert.equal(pendingVerificationFromSettings('Email confirmed. Phone number verified. Identity verified.'), null);
  assert.equal(pendingVerificationFromSettings('Privacy policy. Identity protection. Help Centre.'), null);
});

test('pending verification states persist accepted credentials and username without becoming failures', () => {
  for (const status of ['待验证邮箱', '待验证手机号', '待验证身份ID']) {
    const patch = registrationFieldPatch({ status, remark: 'fixture', username: 'fixture', submitted: true, shopPassword: 'Fixture-123!' });
    assert.equal(patch.shop_status.value, status);
    assert.equal(patch.shop_name.value, 'fixture');
    assert.equal(patch.shop_password.value, 'Fixture-123!');
  }
});

test('an inconclusive protected-settings check appends a reason without changing status', () => {
  const patch = registrationFieldPatch({ status: '未知', preserveStatus: true, remark: '绑定邮箱未核实' });
  assert.equal(patch.shop_status, undefined);
  assert.match(patch.registration_remark.value, /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] 绑定邮箱未核实$/);
});
