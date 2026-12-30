import test from 'node:test';
import assert from 'node:assert/strict';
import { canAutomaticallyStartRegistration, classifyRegistrationRetry } from '../src-electron/registration-retry.ts';

const submission = '2026-12-29T16:47:50.801Z';
const refused = {
  shop_status: '未注册', registration_submitted_at: submission,
  registration_attempt: 'candidate', registration_password_attempt: 'candidate-password',
  registration_unregistered_confirmed: 'true', registration_rejected: 'session-blocked-http-403',
  registration_response_status: '403', registration_response_path: '/web/api/auth/email-register',
  registration_cleanup_submission_at: submission, registration_cleanup_state: 'deleted',
};

test('explicit refusal after cleanup can be retried; fresh accounts remain eligible', () => {
  assert.equal(classifyRegistrationRetry(refused), 'eligible');
  assert.equal(classifyRegistrationRetry({shop_status: '未注册'}), 'eligible');
  assert.equal(classifyRegistrationRetry({shop_status: '注册失败',registration_failure_kind:'pre-submission'}), 'eligible');
  assert.equal(classifyRegistrationRetry({shop_status:'未注册',shop_password:'saved-store-password'}),'eligible');
  assert.equal(canAutomaticallyStartRegistration({shop_status:'未注册',shop_password:'saved-store-password'}),false);
});

test('incomplete, stale or conflicting evidence does not permit another submission', () => {
  for (const change of [
    {registration_confirmed:'true'}, {shop_status:'待验证邮箱'}, {shop_name:'existing'},
    {registration_unregistered_confirmed:''}, {registration_rejected:''},
    {registration_response_status:'500'}, {registration_response_path:'/other'},
    {registration_cleanup_submission_at:'2026-12-29T16:48:00Z'},
    {registration_cleanup_state:'failed'}, {registration_submitted_at:'invalid'},
    {shop_status:'未知'},
  ]) assert.notEqual(classifyRegistrationRetry({...refused,...change}), 'eligible', JSON.stringify(change));
  assert.equal(classifyRegistrationRetry({shop_status:'未注册',registration_submitted_at:submission}), 'review');
  assert.equal(classifyRegistrationRetry({shop_status:'注册失败',registration_attempt:'candidate'}), 'review');
  assert.equal(classifyRegistrationRetry({shop_status:'注册失败'}), 'review');
  assert.equal(classifyRegistrationRetry({shop_status:'未注册',email_code_requested_at:submission}), 'review');
});

test('a proven registration form rejection is retryable, but a challenge or generic error is not', () => {
  const form={shop_status:'注册失败',registration_submitted_at:submission,registration_attempt:'candidate',
    registration_failure_kind:'form-rejected',registration_rejected:'form-error',registration_response_status:'422',
    registration_response_path:'/web/api/auth/email-register'};
  assert.equal(classifyRegistrationRetry(form),'eligible');
  for (const change of [{registration_failure_kind:''},{registration_response_status:'200'},
    {registration_response_path:'/another-path'},{registration_confirmed:'true'}])
    assert.notEqual(classifyRegistrationRetry({...form,...change}),'eligible');
  assert.equal(classifyRegistrationRetry({shop_status:'注册失败',registration_submitted_at:submission}),'review');
});

test('automatic discovery collects only untouched accounts, never a previously failed attempt',()=>{
  assert.equal(canAutomaticallyStartRegistration({shop_status:'未注册'}),true);
  assert.equal(canAutomaticallyStartRegistration(refused),false);
  assert.equal(canAutomaticallyStartRegistration({shop_status:'注册失败',registration_failure_kind:'pre-submission'}),false);
  assert.equal(canAutomaticallyStartRegistration({shop_status:'注册失败'}),false);
  assert.equal(canAutomaticallyStartRegistration({shop_status:'未注册',registration_retry_manual_only:'true'}),false);
  assert.equal(classifyRegistrationRetry({shop_status:'未注册',registration_retry_manual_only:'true'}),'eligible');
});
