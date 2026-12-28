-- Apply with the migration role after 006. A job reserves one iPhone and one
-- existing network pair across desktop processes for its complete lifetime.
ALTER TABLE country_config ADD COLUMN IF NOT EXISTS ios_fixed_pair_key text;
CREATE TABLE IF NOT EXISTS desktop_ios_jobs (
  id uuid PRIMARY KEY,
  country_code text NOT NULL REFERENCES countries(code),
  account_id bigint REFERENCES email_accounts(id),
  udid text NOT NULL,
  pair_key text NOT NULL,
  action text NOT NULL CHECK (action IN ('environment.refresh','vinted.google_register')),
  status text NOT NULL CHECK (status IN ('running','passed','blocked','failed','interrupted')),
  phase text NOT NULL,
  recorder_runs jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  detail text,
  owner_device_id text NOT NULL,
  owner_instance_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS desktop_ios_active_device ON desktop_ios_jobs(lower(udid)) WHERE status='running';
CREATE UNIQUE INDEX IF NOT EXISTS desktop_ios_active_pair ON desktop_ios_jobs(pair_key) WHERE status='running';
CREATE UNIQUE INDEX IF NOT EXISTS desktop_ios_active_account ON desktop_ios_jobs(country_code,account_id)
  WHERE status='running' AND account_id IS NOT NULL;

-- Preserve why a supplied source row was intentionally left out of the active
-- account library. The source file and secret fields remain outside this log.
CREATE TABLE IF NOT EXISTS desktop_ios_import_exclusions (
  country_code text NOT NULL REFERENCES countries(code),
  email text NOT NULL,
  source_filename text NOT NULL,
  source_sha256 text NOT NULL,
  reason text NOT NULL,
  legacy_account_id bigint,
  legacy_recorder_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country_code,email,source_sha256)
);

CREATE OR REPLACE FUNCTION desktop_guard_ios_job() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_route text;
BEGIN
  IF NEW.status = 'running' THEN
    PERFORM pg_advisory_xact_lock(631292702);
    IF NEW.account_id IS NOT NULL THEN
      SELECT registration_route INTO STRICT owner_route FROM email_accounts
        WHERE country_code=NEW.country_code AND id=NEW.account_id FOR UPDATE;
      IF owner_route IS DISTINCT FROM 'ios' THEN RAISE EXCEPTION '该账号未绑定 iOS 路线'; END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM desktop_network_windows WHERE pair_key=NEW.pair_key) THEN
      RAISE EXCEPTION '该网络配置正由比特窗口占用';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER desktop_ios_job_guard
BEFORE INSERT OR UPDATE ON desktop_ios_jobs FOR EACH ROW EXECUTE FUNCTION desktop_guard_ios_job();

CREATE OR REPLACE FUNCTION desktop_guard_bit_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_route text;
BEGIN
  PERFORM pg_advisory_xact_lock(631292702);
  SELECT registration_route INTO STRICT owner_route FROM email_accounts
    WHERE country_code = NEW.country_code AND id = NEW.account_id FOR UPDATE;
  IF owner_route IN ('ios', 'review') THEN
    RAISE EXCEPTION '该账号的注册路线不允许比特任务占用';
  END IF;
  IF EXISTS (SELECT 1 FROM desktop_ios_jobs WHERE pair_key=NEW.pair_key AND status='running') THEN
    RAISE EXCEPTION '该网络配置正由 iOS 任务占用';
  END IF;
  RETURN NEW;
END;
$$;
