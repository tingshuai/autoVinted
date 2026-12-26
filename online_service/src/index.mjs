import pg from 'pg';
import { createOnlineService } from './server.mjs';

const authUrl = process.env.ONLINE_AUTH_DATABASE_URL;
const businessUrl = process.env.ONLINE_BUSINESS_DATABASE_URL;
if (!authUrl || !businessUrl || authUrl === businessUrl) {
  throw new Error('Distinct ONLINE_AUTH_DATABASE_URL and ONLINE_BUSINESS_DATABASE_URL are required');
}

const port = Number(process.env.ONLINE_SERVICE_PORT ?? 17875);
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid ONLINE_SERVICE_PORT');
const authPool = new pg.Pool({ connectionString: authUrl, max: 5,
  application_name: 'autovinted-online-auth', options: '-c statement_timeout=15000' });
const businessPool = new pg.Pool({ connectionString: businessUrl, max: 16,
  application_name: 'autovinted-online-business',
  options: '-c statement_timeout=15000 -c idle_in_transaction_session_timeout=1800000' });

async function assertRoles() {
  const auth = await authPool.query(`SELECT current_user AS name, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
    has_schema_privilege(current_user,'public','CREATE') AS can_create_public
    FROM pg_roles WHERE rolname=current_user`);
  const business = await businessPool.query(`SELECT current_user AS name, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
    EXISTS(SELECT 1 FROM pg_tables WHERE CASE WHEN schemaname='public' AND tablename LIKE 'online_auth_%'
      THEN has_table_privilege(current_user,format('public.%I',tablename),'SELECT') ELSE false END) AS can_read_auth,
    has_schema_privilege(current_user,'public','CREATE') AS can_create_public,
    to_regclass('email_accounts') AS accounts_table
    FROM pg_roles WHERE rolname=current_user`);
  const a = auth.rows[0];
  const b = business.rows[0];
  if (!a || !b || a.name === b.name ||
      [a,b].some(role => role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolbypassrls || role.can_create_public) ||
      b.can_read_auth || !b.accounts_table) {
    throw new Error('Database roles are not isolated or business schema is missing');
  }
  const forbidden = await authPool.query(`SELECT EXISTS(SELECT 1 FROM pg_tables
    WHERE CASE WHEN schemaname='public' AND tablename NOT LIKE 'online_auth_%'
      THEN has_table_privilege(current_user,format('public.%I',tablename),'SELECT') ELSE false END) AS can_read_business`);
  if (forbidden.rows[0]?.can_read_business) throw new Error('Auth role can read business data');
}

try { await assertRoles(); }
catch (error) {
  await Promise.allSettled([authPool.end(), businessPool.end()]);
  throw error;
}

const service = createOnlineService({ authPool, businessPool });
service.server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`AutoVinted online service listening on 127.0.0.1:${port}\n`);
});

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (stopping) return;
  stopping = true;
  void service.close().then(() => process.exit(0), () => process.exit(1));
});
