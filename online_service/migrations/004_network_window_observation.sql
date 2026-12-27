BEGIN;

ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS window_observation JSONB;

COMMIT;
