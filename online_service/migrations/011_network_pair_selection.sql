-- A selection is shared by all desktops in one country. Existing pairs remain
-- selected until a user explicitly clears their checkbox.
CREATE TABLE IF NOT EXISTS desktop_network_pair_selection (
  country_code text NOT NULL REFERENCES countries(code),
  pair_id uuid NOT NULL,
  pair_key text,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country_code,pair_id)
);
CREATE INDEX IF NOT EXISTS desktop_network_pair_selection_key
  ON desktop_network_pair_selection(country_code,pair_key);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON desktop_network_pair_selection TO autovinted_api_business;
  END IF;
END $$;

UPDATE country_config c SET network_pairs=(
  SELECT jsonb_agg(p.value || jsonb_build_object('id',COALESCE(p.value->>'id',gen_random_uuid()::text)) ORDER BY p.ordinality)
  FROM jsonb_array_elements(c.network_pairs) WITH ORDINALITY AS p(value,ordinality)
) WHERE c.network_pairs IS NOT NULL AND EXISTS (
  SELECT 1 FROM jsonb_array_elements(c.network_pairs) AS p(value) WHERE p.value->>'id' IS NULL
);

-- The database also rejects allocations from older desktop builds that do
-- not know about the selection. Existing jobs may finish and release normally.
CREATE OR REPLACE FUNCTION desktop_guard_ios_job() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_route text;
BEGIN
  IF NEW.status='running' OR NEW.network_state<>'released' THEN
    PERFORM pg_advisory_xact_lock(631292702);
    IF TG_OP='INSERT' AND EXISTS (
      SELECT 1 FROM desktop_network_pair_selection s
      WHERE s.country_code=NEW.country_code AND s.pair_key=NEW.pair_key AND NOT s.enabled
    ) THEN RAISE EXCEPTION '该网络配置已取消勾选'; END IF;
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
  IF (TG_OP='INSERT' AND NEW.owner_pid<>0) OR
     (TG_OP='UPDATE' AND (NEW.run_token IS DISTINCT FROM OLD.run_token OR
                          NEW.pair_key IS DISTINCT FROM OLD.pair_key OR
                          NEW.account_id IS DISTINCT FROM OLD.account_id)) THEN
    IF EXISTS (SELECT 1 FROM desktop_network_pair_selection s
      WHERE s.country_code=NEW.country_code AND s.pair_key=NEW.pair_key AND NOT s.enabled) THEN
      RAISE EXCEPTION '该网络配置已取消勾选';
    END IF;
  END IF;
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

CREATE OR REPLACE TRIGGER desktop_bit_route_guard
BEFORE INSERT OR UPDATE OF country_code,account_id,pair_key,run_token ON desktop_network_windows
FOR EACH ROW EXECUTE FUNCTION desktop_guard_bit_reservation();
