-- Future online target schema; IDs remain TEXT so offline JSON bundles preserve identity.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  description TEXT NOT NULL
);
INSERT INTO schema_migrations(version, description)
VALUES (1, 'Initial flexible multi-platform test telemetry schema')
ON CONFLICT (version) DO NOTHING;

CREATE TABLE IF NOT EXISTS environments (
  id TEXT PRIMARY KEY, os_family TEXT NOT NULL, os_version TEXT,
  host_label TEXT, driver_name TEXT, driver_version TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, vendor TEXT, model TEXT,
  os_version TEXT, alias TEXT, fingerprint_hash TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, flow_name TEXT NOT NULL,
  flow_version TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','passed','failed','blocked','cancelled')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, ended_at TIMESTAMPTZ,
  environment_id TEXT REFERENCES environments(id), device_id TEXT REFERENCES devices(id),
  app_name TEXT, app_version TEXT, result_code TEXT, summary TEXT,
  labels_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE IF NOT EXISTS test_steps (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, action TEXT NOT NULL, target TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','passed','failed','skipped','blocked')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, ended_at TIMESTAMPTZ,
  duration_ms INTEGER, error_type TEXT, error_message TEXT,
  evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE(run_id, seq)
);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  step_id TEXT REFERENCES test_steps(id) ON DELETE SET NULL,
  kind TEXT NOT NULL, local_path TEXT, content_hash TEXT,
  redacted BOOLEAN NOT NULL DEFAULT TRUE,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS secret_refs (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, vault_name TEXT NOT NULL,
  vault_item_ref TEXT NOT NULL, purpose TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(provider, vault_name, vault_item_ref)
);
CREATE INDEX IF NOT EXISTS idx_runs_flow_started ON test_runs(flow_name, started_at);
CREATE INDEX IF NOT EXISTS idx_runs_status_started ON test_runs(status, started_at);
CREATE INDEX IF NOT EXISTS idx_steps_run_seq ON test_steps(run_id, seq);
CREATE INDEX IF NOT EXISTS idx_steps_error ON test_steps(error_type);
CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);
