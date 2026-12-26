import { readFile } from 'node:fs/promises';
import { RemotePool } from '../dist-electron/remote-db.js';

const passwordFile = process.env.AUTOVINTED_OPERATOR_PASSWORD_FILE;
if (!passwordFile) throw new Error('AUTOVINTED_OPERATOR_PASSWORD_FILE is required');
const password = (await readFile(passwordFile, 'utf8')).trim();
const db = new RemotePool(process.env.AUTOVINTED_ONLINE_API_URL ?? 'https://43.139.54.101:80/api/v1');
await db.login('operator', password);
try {
  const imports = await db.query('SELECT count(*) AS total FROM email_imports');
  const accounts = await db.query('SELECT count(*) AS total FROM email_accounts');
  const original = await db.query('SELECT source_contents FROM email_imports WHERE source_contents IS NOT NULL ORDER BY id LIMIT 1');
  if (Number(imports.rows[0]?.total) < 1 || Number(accounts.rows[0]?.total) < 1 ||
      !Buffer.isBuffer(original.rows[0]?.source_contents)) throw new Error('Online archive read-back failed');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(`UPDATE email_accounts SET enabled=enabled
      WHERE id=(SELECT min(id) FROM email_accounts) RETURNING id`);
    if (updated.rowCount !== 1) throw new Error('Online transaction write failed');
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  process.stdout.write(`online imports=${imports.rows[0].total} accounts=${accounts.rows[0].total} original_bytes=${original.rows[0].source_contents.length} transaction=passed\n`);
} finally { await db.end(); }
