-- Run after restoring the existing desktop business database.
-- Existing rows are marked legacy-local until their originating installation is verified.
BEGIN;
ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_device_id TEXT;
UPDATE email_accounts SET bitbrowser_device_id='legacy-local'
  WHERE bitbrowser_window_id IS NOT NULL AND bitbrowser_device_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS email_accounts_device_window_unique
  ON email_accounts(bitbrowser_device_id,bitbrowser_window_id)
  WHERE bitbrowser_device_id IS NOT NULL AND bitbrowser_window_id IS NOT NULL;

ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS device_id TEXT;
UPDATE desktop_network_windows SET device_id='legacy-local' WHERE device_id IS NULL;
ALTER TABLE desktop_network_windows ALTER COLUMN device_id SET NOT NULL;
ALTER TABLE desktop_network_windows DROP CONSTRAINT IF EXISTS desktop_network_windows_window_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS desktop_network_windows_device_window_unique
  ON desktop_network_windows(device_id,window_id) WHERE window_id IS NOT NULL;
COMMIT;
