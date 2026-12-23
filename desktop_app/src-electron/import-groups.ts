import type { Pool, PoolClient } from 'pg';
import { BitBrowserApi } from './adapters.js';

export async function ensureImportGroup(client: PoolClient, api: BitBrowserApi, country: string, filename: string, verifyRemote = false) {
  // Serialize find-or-create across desktop instances using the same business database.
  const groupName = `[${country}] ${filename}`;
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [groupName]);
  const saved = await client.query<{ group_id: string }>(
    'SELECT group_id FROM email_import_groups WHERE country_code=$1 AND filename=$2', [country, filename],
  );
  if (saved.rows[0] && !verifyRemote) return saved.rows[0].group_id;

  let groupId: string | undefined;
  for (let page = 0; ; page++) {
    const { data } = await api.post('/group/list', { page, pageSize: 100 });
    if (!Array.isArray(data?.list)) throw new Error('无法读回比特浏览器分组列表');
    for (const group of data.list) {
      if (group.groupName !== groupName || !group.id) continue;
      if (groupId && groupId !== group.id) throw new Error(`存在多个同名比特浏览器分组：${groupName}`);
      groupId = group.id;
    }
    if (!data.list.length || (page + 1) * 100 >= Number(data.totalNum ?? Infinity)) break;
  }
  if (!groupId) {
    const { data } = await api.post('/group/add', { groupName, sortNum: 1 });
    groupId = data?.id;
    if (!groupId) throw new Error('比特浏览器未返回新分组 ID');
  }
  await client.query(`INSERT INTO email_import_groups(country_code, filename, group_id) VALUES($1,$2,$3)
    ON CONFLICT (country_code, filename) DO UPDATE SET group_id=excluded.group_id`, [country, filename, groupId]);
  return groupId;
}

export async function resolveImportGroup(database: Pool, api: BitBrowserApi, country: string, filename: string) {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    const groupId = await ensureImportGroup(client, api, country, filename);
    await client.query('COMMIT');
    return groupId;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
