import pg from 'pg';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const url = process.env.ONLINE_MIGRATION_DATABASE_URL;
if (!url) throw new Error('ONLINE_MIGRATION_DATABASE_URL is required');
const schema = await fs.readFile(fileURLToPath(new URL('../schema.sql', import.meta.url)), 'utf8');
const client = new pg.Client({ connectionString: url, application_name: 'autovinted-online-migrate' });
await client.connect();
try {
  await client.query('BEGIN');
  await client.query(schema);
  await client.query('COMMIT');
  process.stdout.write('Online auth schema ready\n');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  await client.end();
}
