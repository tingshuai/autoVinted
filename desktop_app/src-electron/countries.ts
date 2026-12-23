import type { PoolClient } from 'pg';

export const workflowStages = {
  prepare: [
    'Check BitBrowser Local API',
    'Refresh IP in the background and verify the new address',
    'Verify SOCKS5 access to Vinted before opening the window',
    'Create and read back the account BitBrowser profile',
    'Open BitBrowser and connect its CDP session',
    'Read back BitBrowser window sequence',
    'Persist AD/phone number and BitBrowser window binding',
    'Load and verify the Vinted public homepage',
  ],
  registration: [
    'Connect to the stage-one window CDP session',
    'Open the Vinted sign-up entry',
    'Choose email registration',
    'Fill and verify the first mailbox email',
    'Inspect remaining required registration fields',
  ],
};

export async function migrateCountries(client: PoolClient, config: { refreshUrl: string; socks5: string }) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS desktop_migrations (version TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS countries (code TEXT PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO countries VALUES ('GB','英国') ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS country_config (
      country_code TEXT PRIMARY KEY REFERENCES countries(code),
      refresh_url TEXT NOT NULL, socks5 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS country_workflows (
      country_code TEXT REFERENCES countries(code),
      version INTEGER NOT NULL,
      stages JSONB NOT NULL,
      PRIMARY KEY (country_code, version)
    );
    CREATE TABLE IF NOT EXISTS country_workflow_runs (
      id BIGSERIAL PRIMARY KEY,
      country_code TEXT NOT NULL,
      version INTEGER NOT NULL,
      stage TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      status TEXT NOT NULL DEFAULT 'dispatched',
      FOREIGN KEY (country_code, version) REFERENCES country_workflows(country_code, version)
    );
  `);
  const migration = await client.query("INSERT INTO desktop_migrations VALUES ('country-v1') ON CONFLICT DO NOTHING RETURNING version");
  if (!migration.rowCount) return;
  await client.query(`
    ALTER TABLE email_imports ADD COLUMN country_code TEXT REFERENCES countries(code),
      ADD COLUMN source_contents BYTEA;
    UPDATE email_imports SET country_code='GB';
    ALTER TABLE email_imports ALTER COLUMN country_code SET NOT NULL, ADD UNIQUE(country_code,id);
    ALTER TABLE email_accounts ADD COLUMN country_code TEXT;
    UPDATE email_accounts SET country_code='GB';
    ALTER TABLE email_accounts ALTER COLUMN country_code SET NOT NULL,
      ADD FOREIGN KEY(country_code,import_id) REFERENCES email_imports(country_code,id) ON DELETE CASCADE;
    CREATE INDEX ON email_accounts(country_code, id);
  `);
  await client.query("INSERT INTO country_config VALUES ('GB',$1,$2)", [config.refreshUrl, config.socks5]);
  await client.query("INSERT INTO country_workflows VALUES ('GB',1,$1)", [JSON.stringify(workflowStages)]);
}
