import pg from 'pg';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { hashPassword, normalizeUsername } from '../src/security.mjs';

const [usernameInput, passwordFile] = process.argv.slice(2);
if (!usernameInput || !passwordFile) throw new Error('Usage: npm run create-user -- USERNAME /protected/password-file');
const url = process.env.ONLINE_MIGRATION_DATABASE_URL;
if (!url) throw new Error('ONLINE_MIGRATION_DATABASE_URL is required');
const username = normalizeUsername(usernameInput);
const info = await fs.stat(passwordFile);
if (process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('Password file must be mode 0600');
const password = (await fs.readFile(passwordFile, 'utf8')).replace(/\r?\n$/, '');
const { salt, hash } = hashPassword(password);
const client = new pg.Client({ connectionString: url, application_name: 'autovinted-create-user' });
await client.connect();
try {
  await client.query('INSERT INTO online_auth_users(id,username,password_salt,password_hash) VALUES($1,$2,$3,$4)',
    [randomUUID(), username, salt, hash]);
  process.stdout.write(`Created online user ${username}\n`);
} finally {
  await client.end();
}
