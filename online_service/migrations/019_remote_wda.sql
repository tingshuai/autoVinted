CREATE TABLE IF NOT EXISTS online_auth_control_wda (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  device_id uuid NOT NULL REFERENCES online_auth_control_executors(device_id),
  udid text NOT NULL,
  action text NOT NULL CHECK (action IN ('install','recover')),
  cleanup_task_id uuid,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','finished','expired')),
  instance_id uuid,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  CHECK (action='install' OR cleanup_task_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS online_auth_control_wda_active
  ON online_auth_control_wda(udid) WHERE state IN ('queued','running');
CREATE INDEX IF NOT EXISTS online_auth_control_wda_executor
  ON online_auth_control_wda(device_id,created_at) WHERE state='queued';
REVOKE ALL ON TABLE online_auth_control_wda FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
    REVOKE ALL ON TABLE online_auth_control_wda FROM autovinted_api_business;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_auth') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE online_auth_control_wda TO autovinted_api_auth;
  END IF;
END $$;
