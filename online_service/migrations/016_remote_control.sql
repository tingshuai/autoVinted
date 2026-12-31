-- Private remote-control state. Apply with the migration owner after 015.
-- The SQL transport business role must never read or mutate these tables.
CREATE TABLE IF NOT EXISTS online_auth_control_executors (
  device_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  name text NOT NULL,
  version text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  instance_id uuid NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS online_auth_control_plans (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  device_id uuid NOT NULL REFERENCES online_auth_control_executors(device_id),
  country_code text NOT NULL,
  route text NOT NULL CHECK(route IN ('bit','ios')),
  concurrency integer NOT NULL CHECK(concurrency BETWEEN 1 AND 16),
  account_ids jsonb NOT NULL,
  rejected jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS online_auth_control_batches (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL UNIQUE REFERENCES online_auth_control_plans(id),
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  device_id uuid NOT NULL REFERENCES online_auth_control_executors(device_id),
  country_code text NOT NULL,
  route text NOT NULL CHECK(route IN ('bit','ios')),
  concurrency integer NOT NULL CHECK(concurrency BETWEEN 1 AND 16),
  status text NOT NULL DEFAULT 'dispatching' CHECK(status IN ('dispatching','paused','cancelled','finished')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS online_auth_control_items (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES online_auth_control_batches(id),
  country_code text NOT NULL,
  account_id bigint NOT NULL,
  task_id uuid NOT NULL UNIQUE,
  position integer NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','running','interrupted','finished','rejected','cancelled')),
  claim_token uuid,
  claim_instance_id uuid,
  phase text NOT NULL DEFAULT 'dispatch',
  code text,
  claimed_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE(batch_id,account_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS online_auth_control_account_active ON online_auth_control_items(country_code,account_id)
  WHERE state IN ('pending','claimed','running','interrupted');
CREATE INDEX IF NOT EXISTS online_auth_control_items_batch ON online_auth_control_items(batch_id,position);
CREATE TABLE IF NOT EXISTS online_auth_control_gates (
  device_id uuid NOT NULL REFERENCES online_auth_control_executors(device_id),
  country_code text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('local','remote')),
  token uuid NOT NULL,
  instance_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(device_id,country_code)
);
CREATE TABLE IF NOT EXISTS online_auth_control_events (
  id uuid PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES online_auth_control_items(id),
  phase text NOT NULL,
  state text NOT NULL,
  code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS online_auth_control_events_item ON online_auth_control_events(item_id,created_at,id);
CREATE TABLE IF NOT EXISTS online_auth_control_audit (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  action text NOT NULL,
  target_id uuid,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
DO $$
DECLARE relation_name text;
BEGIN
  FOR relation_name IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'online_auth_control_%'
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',relation_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM autovinted_api_business',relation_name);
    END IF;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_auth') THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.%I TO autovinted_api_auth',relation_name);
    END IF;
  END LOOP;
END $$;
