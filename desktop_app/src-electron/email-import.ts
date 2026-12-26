import { setTimeout as delay } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import { fieldValue, registrationEligibility } from './registration-eligibility.js';
import { parseTxt, toStructuredAccount, type StructuredAccount } from './shared.js';

const importLock = 631292703;
const emailKey = (email: string) => email.trim().toLowerCase();

export async function withEmailImportLock<T>(database: Pool, operation: (client: PoolClient) => Promise<T>) {
  for (;;) {
    const client = await database.connect();
    let acquired = false;
    try {
      acquired = (await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [importLock])).rows[0].acquired;
      if (acquired) return await operation(client);
    } finally {
      try {
        if (acquired) await client.query('SELECT pg_advisory_unlock($1)', [importLock]);
        client.release();
      } catch (error) {
        client.release(error instanceof Error ? error : true);
      }
    }
    await delay(250);
  }
}

export function prepareEmailSource(country: string, input: string | ArrayBuffer) {
  const source = typeof input === 'string' ? Buffer.from(input) : Buffer.from(new Uint8Array(input));
  const text = source.toString('utf8');
  const parsed = parseTxt(text).rows.map(row => toStructuredAccount({ ...row.fields, country }));
  if (!parsed.length) {
    const addresses = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
    parsed.push(...addresses.map(email => toStructuredAccount({ shop_email: emailKey(email), country })));
  }
  const unique = new Map<string, StructuredAccount>();
  let repeated = 0;
  for (const account of parsed) {
    const key = emailKey(account.shop_email.value ?? '');
    if (!key) continue;
    if (unique.has(key)) repeated++;
    else unique.set(key, account);
  }
  if (!unique.size) throw new Error('文件中没有找到有效邮箱地址');
  return { source, unique, repeated };
}

export async function planEmailImport(client: PoolClient, country: string, source: ReturnType<typeof prepareEmailSource>) {
  const { rows: [batch] } = await client.query<{ id: string; filename: string; xinlan_sync_state: string }>(
    'SELECT id,filename,xinlan_sync_state FROM email_imports WHERE country_code=$1 AND sha256(source_contents)=sha256($2::bytea)',
    [country, source.source],
  );
  if (batch) {
    const { rows } = await client.query<{ fields: StructuredAccount; verified: boolean }>(`SELECT fields,
      xinlan_inventory_confirmed IS TRUE AND xinlan_verified_group IS NOT NULL AS verified
      FROM email_accounts WHERE country_code=$1 AND import_id=$2 ORDER BY id`, [country, batch.id]);
    const pending = batch.xinlan_sync_state === 'pending' || batch.xinlan_sync_state === 'legacy' && rows.some(row => !row.verified);
    const accounts = rows.map(row => row.fields);
    return { kind: pending && accounts.length ? 'resume' : batch.xinlan_sync_state === 'api-verified' && accounts.length ? 'desktop' : 'skip',
      batch, accounts, skipped: source.unique.size + source.repeated } as const;
  }
  const { rows } = await client.query<{ email: string }>(`SELECT desktop_email_key(email) AS email FROM email_accounts
    WHERE country_code=$1 AND desktop_email_key(email)=ANY($2::text[])`, [country, [...source.unique.keys()]]);
  const existing = new Set(rows.map(row => row.email));
  const accounts = [...source.unique].filter(([key]) => !existing.has(key)).map(([, account]) => account);
  return { kind: accounts.length ? 'new' : 'skip', batch: undefined, accounts, skipped: existing.size + source.repeated } as const;
}

export async function archiveNewEmails(client: PoolClient, country: string, filename: string, source: Buffer, accounts: StructuredAccount[]) {
  await client.query('BEGIN');
  try {
    const { rows: [batch] } = await client.query<{ id: string }>(`INSERT INTO email_imports
      (filename,email_count,country_code,source_contents,xinlan_sync_state) VALUES($1,$2,$3,$4,'pending') RETURNING id`,
      [filename, accounts.length, country, source]);
    await client.query(`INSERT INTO email_accounts(import_id,email,fields,country_code)
      SELECT $1,entry->'shop_email'->>'value',entry,$2 FROM jsonb_array_elements($3::jsonb) AS entry`,
      [batch.id, country, JSON.stringify(accounts)]);
    await client.query('COMMIT');
    return Number(batch.id);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      throw new Error('同一文件或邮箱已被另一笔导入保存，请重新选择文件核对结果');
    }
    throw error;
  }
}

// Runs inside the startup migration transaction. Preserve former rows and
// dependent reviews before they leave the operational account table.
export async function initializeEmailImportIdentity(client: PoolClient) {
  const normalization = await client.query("INSERT INTO desktop_migrations VALUES ('email-import-whitespace-v2') ON CONFLICT DO NOTHING RETURNING version");
  if (normalization.rowCount) {
    // Use the same leading and trailing whitespace characters as String.trim().
    await client.query(String.raw`
      CREATE FUNCTION desktop_email_key(address TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
        SELECT lower(btrim(address,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))
      $$;
    `);
  }
  const migration = await client.query("INSERT INTO desktop_migrations VALUES ('email-import-identity-v1') ON CONFLICT DO NOTHING RETURNING version");
  if (migration.rowCount) await archiveLegacyDuplicates(client);
  if (normalization.rowCount) await client.query(`
    DROP INDEX IF EXISTS email_accounts_country_email_unique;
    CREATE UNIQUE INDEX email_accounts_country_email_unique ON email_accounts(country_code,desktop_email_key(email));
  `);
}

async function archiveLegacyDuplicates(client: PoolClient) {
  await client.query(`
    ALTER TABLE email_imports ADD COLUMN xinlan_sync_state TEXT NOT NULL DEFAULT 'legacy'
      CHECK (xinlan_sync_state IN ('legacy','pending','api-verified','done'));
    CREATE TABLE desktop_duplicate_account_archive (
      account_id BIGINT PRIMARY KEY, country_code TEXT NOT NULL, retained_account_id BIGINT NOT NULL,
      original_record JSONB NOT NULL, ban_reviews JSONB NOT NULL, reason TEXT NOT NULL, archived_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE desktop_duplicate_import_archive (
      import_id BIGINT PRIMARY KEY, country_code TEXT NOT NULL, retained_import_id BIGINT NOT NULL,
      original_record JSONB NOT NULL, archived_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  const groups = (await client.query<{ ids: string[] }>(`SELECT array_agg(id ORDER BY id) AS ids FROM email_accounts
    GROUP BY country_code,desktop_email_key(email) HAVING count(*)>1`)).rows;
  for (const { ids } of groups) {
    const { rows } = await client.query<{
      id: string; country_code: string; fields: NonNullable<Parameters<typeof registrationEligibility>[0]>;
      bound: boolean; leased: boolean; has_appeal: boolean;
    }>(`SELECT a.id,a.country_code,a.fields, a.bitbrowser_window_id IS NOT NULL OR a.registration_network_pair_key IS NOT NULL AS bound,
      EXISTS(SELECT 1 FROM desktop_network_windows n WHERE (n.country_code,n.account_id)=(a.country_code,a.id)) AS leased,
      EXISTS(SELECT 1 FROM desktop_auto_appeals j WHERE (j.country_code,j.account_id)=(a.country_code,a.id))
        OR a.fields ? 'appeal_attempt' AS has_appeal
      FROM email_accounts a WHERE a.id=ANY($1::bigint[]) ORDER BY a.id FOR UPDATE`, [ids]);
    const rejected = (row: typeof rows[number]) => fieldValue(row.fields, 'registration_rejected') === 'email-already-registered';
    const hasSubmissionEvidence = (row: typeof rows[number]) =>
      ['registration_confirmed','registration_submitted_at','registration_attempt','registration_password_attempt','shop_name','shop_password']
        .some(key => fieldValue(row.fields,key));
    const untouched = (row: typeof rows[number]) => !row.bound && !row.leased && !row.has_appeal && !hasSubmissionEvidence(row);
    const actual = rows.filter(row => !rejected(row) && registrationEligibility(row.fields) === 'registered');
    const owner = actual.length === 1 ? actual[0] : actual.length === 0 && rows.every(untouched) ? rows[0] : undefined;
    const aliases = rows.filter(row => row !== owner);
    if (!owner || aliases.some(row => row.leased || row.has_appeal || fieldValue(row.fields,'shop_name') || fieldValue(row.fields,'shop_password')
      || (rejected(row) ? fieldValue(row.fields, 'shop_status') !== '未知' : !untouched(row)))) {
      throw new Error(`历史重复邮箱的账号 #${ids.join('、#')} 需要核实归属后才能完成迁移`);
    }
    for (const row of aliases) {
      await client.query(`INSERT INTO desktop_duplicate_account_archive(account_id,country_code,retained_account_id,original_record,ban_reviews,reason)
        SELECT a.id,a.country_code,$2,to_jsonb(a),
          COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM desktop_ban_reviews r WHERE (r.country_code,r.account_id)=(a.country_code,a.id)),'[]'::jsonb),
          $3 FROM email_accounts a WHERE a.id=$1`, [row.id,owner.id,
        rejected(row) ? '平台拒绝重复注册，原提交与窗口档案保留供审计' : '重复来源无注册提交及独立窗口']);
      await client.query('DELETE FROM email_accounts WHERE id=$1', [row.id]);
    }
  }
  await client.query(`UPDATE email_imports i SET email_count=(SELECT count(*) FROM email_accounts a WHERE a.import_id=i.id)
    WHERE EXISTS(SELECT 1 FROM desktop_duplicate_account_archive h WHERE (h.original_record->>'import_id')::bigint=i.id)`);
  const files = await client.query<{ ids: string[] }>(`SELECT array_agg(id ORDER BY email_count DESC,id) AS ids
    FROM email_imports WHERE source_contents IS NOT NULL GROUP BY country_code,source_contents HAVING count(*)>1`);
  for (const { ids: [owner, ...aliases] } of files.rows) {
    const archived = await client.query(`INSERT INTO desktop_duplicate_import_archive(import_id,country_code,retained_import_id,original_record)
      SELECT i.id,i.country_code,$2,to_jsonb(i) FROM email_imports i WHERE i.id=ANY($1::bigint[]) AND i.email_count=0
        AND NOT EXISTS(SELECT 1 FROM email_accounts a WHERE a.import_id=i.id)`, [aliases,owner]);
    if (archived.rowCount !== aliases.length) throw new Error(`重复文件 #${[owner,...aliases].join('、#')} 仍有独立账号关联`);
    await client.query('DELETE FROM email_imports WHERE id=ANY($1::bigint[])', [aliases]);
  }
  await client.query(`
    CREATE UNIQUE INDEX email_imports_country_source_unique ON email_imports(country_code,sha256(source_contents)) WHERE source_contents IS NOT NULL;
  `);
}
