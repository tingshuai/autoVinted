-- Compare these output hashes between the frozen local source and online target.
SET TIME ZONE 'UTC';
SELECT 'email_imports' AS name, count(*) AS rows,
  md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text) AS digest FROM email_imports t;
SELECT 'email_accounts' AS name, count(*) AS rows,
  md5(jsonb_agg(to_jsonb(t)-'bitbrowser_device_id' ORDER BY id)::text) AS digest FROM email_accounts t;
SELECT 'desktop_auto_appeals' AS name, count(*) AS rows,
  md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text) AS digest FROM desktop_auto_appeals t;
SELECT 'desktop_network_windows' AS name, count(*) AS rows,
  md5(jsonb_agg(to_jsonb(t)-'device_id' ORDER BY pair_key)::text) AS digest FROM desktop_network_windows t;
