-- Run after 007/008. A finished iOS job retains its network lease until the
-- assigned phone has demonstrably disconnected. Do not infer release on exit.
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS network_state text NOT NULL DEFAULT 'released'
  CHECK (network_state IN ('held','releasing','blocked','released'));
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS network_snapshot jsonb;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS resource_keys text[] NOT NULL DEFAULT '{}';
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS retain_until timestamptz;
ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS resource_keys text[] NOT NULL DEFAULT '{}';
UPDATE desktop_ios_jobs SET network_state='held' WHERE status='running' AND network_state='released';
CREATE UNIQUE INDEX IF NOT EXISTS desktop_ios_leased_device ON desktop_ios_jobs(lower(udid))
  WHERE network_state<>'released';
CREATE UNIQUE INDEX IF NOT EXISTS desktop_ios_leased_pair ON desktop_ios_jobs(pair_key)
  WHERE network_state<>'released';

CREATE OR REPLACE FUNCTION desktop_guard_ios_job() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_route text;
BEGIN
  IF NEW.status='running' OR NEW.network_state<>'released' THEN
    PERFORM pg_advisory_xact_lock(631292702);
    IF NEW.status='running' AND NEW.account_id IS NOT NULL THEN
      SELECT registration_route INTO STRICT owner_route FROM email_accounts
        WHERE country_code=NEW.country_code AND id=NEW.account_id FOR UPDATE;
      IF owner_route IS DISTINCT FROM 'ios' THEN RAISE EXCEPTION '该账号未绑定 iOS 路线'; END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM desktop_network_windows w WHERE w.pair_key=NEW.pair_key
      OR w.resource_keys && NEW.resource_keys) THEN
      RAISE EXCEPTION '该网络配置正由比特窗口占用';
    END IF;
    IF EXISTS (SELECT 1 FROM desktop_ios_jobs j WHERE j.id<>NEW.id
      AND (j.status='running' OR j.network_state<>'released')
      AND (j.pair_key=NEW.pair_key OR j.resource_keys && NEW.resource_keys)) THEN
      RAISE EXCEPTION '该网络配置正由其他 iOS 设备占用';
    END IF;
  END IF;
  NEW.updated_at:=now(); RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION desktop_guard_bit_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_route text;
BEGIN
  PERFORM pg_advisory_xact_lock(631292702);
  SELECT registration_route INTO STRICT owner_route FROM email_accounts
    WHERE country_code=NEW.country_code AND id=NEW.account_id FOR UPDATE;
  IF owner_route IN ('ios','review') THEN RAISE EXCEPTION '该账号的注册路线不允许比特任务占用'; END IF;
  IF EXISTS (SELECT 1 FROM desktop_ios_jobs j
    WHERE (j.status='running' OR j.network_state<>'released')
    AND (j.pair_key=NEW.pair_key OR j.resource_keys && NEW.resource_keys)) THEN
    RAISE EXCEPTION '该网络配置正由 iOS 任务占用';
  END IF;
  IF EXISTS (SELECT 1 FROM desktop_network_windows w WHERE w.pair_key<>NEW.pair_key
    AND w.resource_keys && NEW.resource_keys) THEN
    RAISE EXCEPTION '同一刷新入口或代理已由其他比特窗口占用';
  END IF;
  RETURN NEW;
END;
$$;

-- Grants for existing desktop role follow the table's existing grants;
-- migrations introduce no client-side DDL permission or server credentials.
