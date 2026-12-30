-- Older clients and historical imports can have unknown provenance.
ALTER TABLE email_imports ADD COLUMN IF NOT EXISTS import_device_id UUID;
