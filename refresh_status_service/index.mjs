import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import pg from 'pg';
import { createStatusHandler, verifyDatabase } from './server.mjs';

const database = process.env.AUTOVINTED_IOS_STATUS_DATABASE_URL;
const clientsFile = process.env.AUTOVINTED_IOS_STATUS_PUBLISHERS_FILE;
const port = Number(process.env.AUTOVINTED_IOS_STATUS_PORT ?? 17876);
if (!database || !clientsFile || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Configure the iOS status database, publisher file and loopback service port');
}
const clients = JSON.parse(await readFile(clientsFile, 'utf8'));
const pool = new pg.Pool({ connectionString: database, connectionTimeoutMillis: 5000, max: 8 });
try {
  await verifyDatabase(pool);
  const server = createServer(createStatusHandler({pool,clients}));
  server.requestTimeout = 10000;
  server.headersTimeout = 8000;
  server.listen(port, '127.0.0.1', () => console.log('AutoVinted-iOS refresh status listening on loopback'));
  function close() {
    server.close(async () => { await pool.end(); });
  }
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch (error) {
  await pool.end();
  throw error;
}
