SELECT a.id, a.fields->'shop_status'->>'value' AS status,
  a.fields ? 'appeal_attempt' AS has_attempt,
  md5(COALESCE(a.fields->'appeal_attempt','null'::jsonb)::text) AS attempt_digest
FROM email_accounts a WHERE a.id=167;
SELECT account_id,state,detection_count,last_error IS NOT NULL AS has_error
FROM desktop_auto_appeals WHERE account_id=167;
