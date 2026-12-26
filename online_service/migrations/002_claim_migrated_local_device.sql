-- One-time migration for the verified loopback-only source database copied
-- from this Windows installation. Pass its persistent UUID as -v device_id=UUID.
\if :{?device_id}
\else
\echo device_id is required
\quit 1
\endif
BEGIN;
UPDATE email_accounts SET bitbrowser_device_id=:'device_id'
  WHERE bitbrowser_window_id IS NOT NULL AND bitbrowser_device_id='legacy-local';
UPDATE desktop_network_windows SET device_id=:'device_id'
  WHERE device_id='legacy-local';
COMMIT;
