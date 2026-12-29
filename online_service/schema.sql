-- Run as a migration owner, never through the public SQL endpoint.
CREATE TABLE IF NOT EXISTS online_auth_users (
  id UUID PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  disabled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS online_auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES online_auth_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS online_auth_sessions_expiry ON online_auth_sessions(expires_at);

-- Shared Xinlan credentials are private to the auth role, never the business SQL transport.
CREATE TABLE IF NOT EXISTS online_auth_xinlan_profiles (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  uid_hash TEXT NOT NULL UNIQUE,
  secret_blob TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  health TEXT NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown','available','offline','authorization_error')),
  region TEXT NOT NULL CHECK (region IN ('mainland','hongkong')),
  client_timezone TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  last_checked_at TIMESTAMPTZ,
  failure_reason TEXT,
  used INTEGER,
  quota_limit INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS online_auth_xinlan_tasks (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES online_auth_users(id),
  request_id UUID NOT NULL,
  account_id BIGINT NOT NULL,
  country_code TEXT NOT NULL CHECK (country_code IN ('GB','IT')),
  profile_id UUID NOT NULL REFERENCES online_auth_xinlan_profiles(id),
  status TEXT NOT NULL CHECK (status IN ('ready','received','failed')),
  state_secret TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE(user_id,request_id)
);
CREATE INDEX IF NOT EXISTS online_auth_xinlan_tasks_expiry ON online_auth_xinlan_tasks(expires_at);
REVOKE ALL ON TABLE online_auth_xinlan_profiles, online_auth_xinlan_tasks FROM PUBLIC;
