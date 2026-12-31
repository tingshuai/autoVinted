-- Independent existing-account login does not start a registration attempt.
ALTER TABLE desktop_ios_jobs DROP CONSTRAINT IF EXISTS desktop_ios_jobs_action_check;
ALTER TABLE desktop_ios_jobs ADD CONSTRAINT desktop_ios_jobs_action_check
  CHECK (action IN ('environment.refresh','vinted.google_register','vinted.login'));
