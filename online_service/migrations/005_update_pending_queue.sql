BEGIN;
CREATE TABLE IF NOT EXISTS desktop_update_queues (
  device_id TEXT NOT NULL,
  country_code TEXT NOT NULL REFERENCES countries(code),
  checkpoint UUID NOT NULL,
  account_ids JSONB NOT NULL CHECK (jsonb_typeof(account_ids) = 'array'),
  PRIMARY KEY (device_id, country_code)
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
    GRANT SELECT, INSERT, UPDATE ON desktop_update_queues TO autovinted_api_business;
  END IF;
END $$;
COMMIT;
