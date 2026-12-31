// Advisory plan classification matching the desktop's established evidence rules.
// The desktop must still call its authoritative registrationStartReason immediately
// before beginRegistrationTask; a plan never grants permission to submit.
const value = (fields, key) => {
  const field = fields?.[key];
  return String(typeof field === 'string' ? field : field?.value ?? '').trim();
};
const registered = new Set(['已注册','已封禁','正常','复查正常','已申诉','未核实','待验证邮箱','验证邮箱失败','待验证手机号','待验证身份ID','待验手机']);
export function registrationStartReason(account) {
  if (!account) return 'account_missing';
  if (!account.enabled) return 'account_disabled';
  if (account.registration_task_running) return 'account_running';
  const fields = account.fields ?? {}, status = value(fields,'shop_status');
  if (value(fields,'registration_confirmed') === 'true' || registered.has(status)) return 'already_registered';
  if (value(fields,'registration_date') || !['未注册','注册失败'].includes(status)) return 'submission_review_required';
  const submitted = value(fields,'registration_submitted_at');
  const attempted = ['registration_attempt','registration_password_attempt','registration_rejected','registration_response_status',
    'registration_response_path','registration_response_at','registration_unregistered_confirmed','registration_cleanup_state',
    'registration_review_job_id','email_code_requested_at'].some(key=>value(fields,key));
  if (!submitted && !attempted && (status === '未注册' || value(fields,'registration_failure_kind') === 'pre-submission')) return '';
  if (submitted && Number.isFinite(Date.parse(submitted)) && value(fields,'registration_response_path') === '/web/api/auth/email-register') {
    if (value(fields,'registration_unregistered_confirmed') === 'true' && value(fields,'registration_rejected') === 'session-blocked-http-403'
      && value(fields,'registration_response_status') === '403') return '';
    if (status === '注册失败' && value(fields,'registration_failure_kind') === 'form-rejected' && value(fields,'registration_rejected') === 'form-error'
      && ['400','422'].includes(value(fields,'registration_response_status'))) return '';
  }
  return 'submission_review_required';
}
