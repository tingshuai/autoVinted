-- Apply with the migration owner. MCP tokens are never desktop SQL sessions.
CREATE TABLE IF NOT EXISTS online_auth_mcp_requests (
  request_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  csrf_hash text NOT NULL,
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  resource text NOT NULL,
  scope text NOT NULL,
  client_state text NOT NULL,
  code_challenge text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS online_auth_mcp_codes (
  code_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  resource text NOT NULL,
  scope text NOT NULL,
  code_challenge text NOT NULL,
  family_id uuid NOT NULL,
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS online_auth_mcp_tokens (
  access_hash text PRIMARY KEY,
  refresh_hash text NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES online_auth_users(id),
  client_id text NOT NULL,
  resource text NOT NULL,
  scope text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS online_auth_mcp_tokens_family ON online_auth_mcp_tokens(family_id);
CREATE INDEX IF NOT EXISTS online_auth_mcp_requests_expiry ON online_auth_mcp_requests(expires_at);
REVOKE ALL ON TABLE online_auth_mcp_requests, online_auth_mcp_codes, online_auth_mcp_tokens FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_auth') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON online_auth_mcp_requests,online_auth_mcp_codes,online_auth_mcp_tokens TO autovinted_api_auth;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autovinted_api_business') THEN
    REVOKE ALL ON online_auth_mcp_requests,online_auth_mcp_codes,online_auth_mcp_tokens FROM autovinted_api_business;
  END IF;
END $$;
