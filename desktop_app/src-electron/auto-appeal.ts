import type { Pool, PoolClient } from 'pg';
import { LEGACY_DEVICE_ID } from './network-config.js';
type Database = Pick<Pool | PoolClient, 'query'>;
export type AutoAppeal = { id: string; country_code: string; account_id: string; window_id: string; source: string };

export async function initializeAutoAppeals(db: Database) {
  await db.query(`CREATE TABLE IF NOT EXISTS desktop_auto_appeals (
    id BIGSERIAL PRIMARY KEY, country_code TEXT NOT NULL, account_id BIGINT NOT NULL,
    window_id TEXT NOT NULL, source TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','done','blocked','cancelled')),
    last_error TEXT, finished_at TIMESTAMPTZ,
    FOREIGN KEY(country_code,account_id) REFERENCES email_accounts(country_code,id) ON DELETE CASCADE,
    UNIQUE(country_code,account_id,window_id)
  ); ALTER TABLE desktop_auto_appeals ADD COLUMN IF NOT EXISTS last_detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS detection_count INTEGER NOT NULL DEFAULT 1`);
}

// Each verified detection checks appeal history. A previous pre-submit failure
// may retry on a later detection; saved attempts still only recover receipts.
export async function scheduleAutoAppeal(db: Database, country: string, row: string | number, window: string, source: string) {
  await db.query(`INSERT INTO desktop_auto_appeals(country_code,account_id,window_id,source,state,last_error)
    SELECT country_code,id,bitbrowser_window_id,$4,
      CASE WHEN country_code='GB' THEN 'pending' ELSE 'blocked' END,
      CASE WHEN country_code='GB' THEN NULL ELSE '该国家尚未配置官方申诉流程' END
    FROM email_accounts WHERE country_code=$1 AND id=$2 AND bitbrowser_window_id=$3
      AND fields->'shop_status'->>'value'='已封禁'
    ON CONFLICT(country_code,account_id,window_id) DO UPDATE SET
      last_detected_at=now(),detection_count=desktop_auto_appeals.detection_count+1,source=EXCLUDED.source,
      state=CASE WHEN desktop_auto_appeals.state IN ('blocked','cancelled') AND EXCLUDED.country_code='GB'
        THEN 'pending' ELSE desktop_auto_appeals.state END,
      finished_at=CASE WHEN desktop_auto_appeals.state IN ('blocked','cancelled') AND EXCLUDED.country_code='GB'
        THEN NULL ELSE desktop_auto_appeals.finished_at END`, [country,row,window,source]);
}

export async function recoverAutoAppeals(db: Database, deviceId = LEGACY_DEVICE_ID) {
  await db.query(`UPDATE desktop_auto_appeals j SET state='pending',last_error='应用中断，恢复时先核对已有提交尝试'
    FROM email_accounts a WHERE (a.country_code,a.id)=(j.country_code,j.account_id)
      AND j.state='running' AND a.bitbrowser_window_id=j.window_id
      AND (a.bitbrowser_device_id=$1 OR ($1='legacy-local' AND a.bitbrowser_device_id IS NULL))`, [deviceId]);
}

export async function claimAutoAppeal(db: Database, busy: { accounts: string[]; windows: string[] } = {accounts:[],windows:[]},
  deviceId = LEGACY_DEVICE_ID): Promise<AutoAppeal | undefined> {
  await db.query(`UPDATE desktop_auto_appeals j SET state=CASE WHEN a.fields->'shop_status'->>'value'='已申诉' THEN 'done' ELSE 'cancelled' END,
      finished_at=now() FROM email_accounts a WHERE (a.country_code,a.id)=(j.country_code,j.account_id)
      AND j.state='pending' AND (a.bitbrowser_window_id IS DISTINCT FROM j.window_id
        OR a.fields->'shop_status'->>'value' IS DISTINCT FROM '已封禁')`);
  const result = await db.query(`WITH candidate AS (
    SELECT j.id FROM desktop_auto_appeals j JOIN email_accounts a
      ON (a.country_code,a.id,a.bitbrowser_window_id)=(j.country_code,j.account_id,j.window_id)
    WHERE j.state='pending'
      AND (a.bitbrowser_device_id=$3 OR ($3='legacy-local' AND a.bitbrowser_device_id IS NULL))
      AND NOT ((j.country_code || ':' || j.account_id::text)=ANY($1::text[]))
      AND NOT (j.window_id=ANY($2::text[])) ORDER BY j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1
  ) UPDATE desktop_auto_appeals j SET state='running',last_error=NULL FROM candidate c WHERE j.id=c.id RETURNING j.*`,[busy.accounts,busy.windows,deviceId]);
  return result.rows[0];
}

export async function finishAutoAppeal(db: Database, id: string, status: string, error?: string) {
  await db.query(`UPDATE desktop_auto_appeals SET state=$2,last_error=$3,finished_at=now() WHERE id=$1 AND state='running'`,
    [id, status === 'completed' ? 'done' : status === 'cancelled' ? 'pending' : 'blocked', error ?? (status === 'completed' ? null : '申诉未完成，请通过申诉按钮恢复核查；不得重复提交')]);
  if (!['completed','cancelled'].includes(status)) await db.query(`UPDATE email_accounts a SET fields=fields ||
    jsonb_build_object('registration_remark',jsonb_build_object('label','备注','value',
      concat_ws(E'\\n',NULLIF(a.fields->'registration_remark'->>'value',''),
        '['||to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')||'] 自动申诉未完成：' || j.last_error)))
    FROM desktop_auto_appeals j WHERE j.id=$1 AND (a.country_code,a.id)=(j.country_code,j.account_id)
    AND a.bitbrowser_window_id=j.window_id AND a.fields->'shop_status'->>'value'='已封禁'`, [id]);
}
