-- This explicit refusal/cleanup exception never permits replacing a bound
-- profile or removing an accepted account's profile. Route isolation remains.
CREATE OR REPLACE FUNCTION desktop_guard_account_route() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE unregistered_cleanup boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    unregistered_cleanup := OLD.registration_route = 'bit' AND NEW.registration_route = 'bit'
      AND OLD.bitbrowser_window_id IS NOT NULL AND NEW.bitbrowser_window_id IS NULL
      AND NEW.bitbrowser_window_seq IS NULL AND NEW.bitbrowser_device_id IS NULL
      AND NEW.registration_network_pair_key IS NULL AND NEW.ios_device_udid IS NULL
      AND COALESCE(OLD.fields->'registration_confirmed'->>'value','false') <> 'true'
      AND COALESCE(NEW.fields->'registration_confirmed'->>'value','false') <> 'true'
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
    IF OLD.registration_route IS NOT NULL AND OLD.registration_route IS DISTINCT FROM NEW.registration_route THEN
      RAISE EXCEPTION '账号已归属其他路线或待核实，不能更改注册路线';
    END IF;
    IF OLD.ios_device_udid IS NOT NULL AND OLD.ios_device_udid IS DISTINCT FROM NEW.ios_device_udid THEN
      RAISE EXCEPTION '不能覆盖已绑定的 iOS 设备';
    END IF;
    IF OLD.registration_route='bit' AND OLD.bitbrowser_window_id IS NOT NULL
       AND OLD.bitbrowser_window_id IS DISTINCT FROM NEW.bitbrowser_window_id AND NOT COALESCE(unregistered_cleanup,false) THEN
      RAISE EXCEPTION '不能覆盖已绑定的比特窗口';
    END IF;
  END IF;
  IF NEW.registration_route IS NULL THEN
    IF NULLIF(btrim(NEW.bitbrowser_window_id),'') IS NOT NULL THEN
      NEW.registration_route := 'bit';
    ELSIF NEW.bitbrowser_window_id IS NOT NULL OR NEW.bitbrowser_device_id IS NOT NULL
       OR NEW.bitbrowser_window_seq IS NOT NULL OR NEW.registration_network_pair_key IS NOT NULL
       OR NEW.fields->'registration_confirmed'->>'value'='true'
       OR COALESCE(NEW.fields->'shop_status'->>'value','') NOT IN ('未注册','注册失败')
       OR EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS field(name,entry)
         WHERE name IN ('registration_submitted_at','registration_attempt','registration_password_attempt','shop_name','shop_password','registration_date')
           AND NULLIF(btrim(entry->>'value'),'') IS NOT NULL) THEN
      NEW.registration_route := 'review';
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
