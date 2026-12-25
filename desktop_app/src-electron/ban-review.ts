import type { Pool, PoolClient } from 'pg';
import type { RegistrationResult } from './registration.js';
import { registrationFieldPatch } from './registration-result.js';

const reviewWindows = `(VALUES (1440, interval '1 day'), (10080, interval '1 week'),
  (43200, interval '1 month'), (216000, interval '5 months')) AS timing(minute, delay)`;
type Database = Pick<Pool | PoolClient, 'query'>;
export type BanReviewJob = {
  id: string; country_code: string; account_id: string; window_id: string;
  submitted_at: Date; minute: number; version: number; platform_url: string;
  attempts: number; fields: Record<string, { value?: string | null }>;
};

export async function initializeBanReviews(db: Database) {
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS email_accounts_country_id ON email_accounts(country_code,id);
    CREATE TABLE IF NOT EXISTS desktop_ban_reviews (
      id BIGSERIAL PRIMARY KEY, country_code TEXT NOT NULL, account_id BIGINT NOT NULL,
      window_id TEXT NOT NULL, submitted_at TIMESTAMPTZ NOT NULL,
      minute INTEGER NOT NULL,
      version INTEGER NOT NULL, platform_url TEXT NOT NULL,
      due_at TIMESTAMPTZ NOT NULL, next_attempt_at TIMESTAMPTZ NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','done','cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0, lease_until TIMESTAMPTZ,
      checked_at TIMESTAMPTZ, last_error TEXT, outcome TEXT,
      FOREIGN KEY(country_code,account_id) REFERENCES email_accounts(country_code,id) ON DELETE CASCADE,
      FOREIGN KEY(country_code,version) REFERENCES country_workflows(country_code,version),
      UNIQUE(country_code,account_id,submitted_at,minute)
    );
    CREATE INDEX IF NOT EXISTS desktop_ban_reviews_due ON desktop_ban_reviews(next_attempt_at) WHERE state='pending';
    CREATE UNIQUE INDEX IF NOT EXISTS desktop_ban_reviews_one_running ON desktop_ban_reviews(country_code,account_id) WHERE state='running';
    ALTER TABLE desktop_ban_reviews DROP CONSTRAINT IF EXISTS desktop_ban_reviews_minute_check;
    UPDATE desktop_ban_reviews SET state='cancelled',lease_until=NULL,outcome='superseded-short-review'
      WHERE minute IN (1,5,30,60) AND state IN ('pending','running');
    INSERT INTO desktop_ban_reviews(country_code,account_id,window_id,submitted_at,minute,version,platform_url,due_at,next_attempt_at)
    SELECT a.country_code,a.id,a.bitbrowser_window_id,submitted.at,timing.minute,
      COALESCE(source.version,latest.version),COALESCE(source.platform_url,profile.platform_url),due.at,due.at
    FROM email_accounts a
    JOIN country_browser_profiles profile ON profile.country_code=a.country_code
    JOIN LATERAL (SELECT version FROM country_workflows w WHERE w.country_code=a.country_code ORDER BY version DESC LIMIT 1) latest ON true
    CROSS JOIN LATERAL (SELECT CASE WHEN pg_input_is_valid(a.fields->'registration_submitted_at'->>'value','timestamp with time zone')
      THEN (a.fields->'registration_submitted_at'->>'value')::timestamptz END AS at) submitted
    LEFT JOIN LATERAL (
      SELECT j.version,j.platform_url FROM desktop_ban_reviews j
      WHERE (j.country_code,j.account_id,j.window_id)=(a.country_code,a.id,a.bitbrowser_window_id)
        AND j.submitted_at=submitted.at
      ORDER BY j.id LIMIT 1
    ) source ON true
    CROSS JOIN ${reviewWindows}
    CROSS JOIN LATERAL (SELECT ((submitted.at AT TIME ZONE 'UTC') + timing.delay) AT TIME ZONE 'UTC' AS at) due
    WHERE a.fields->'payment_method'->>'value'='MangoPay' AND a.bitbrowser_window_id IS NOT NULL AND submitted.at IS NOT NULL
    ON CONFLICT DO NOTHING`);
}

export async function scheduleBanReviews(db: Database, country: string, accountId: string | number, windowId: string,
  submittedAt: string, version: number, platformUrl: string) {
  if (!Number.isFinite(Date.parse(submittedAt))) throw new Error('注册提交时间无效，不能安排封禁复查');
  await db.query(`INSERT INTO desktop_ban_reviews(country_code,account_id,window_id,submitted_at,minute,version,platform_url,due_at,next_attempt_at)
    SELECT $1,$2,$3,$4::timestamptz,timing.minute,$5,$6,due.at,due.at
    FROM ${reviewWindows}
    CROSS JOIN LATERAL (SELECT (($4::timestamptz AT TIME ZONE 'UTC') + timing.delay) AT TIME ZONE 'UTC' AS at) due
    WHERE EXISTS (SELECT 1 FROM email_accounts WHERE country_code=$1 AND id=$2
      AND bitbrowser_window_id=$3 AND fields->'payment_method'->>'value'='MangoPay')
    ON CONFLICT DO NOTHING`,
  [country, accountId, windowId, submittedAt, version, platformUrl]);
}

export async function claimBanReview(db: Database, busy: { accounts: string[]; windows: string[] } = {accounts:[],windows:[]}): Promise<BanReviewJob | undefined> {
  await db.query(`UPDATE desktop_ban_reviews SET state='pending',lease_until=NULL,last_error='复查进程中断，自动恢复'
    WHERE state='running' AND lease_until < now()`);
  await db.query(`UPDATE desktop_ban_reviews j SET state='cancelled',outcome='account-changed'
    FROM email_accounts a WHERE a.id=j.account_id AND a.country_code=j.country_code AND j.state='pending'
      AND (a.bitbrowser_window_id IS DISTINCT FROM j.window_id
        OR a.fields->'registration_submitted_at'->>'value' IS DISTINCT FROM to_char(j.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        OR a.fields->'shop_status'->>'value'='注册失败')`);
  const result = await db.query(`WITH candidate AS (
      SELECT j.id FROM desktop_ban_reviews j WHERE j.state='pending' AND j.next_attempt_at<=now()
      AND EXISTS (SELECT 1 FROM email_accounts a WHERE (a.country_code,a.id)=(j.country_code,j.account_id)
        AND a.fields->'payment_method'->>'value'='MangoPay')
      AND NOT ((j.country_code || ':' || j.account_id::text)=ANY($1::text[])) AND NOT (j.window_id=ANY($2::text[]))
      AND NOT EXISTS (SELECT 1 FROM desktop_ban_reviews r WHERE r.country_code=j.country_code AND r.account_id=j.account_id AND r.state='running')
      ORDER BY j.next_attempt_at,j.id FOR UPDATE SKIP LOCKED LIMIT 1
    ), claimed AS (
      UPDATE desktop_ban_reviews j SET state='running',attempts=attempts+1,lease_until=now()+interval '3 minutes'
      FROM candidate c WHERE j.id=c.id RETURNING j.*
    ) SELECT j.*,a.fields FROM claimed j JOIN email_accounts a ON (a.country_code,a.id)=(j.country_code,j.account_id)`,[busy.accounts,busy.windows]);
  return result.rows[0];
}

export async function saveReviewBan(db: Database, job: BanReviewJob, result: RegistrationResult) {
  if (!['已封禁', '待验证邮箱', '待验证手机号', '待验证身份ID', '正常'].includes(result.status)) throw new Error('定时复查状态无效');
  const patch = registrationFieldPatch(result);
  const remark = patch.registration_remark?.value ?? null;
  delete patch.registration_remark;
  const saved = await db.query(`UPDATE email_accounts SET fields=fields || $1::jsonb ||
      CASE WHEN $6::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('registration_remark',jsonb_build_object('label','备注',
        'value',concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),$6))) END ||
      CASE WHEN fields->'shop_status'->>'value'='已申诉' AND $7<>'正常'
        THEN jsonb_build_object('shop_status',fields->'shop_status') ELSE '{}'::jsonb END
    WHERE country_code=$2 AND id=$3 AND bitbrowser_window_id=$4
      AND fields->'registration_submitted_at'->>'value'=$5
    RETURNING fields->'shop_status'->>'value' AS status`,
  [JSON.stringify(patch), job.country_code, job.account_id, job.window_id, new Date(job.submitted_at).toISOString(), remark, result.status]);
  if (!saved.rowCount) throw new Error('复查账号的国家、窗口或注册批次已变化');
  return saved.rows[0].status as string;
}

export async function finishBanReview(db: Database, job: BanReviewJob, error?: string) {
  await db.query(`UPDATE desktop_ban_reviews SET state=$2,lease_until=NULL,
      checked_at=CASE WHEN $3::text IS NULL THEN now() ELSE checked_at END,
      last_error=$3,outcome=CASE WHEN $3::text IS NULL THEN 'checked' ELSE 'retry' END,
      next_attempt_at=now()+make_interval(secs=>LEAST(300,30*power(2,LEAST(attempts-1,4)))::int)
    WHERE id=$1 AND state='running'`, [job.id, error ? 'pending' : 'done', error?.slice(0,400) ?? null]);
  if (error) await db.query(`UPDATE email_accounts a SET fields=a.fields || jsonb_build_object('registration_remark',jsonb_build_object('label','备注','value',
      concat_ws(E'\\n',NULLIF(a.fields->'registration_remark'->>'value',''),
        '['||to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS "UTC"')||'] 定时复查失败：'||$2)))
    FROM desktop_ban_reviews j WHERE j.id=$1 AND (a.country_code,a.id)=(j.country_code,j.account_id)
      AND a.bitbrowser_window_id=j.window_id AND a.fields->'registration_submitted_at'->>'value'=to_char(j.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    [job.id, error.slice(0,400)]);
}
