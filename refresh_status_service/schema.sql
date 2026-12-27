BEGIN;

DO $$
BEGIN
  IF to_regclass('public.email_accounts') IS NOT NULL
     OR to_regclass('public.desktop_network_refresh_results') IS NOT NULL THEN
    RAISE EXCEPTION 'Use a separate AutoVinted-iOS status database';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.ios_refresh_status (
    publisher TEXT PRIMARY KEY CHECK (publisher ~ '^[a-zA-Z0-9_-]{1,40}$'),
    revision BIGINT NOT NULL CHECK (revision > 0),
    links JSONB NOT NULL CHECK (jsonb_typeof(links) = 'array'),
    observed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

COMMIT;
