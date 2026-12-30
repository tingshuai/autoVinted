export const attemptKeys = ['registration_submitted_at', 'registration_attempt', 'registration_password_attempt',
    'registration_rejected', 'registration_response_status', 'registration_response_path', 'registration_response_at',
    'registration_unregistered_confirmed', 'registration_cleanup_submission_at', 'registration_cleanup_state',
    'registration_cleanup_window_id', 'registration_cleanup_completed_at', 'registration_candidate_login_rejected',
    'registration_failure_kind', 'registration_failure_job_id', 'registration_review_job_id', 'email_code_requested_at'];
export const utcRetryRemark = (message) => `[${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC] ${message}`;
