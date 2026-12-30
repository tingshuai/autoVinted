-- Keep previous attempts separately so current recovery fields only describe
-- the current attempt. This migration does not modify existing accounts.
CREATE TABLE IF NOT EXISTS desktop_registration_attempt_history (
  id uuid PRIMARY KEY,
  country_code text NOT NULL REFERENCES countries(code),
  account_id bigint REFERENCES email_accounts(id) ON DELETE SET NULL,
  original_account_id bigint NOT NULL,
  registration_route text CHECK (registration_route IN ('bit','ios','review')),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
  archived_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS desktop_registration_attempt_history_account
  ON desktop_registration_attempt_history(country_code,account_id,archived_at);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
    GRANT SELECT,INSERT ON desktop_registration_attempt_history TO autovinted_api_business;
  END IF;
END $$;

-- A route can be reselected only after the previous attempt is known not to
-- have registered and its account, device and network resources are free.
CREATE OR REPLACE FUNCTION desktop_guard_account_route() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  unregistered_cleanup boolean := false;
  safe_route_reselection boolean := false;
  safe_failed_detach boolean := false;
BEGIN
  IF TG_OP='UPDATE' THEN
    unregistered_cleanup := OLD.registration_route='bit' AND NEW.registration_route='bit'
      AND OLD.bitbrowser_window_id IS NOT NULL AND NEW.bitbrowser_window_id IS NULL
      AND NEW.bitbrowser_window_seq IS NULL AND NEW.bitbrowser_device_id IS NULL
      AND NEW.registration_network_pair_key IS NULL AND NEW.ios_device_udid IS NULL
      AND COALESCE(OLD.fields->'registration_confirmed'->>'value','false')<>'true'
      AND COALESCE(NEW.fields->'registration_confirmed'->>'value','false')<>'true'
      AND COALESCE(OLD.fields->'shop_status'->>'value','') IN ('未注册','未知','注册失败','session blocked')
      AND NULLIF(OLD.fields->'shop_name'->>'value','') IS NULL
      AND NULLIF(OLD.fields->'shop_password'->>'value','') IS NULL
      AND NULLIF(OLD.fields->'registration_date'->>'value','') IS NULL
      AND NEW.fields->'shop_status'->>'value'='未注册'
      AND OLD.fields->'registration_unregistered_confirmed'->>'value'='true'
      AND NEW.fields->'registration_unregistered_confirmed'->>'value'='true'
      AND OLD.fields->'registration_rejected'->>'value'='session-blocked-http-403'
      AND OLD.fields->'registration_response_status'->>'value'='403'
      AND OLD.fields->'registration_response_path'->>'value'='/web/api/auth/email-register'
      AND NULLIF(OLD.fields->'registration_submitted_at'->>'value','') IS NOT NULL
      AND OLD.fields->'registration_cleanup_submission_at'->>'value'=OLD.fields->'registration_submitted_at'->>'value'
      AND NEW.fields->'registration_cleanup_submission_at'->>'value'=OLD.fields->'registration_submitted_at'->>'value'
      AND NEW.fields->'registration_submitted_at'->>'value'=OLD.fields->'registration_submitted_at'->>'value'
      AND NEW.fields->'registration_cleanup_state'->>'value'='deleted'
      AND NEW.fields->'registration_cleanup_window_id'->>'value'=OLD.bitbrowser_window_id;

    IF OLD.registration_route='bit' AND OLD.bitbrowser_window_id IS NOT NULL AND NEW.bitbrowser_window_id IS NULL THEN
      PERFORM pg_advisory_xact_lock(631292702);
      safe_failed_detach := NEW.registration_route IN ('bit','ios') AND NEW.bitbrowser_window_seq IS NULL
        AND NEW.bitbrowser_device_id IS NULL AND NEW.ios_device_udid IS NULL AND NEW.registration_network_pair_key IS NULL
        AND OLD.bitbrowser_device_id IS NOT NULL AND OLD.ios_device_udid IS NULL
        AND COALESCE(OLD.fields->'registration_confirmed'->>'value','false')<>'true'
        AND COALESCE(NEW.fields->'registration_confirmed'->>'value','false')<>'true'
        AND OLD.fields->'shop_status'->>'value'='注册失败'
        AND NULLIF(btrim(OLD.fields->'registration_date'->>'value'),'') IS NULL
        AND ((OLD.fields->'registration_failure_kind'->>'value'='pre-submission'
          AND NOT EXISTS (SELECT 1 FROM jsonb_each(OLD.fields) AS f(name,entry)
            WHERE name IN ('registration_submitted_at','registration_attempt','registration_password_attempt',
              'registration_rejected','registration_response_status','registration_response_path','registration_response_at',
              'registration_unregistered_confirmed','registration_cleanup_state','registration_review_job_id','email_code_requested_at')
              AND NULLIF(btrim(entry->>'value'),'') IS NOT NULL))
          OR (OLD.fields->'registration_failure_kind'->>'value'='form-rejected'
            AND OLD.fields->'registration_rejected'->>'value'='form-error'
            AND OLD.fields->'registration_response_status'->>'value' IN ('400','422')
            AND OLD.fields->'registration_response_path'->>'value'='/web/api/auth/email-register'
            AND NULLIF(OLD.fields->'registration_submitted_at'->>'value','') IS NOT NULL
            AND pg_input_is_valid(OLD.fields->'registration_submitted_at'->>'value','timestamp with time zone')))
        AND EXISTS (SELECT 1 FROM desktop_registration_attempt_history h
          WHERE h.country_code=OLD.country_code AND h.account_id=OLD.id AND h.registration_route='bit'
            AND h.snapshot->'previous_window_id'->>'value'=OLD.bitbrowser_window_id
            AND h.snapshot->'registration_submitted_at' IS NOT DISTINCT FROM OLD.fields->'registration_submitted_at')
        AND NOT EXISTS (SELECT 1 FROM desktop_network_windows n WHERE n.country_code=OLD.country_code AND n.account_id=OLD.id)
        AND NOT EXISTS (SELECT 1 FROM desktop_ios_jobs j WHERE j.country_code=OLD.country_code
          AND j.account_id=OLD.id AND (j.status='running' OR j.network_state<>'released'));
    END IF;

    IF OLD.registration_route IS DISTINCT FROM NEW.registration_route THEN
      PERFORM pg_advisory_xact_lock(631292702);
      safe_route_reselection := OLD.registration_route IN ('bit','ios','review') AND NEW.registration_route IN ('bit','ios')
        AND OLD.bitbrowser_window_id IS NULL AND OLD.bitbrowser_window_seq IS NULL AND OLD.bitbrowser_device_id IS NULL
        AND OLD.ios_device_udid IS NULL AND OLD.registration_network_pair_key IS NULL
        AND NEW.bitbrowser_window_id IS NULL AND NEW.bitbrowser_window_seq IS NULL AND NEW.bitbrowser_device_id IS NULL
        AND NEW.ios_device_udid IS NULL AND NEW.registration_network_pair_key IS NULL
        AND COALESCE(OLD.fields->'registration_confirmed'->>'value','false')<>'true'
        AND COALESCE(NEW.fields->'registration_confirmed'->>'value','false')<>'true'
        AND COALESCE(OLD.fields->'shop_status'->>'value','') IN ('未注册','注册失败')
        AND NULLIF(btrim(OLD.fields->'registration_date'->>'value'),'') IS NULL
        AND ((NOT EXISTS (SELECT 1 FROM jsonb_each(OLD.fields) AS f(name,entry)
          WHERE name IN ('registration_submitted_at','registration_attempt','registration_password_attempt',
            'registration_rejected','registration_response_status','registration_response_path',
            'registration_response_at','registration_unregistered_confirmed','registration_cleanup_state','registration_review_job_id','email_code_requested_at')
            AND NULLIF(btrim(entry->>'value'),'') IS NOT NULL)
          AND (OLD.fields->'shop_status'->>'value'='未注册' OR OLD.fields->'registration_failure_kind'->>'value'='pre-submission'))
          OR (OLD.fields->'registration_unregistered_confirmed'->>'value'='true'
            AND NULLIF(btrim(OLD.fields->'shop_name'->>'value'),'') IS NULL
            AND NULLIF(btrim(OLD.fields->'shop_password'->>'value'),'') IS NULL
            AND OLD.fields->'registration_rejected'->>'value'='session-blocked-http-403'
            AND OLD.fields->'registration_response_status'->>'value'='403'
            AND OLD.fields->'registration_response_path'->>'value'='/web/api/auth/email-register'
            AND NULLIF(OLD.fields->'registration_submitted_at'->>'value','') IS NOT NULL
            AND pg_input_is_valid(OLD.fields->'registration_submitted_at'->>'value','timestamp with time zone')
            AND OLD.fields->'registration_cleanup_submission_at'->>'value'=OLD.fields->'registration_submitted_at'->>'value'
            AND OLD.fields->'registration_cleanup_state'->>'value'='deleted')
          OR (OLD.fields->'shop_status'->>'value'='注册失败'
            AND OLD.fields->'registration_failure_kind'->>'value'='form-rejected'
            AND OLD.fields->'registration_rejected'->>'value'='form-error'
            AND OLD.fields->'registration_response_status'->>'value' IN ('400','422')
            AND OLD.fields->'registration_response_path'->>'value'='/web/api/auth/email-register'
            AND NULLIF(OLD.fields->'registration_submitted_at'->>'value','') IS NOT NULL
            AND pg_input_is_valid(OLD.fields->'registration_submitted_at'->>'value','timestamp with time zone')))
        AND NOT EXISTS (SELECT 1 FROM desktop_network_windows n
          WHERE n.country_code=OLD.country_code AND n.account_id=OLD.id)
        AND NOT EXISTS (SELECT 1 FROM desktop_ios_jobs j WHERE j.country_code=OLD.country_code
          AND j.account_id=OLD.id AND (j.status='running' OR j.network_state<>'released'));
      IF OLD.registration_route IS NOT NULL AND NOT COALESCE(safe_route_reselection,false)
        AND NOT COALESCE(safe_failed_detach,false) THEN
        RAISE EXCEPTION '账号路线或旧任务状态未确认，不能更改注册路线';
      END IF;
    END IF;
    IF OLD.ios_device_udid IS NOT NULL AND OLD.ios_device_udid IS DISTINCT FROM NEW.ios_device_udid THEN
      RAISE EXCEPTION '不能覆盖已绑定的 iOS 设备';
    END IF;
    IF OLD.registration_route='bit' AND OLD.bitbrowser_window_id IS NOT NULL
      AND OLD.bitbrowser_window_id IS DISTINCT FROM NEW.bitbrowser_window_id AND NOT COALESCE(unregistered_cleanup,false)
      AND NOT COALESCE(safe_failed_detach,false) THEN
      RAISE EXCEPTION '不能覆盖已绑定的比特窗口';
    END IF;
  END IF;
  IF NEW.registration_route IS NULL THEN
    IF NULLIF(btrim(NEW.bitbrowser_window_id),'') IS NOT NULL THEN
      NEW.registration_route:='bit';
    ELSIF NEW.bitbrowser_window_id IS NOT NULL OR NEW.bitbrowser_device_id IS NOT NULL
      OR NEW.bitbrowser_window_seq IS NOT NULL OR NEW.registration_network_pair_key IS NOT NULL
      OR NEW.fields->'registration_confirmed'->>'value'='true'
      OR COALESCE(NEW.fields->'shop_status'->>'value','') NOT IN ('未注册','注册失败')
      OR EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS f(name,entry)
        WHERE name IN ('registration_submitted_at','registration_attempt','registration_password_attempt','registration_date')
          AND NULLIF(btrim(entry->>'value'),'') IS NOT NULL) THEN
      NEW.registration_route:='review';
    END IF;
  END IF;
  IF NEW.ios_device_udid IS NOT NULL AND NEW.registration_route IS DISTINCT FROM 'ios' THEN
    RAISE EXCEPTION 'iOS 设备只能绑定到 iOS 路线';
  END IF;
  IF NEW.registration_route='ios' THEN
    IF NEW.bitbrowser_window_id IS NOT NULL OR NEW.bitbrowser_device_id IS NOT NULL OR NEW.bitbrowser_window_seq IS NOT NULL THEN
      RAISE EXCEPTION 'iOS 账号不能绑定比特窗口';
    END IF;
    IF TG_OP='INSERT' OR OLD.registration_route IS DISTINCT FROM 'ios' THEN
      IF EXISTS (SELECT 1 FROM desktop_network_windows WHERE country_code=NEW.country_code AND account_id=NEW.id) THEN
        RAISE EXCEPTION '该账号已有比特任务占用';
      END IF;
    END IF;
  END IF;
  IF TG_OP='UPDATE' AND NEW.registration_route='review'
    AND (NEW.bitbrowser_window_id IS DISTINCT FROM OLD.bitbrowser_window_id OR NEW.bitbrowser_device_id IS DISTINCT FROM OLD.bitbrowser_device_id) THEN
    RAISE EXCEPTION '历史账号路线待核实，不能绑定窗口';
  END IF;
  RETURN NEW;
END;
$$;
