BEGIN;

CREATE TABLE IF NOT EXISTS desktop_network_refresh_results (
  country_code TEXT NOT NULL REFERENCES countries(code),
  pair_key TEXT NOT NULL,
  event JSONB NOT NULL,
  PRIMARY KEY (country_code, pair_key)
);

COMMIT;
