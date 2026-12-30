-- Independent, fenced cleanup ownership; original registration ownership is retained.
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_token uuid;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_device_id text;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_instance_id text;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_lease_until timestamptz;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_next_retry_at timestamptz;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE desktop_ios_jobs ADD COLUMN IF NOT EXISTS cleanup_state text;

CREATE OR REPLACE FUNCTION desktop_fence_ios_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE token text := current_setting('autovinted.cleanup_token',true);
BEGIN
  IF OLD.cleanup_token IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    IF token IS DISTINCT FROM OLD.cleanup_token::text THEN
      IF NOT COALESCE((NEW.cleanup_token IS DISTINCT FROM OLD.cleanup_token
        AND token=NEW.cleanup_token::text AND OLD.status<>'running'
        AND OLD.network_state<>'released' AND OLD.cleanup_lease_until<=now()),false) THEN
        RAISE EXCEPTION 'iOS cleanup ownership changed; stale client write rejected';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS desktop_ios_cleanup_fence ON desktop_ios_jobs;
CREATE TRIGGER desktop_ios_cleanup_fence BEFORE UPDATE ON desktop_ios_jobs
FOR EACH ROW EXECUTE FUNCTION desktop_fence_ios_cleanup();
