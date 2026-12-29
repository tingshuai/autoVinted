-- Run as a database owner after creating two LOGIN roles with separate strong
-- passwords: autovinted_api_auth and autovinted_api_business. Re-run after
-- adding business tables. Change role names here if deployment uses others.
GRANT CONNECT ON DATABASE autovinted TO autovinted_api_auth, autovinted_api_business;
GRANT USAGE ON SCHEMA public TO autovinted_api_auth, autovinted_api_business;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM autovinted_api_auth, autovinted_api_business;
REVOKE ALL ON TABLE online_auth_users, online_auth_sessions FROM PUBLIC, autovinted_api_business;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE online_auth_users, online_auth_sessions TO autovinted_api_auth;

DO $$
DECLARE relation_name TEXT;
BEGIN
  FOR relation_name IN SELECT tablename FROM pg_tables
    WHERE schemaname='public' AND tablename NOT LIKE 'online_auth_%'
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO autovinted_api_business', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM autovinted_api_auth', relation_name);
  END LOOP;
  FOR relation_name IN SELECT tablename FROM pg_tables
    WHERE schemaname='public' AND tablename LIKE 'online_auth_%'
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO autovinted_api_auth', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, autovinted_api_business', relation_name);
  END LOOP;
  FOR relation_name IN SELECT sequencename FROM pg_sequences WHERE schemaname='public'
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO autovinted_api_business', relation_name);
    EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM autovinted_api_auth', relation_name);
  END LOOP;
END $$;

ALTER ROLE autovinted_api_auth SET statement_timeout = '15s';
ALTER ROLE autovinted_api_business SET statement_timeout = '15s';
ALTER ROLE autovinted_api_business SET idle_in_transaction_session_timeout = '30min';
