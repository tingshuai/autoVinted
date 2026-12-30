-- Registration belongs to an attempt, never permanently to a desktop or route.
CREATE TABLE IF NOT EXISTS desktop_registration_tasks (
  id uuid PRIMARY KEY,
  country_code text NOT NULL REFERENCES countries(code),
  account_id bigint REFERENCES email_accounts(id) ON DELETE SET NULL,
  original_account_id bigint NOT NULL,
  route text NOT NULL CHECK (route IN ('bit','ios')),
  device_id text NOT NULL,
  owner_pid integer NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','finished')),
  outcome text,
  detail text,
  snapshot jsonb NOT NULL,
  result jsonb,
  recorder_ids jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS desktop_registration_one_running
  ON desktop_registration_tasks(country_code,account_id) WHERE status='running';
ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS registration_task_id uuid REFERENCES desktop_registration_tasks(id);

CREATE TABLE IF NOT EXISTS desktop_retired_windows (
  id bigserial PRIMARY KEY,
  country_code text NOT NULL,
  account_id bigint NOT NULL,
  device_id text NOT NULL,
  window_id text NOT NULL,
  delete_profile boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done')),
  detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  cleaned_at timestamptz,
  UNIQUE(device_id,window_id)
);
-- Retired leases continue reserving their network, but no longer reserve an account.
ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS retired boolean NOT NULL DEFAULT false;
ALTER TABLE desktop_network_windows DROP CONSTRAINT IF EXISTS desktop_network_windows_country_code_account_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS desktop_network_current_account
  ON desktop_network_windows(country_code,account_id) WHERE NOT retired;

CREATE OR REPLACE FUNCTION desktop_guard_account_route() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task desktop_registration_tasks;
BEGIN
  IF TG_OP='UPDATE' THEN
    -- New clients set a transaction-local task context. Old clients cannot
    -- overwrite even a finished task's projection with delayed worker output.
    IF NEW.registration_task_id IS NOT NULL AND
      (NEW.fields IS DISTINCT FROM OLD.fields OR
       NEW.registration_route IS DISTINCT FROM OLD.registration_route OR
       NEW.bitbrowser_window_id IS DISTINCT FROM OLD.bitbrowser_window_id OR
       NEW.bitbrowser_device_id IS DISTINCT FROM OLD.bitbrowser_device_id OR
       NEW.ios_device_udid IS DISTINCT FROM OLD.ios_device_udid OR
       NEW.registration_network_pair_key IS DISTINCT FROM OLD.registration_network_pair_key OR
       NEW.registration_task_id IS DISTINCT FROM OLD.registration_task_id) THEN
      IF current_setting('autovinted.registration_task',true) IS DISTINCT FROM NEW.registration_task_id::text THEN
        RAISE EXCEPTION '账号任务已变化，拒绝旧任务写回；请更新客户端';
      END IF;
      SELECT * INTO task FROM desktop_registration_tasks WHERE id=NEW.registration_task_id;
      IF task.account_id IS DISTINCT FROM NEW.id OR task.country_code IS DISTINCT FROM NEW.country_code
        OR task.route IS DISTINCT FROM NEW.registration_route THEN
        RAISE EXCEPTION '注册任务与账号或路线不匹配';
      END IF;
    ELSIF OLD.registration_task_id IS NOT NULL AND NEW.registration_task_id IS NULL THEN
      RAISE EXCEPTION '不能清除当前注册任务';
    END IF;
    IF OLD.fields->'registration_confirmed'->>'value'='true' AND
       COALESCE(NEW.fields->'registration_confirmed'->>'value','false')<>'true' THEN
      RAISE EXCEPTION '不能清除已确认的注册事实';
    END IF;
  END IF;
  IF NEW.ios_device_udid IS NOT NULL AND NEW.registration_route IS DISTINCT FROM 'ios' THEN
    RAISE EXCEPTION 'iOS 设备只能用于 iOS 路线';
  END IF;
  IF NEW.registration_route='ios' AND (NEW.bitbrowser_window_id IS NOT NULL OR NEW.bitbrowser_device_id IS NOT NULL) THEN
    RAISE EXCEPTION 'iOS 任务不能使用比特窗口';
  END IF;
  RETURN NEW;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
    GRANT SELECT,INSERT,UPDATE ON desktop_registration_tasks,desktop_retired_windows TO autovinted_api_business;
    GRANT USAGE,SELECT ON SEQUENCE desktop_retired_windows_id_seq TO autovinted_api_business;
  END IF;
END $$;
