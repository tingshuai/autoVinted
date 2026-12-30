/** Classification for an explicit user-initiated registration retry.
 * Kept separate from dispatch until attempt history and route switching are
 * transactional across both routes. */
type Fields = Record<string, { value?: string | null } | string | null | undefined>;
const value = (fields: Fields, key: string) => {
  const field = fields[key];
  return (typeof field === 'string' ? field : field?.value ?? '').trim();
};

const registeredStatuses = new Set(['已注册', '已封禁', '正常', '复查正常', '已申诉', '未核实',
  '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID', '待验手机']);
const priorAttemptKeys = ['registration_submitted_at','registration_attempt','registration_password_attempt',
  'registration_rejected','registration_response_status','registration_response_path','registration_response_at',
  'registration_unregistered_confirmed','registration_cleanup_state','registration_failure_kind',
  'registration_review_job_id','registration_retry_manual_only','email_code_requested_at',
  'shop_name','shop_password','registration_date'];

/** Automatic discovery is only for genuinely untouched accounts. A completed
 * failure needs a fresh, explicit user selection. */
export function canAutomaticallyStartRegistration(fields:Fields = {}) {
  return value(fields,'shop_status')==='未注册' && classifyRegistrationRetry(fields)==='eligible' &&
    !priorAttemptKeys.some(key=>Boolean(value(fields,key)));
}

export function classifyRegistrationRetry(fields: Fields = {}): 'registered' | 'review' | 'eligible' {
  const status = value(fields, 'shop_status');
  if (value(fields, 'registration_confirmed') === 'true' || registeredStatuses.has(status)) return 'registered';
  if (value(fields,'registration_date')) return 'review';
  if (!['未注册', '注册失败'].includes(status)) return 'review';

  const submission = value(fields, 'registration_submitted_at');
  const hasAttempt = ['registration_attempt', 'registration_password_attempt', 'registration_rejected',
    'registration_response_status', 'registration_response_path', 'registration_response_at',
    'registration_unregistered_confirmed', 'registration_cleanup_state', 'registration_review_job_id', 'email_code_requested_at']
    .some(key => value(fields, key));
  if (!submission && !hasAttempt) {
    if (status === '未注册' || value(fields, 'registration_failure_kind') === 'pre-submission') return 'eligible';
    return 'review';
  }

  // This is the currently verified rejection: both pieces of evidence refer
  // to the same submission, and its window cleanup has completed.
  if (submission && Number.isFinite(Date.parse(submission))
      && !value(fields,'shop_name') && !value(fields,'shop_password')
      && value(fields, 'registration_unregistered_confirmed') === 'true'
      && value(fields, 'registration_rejected') === 'session-blocked-http-403'
      && value(fields, 'registration_response_status') === '403'
      && value(fields, 'registration_response_path') === '/web/api/auth/email-register'
      && value(fields, 'registration_cleanup_submission_at') === submission
      && value(fields, 'registration_cleanup_state') === 'deleted') return 'eligible';
  if (submission && Number.isFinite(Date.parse(submission)) && status === '注册失败'
      && value(fields, 'registration_failure_kind') === 'form-rejected'
      && value(fields, 'registration_rejected') === 'form-error'
      && ['400','422'].includes(value(fields, 'registration_response_status'))
      && value(fields, 'registration_response_path') === '/web/api/auth/email-register') return 'eligible';
  return 'review';
}
