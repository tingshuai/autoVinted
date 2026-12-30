import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRegistrationRetry } from '../src-electron/registration-retry.ts';

const submission = '2026-12-29T16:47:50.801Z';
const refused = {
  shop_status: '未注册', registration_submitted_at: submission,
  registration_attempt: 'candidate', registration_password_attempt: 'candidate-password',
  registration_unregistered_confirmed: 'true', registration_rejected: 'session-blocked-http-403',
  registration_response_status: '403', registration_response_path: '/web/api/auth/email-register',
  registration_cleanup_submission_at: submission, registration_cleanup_state: 'deleted',
};

test('explicit refusal can be retried independently of cleanup; fresh accounts remain eligible', () => {
  assert.equal(classifyRegistrationRetry(refused), 'eligible');
  assert.equal(classifyRegistrationRetry({shop_status: '未注册'}), 'eligible');
  assert.equal(classifyRegistrationRetry({shop_status: '注册失败',registration_failure_kind:'pre-submission'}), 'eligible');
  assert.equal(classifyRegistrationRetry({shop_status:'未注册',shop_password:'saved-store-password'}),'eligible');
});

test('incomplete, stale or conflicting evidence does not permit another submission', () => {
  for (const change of [
    {registration_confirmed:'true'}, {shop_status:'待验证邮箱'},
    {registration_unregistered_confirmed:''}, {registration_rejected:''},
    {registration_response_status:'500'}, {registration_response_path:'/other'},
 {registration_submitted_at:'invalid'},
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

test('confirmed refusal stays retryable while its old resource is awaiting cleanup',()=>{
 for(const state of ['pending','failed','deleted'])assert.equal(classifyRegistrationRetry({...refused,shop_name:'saved-name',registration_cleanup_state:state}),'eligible');
});
