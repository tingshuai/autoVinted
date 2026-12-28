-- Apply with the migration role in a transaction. The desktop business role uses DML only.
ALTER TABLE email_accounts
  ADD COLUMN IF NOT EXISTS registration_route text
    CHECK (registration_route IN ('bit', 'ios', 'review')),
  ADD COLUMN IF NOT EXISTS ios_device_udid text
    CHECK (ios_device_udid IS NULL OR ios_device_udid ~ '^([[:xdigit:]]{40}|[[:xdigit:]]{8}-[[:xdigit:]]{16})$');

-- Older bit clients write the dedicated window columns without specifying a route.
-- Apply the same rules to migration, legacy writes and inserts from current clients.
CREATE OR REPLACE FUNCTION desktop_guard_account_route() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.registration_route IS NOT NULL AND OLD.registration_route IS DISTINCT FROM NEW.registration_route THEN
      RAISE EXCEPTION '账号已归属其他路线或待核实，不能更改注册路线';
    END IF;
    IF OLD.ios_device_udid IS NOT NULL AND OLD.ios_device_udid IS DISTINCT FROM NEW.ios_device_udid THEN
      RAISE EXCEPTION '不能覆盖已绑定的 iOS 设备';
    END IF;
    IF OLD.registration_route = 'bit' AND OLD.bitbrowser_window_id IS NOT NULL
       AND OLD.bitbrowser_window_id IS DISTINCT FROM NEW.bitbrowser_window_id THEN
      RAISE EXCEPTION '不能覆盖已绑定的比特窗口';
    END IF;
  END IF;

  IF NEW.registration_route IS NULL THEN
    IF NULLIF(btrim(NEW.bitbrowser_window_id), '') IS NOT NULL THEN
      NEW.registration_route := 'bit';
    ELSIF NEW.bitbrowser_window_id IS NOT NULL OR NEW.bitbrowser_device_id IS NOT NULL
       OR NEW.bitbrowser_window_seq IS NOT NULL OR NEW.registration_network_pair_key IS NOT NULL
       OR NEW.fields->'registration_confirmed'->>'value' = 'true'
       OR COALESCE(NEW.fields->'shop_status'->>'value', '') NOT IN ('未注册', '注册失败')
       OR EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS field(name, entry)
                  WHERE name IN ('registration_submitted_at', 'registration_attempt', 'registration_password_attempt',
                                 'shop_name', 'shop_password', 'registration_date')
                    AND NULLIF(btrim(entry->>'value'), '') IS NOT NULL) THEN
      NEW.registration_route := 'review';
    END IF;
  END IF;

  IF NEW.ios_device_udid IS NOT NULL AND NEW.registration_route IS DISTINCT FROM 'ios' THEN
    RAISE EXCEPTION 'iOS 设备只能绑定到 iOS 路线';
  END IF;
  IF NEW.registration_route = 'ios' THEN
    IF NEW.bitbrowser_window_id IS NOT NULL OR NEW.bitbrowser_device_id IS NOT NULL
       OR NEW.bitbrowser_window_seq IS NOT NULL THEN
      RAISE EXCEPTION 'iOS 账号不能绑定比特窗口';
    END IF;
    IF TG_OP = 'INSERT' OR OLD.registration_route IS DISTINCT FROM 'ios' THEN
      IF EXISTS (SELECT 1 FROM desktop_network_windows
                 WHERE country_code = NEW.country_code AND account_id = NEW.id) THEN
        RAISE EXCEPTION '该账号已有比特任务占用';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.registration_route = 'review' AND
      (NEW.bitbrowser_window_id IS DISTINCT FROM OLD.bitbrowser_window_id OR
       NEW.bitbrowser_device_id IS DISTINCT FROM OLD.bitbrowser_device_id) THEN
    RAISE EXCEPTION '历史账号路线待核实，不能绑定窗口';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER desktop_account_route_guard
BEFORE INSERT OR UPDATE OF registration_route, ios_device_udid, bitbrowser_window_id,
  bitbrowser_window_seq, bitbrowser_device_id, fields ON email_accounts
FOR EACH ROW EXECUTE FUNCTION desktop_guard_account_route();

UPDATE email_accounts SET registration_route = NULL WHERE registration_route IS NULL;

-- Serialize even an older client's first BitBrowser lease against a simultaneous iOS claim.
-- Releasing an unbound window lease leaves the account free to choose a route again.
CREATE OR REPLACE FUNCTION desktop_guard_bit_reservation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE owner_route text;
BEGIN
  SELECT registration_route INTO STRICT owner_route FROM email_accounts
    WHERE country_code = NEW.country_code AND id = NEW.account_id FOR UPDATE;
  IF owner_route IN ('ios', 'review') THEN
    RAISE EXCEPTION '该账号的注册路线不允许比特任务占用';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER desktop_bit_route_guard
BEFORE INSERT OR UPDATE OF country_code, account_id ON desktop_network_windows
FOR EACH ROW EXECUTE FUNCTION desktop_guard_bit_reservation();
