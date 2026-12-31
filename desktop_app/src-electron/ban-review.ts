import type { Pool, PoolClient } from 'pg';
import { formatRemarkEntry } from './registration-result.js';
import { banInterval } from './ban-timing.js';

const reviewWindows = `(VALUES (4320, interval '3 days'), (43200, interval '1 month')) AS timing(minute, delay)`;
// window_id is the legacy review subject column. iOS reviews identify the
// account in a separate namespace; they never require or create a Bit window.
const reviewSubject = (alias: string) => `(CASE WHEN ${alias}.registration_route='ios'
  THEN 'ios:' || ${alias}.id::text ELSE ${alias}.bitbrowser_window_id END)`;
type Database = Pick<Pool | PoolClient, 'query'>;
export type BanReviewJob = {
  id: string; country_code: string; account_id: string; window_id: string;
  submitted_at: Date; minute: number; version: number; platform_url: string;
  attempts: number; fields: Record<string, { value?: string | null }>;
  route?: 'bit' | 'ios';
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
    UPDATE desktop_ban_reviews SET state='cancelled',lease_until=NULL,outcome='superseded-review-schedule'
      WHERE minute NOT IN (4320,43200) AND state IN ('pending','running');
    UPDATE desktop_ban_reviews j SET state='cancelled',lease_until=NULL,outcome='superseded-provider-schedule'
      FROM email_accounts a WHERE (a.country_code,a.id)=(j.country_code,j.account_id)
      AND j.state IN ('pending','running') AND j.minute=43200 AND a.fields->'payment_method'->>'value' <> 'MangoPay';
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
    WHERE a.fields->'payment_method'->>'value' IN ('MangoPay','VintedPay')
      AND (timing.minute=4320 OR a.fields->'payment_method'->>'value'='MangoPay')
      AND a.bitbrowser_window_id IS NOT NULL AND submitted.at IS NOT NULL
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
      AND bitbrowser_window_id=$3 AND fields->'payment_method'->>'value' IN ('MangoPay','VintedPay')
      AND (timing.minute=4320 OR fields->'payment_method'->>'value'='MangoPay'))
    ON CONFLICT DO NOTHING`,
  [country, accountId, windowId, submittedAt, version, platformUrl]);
}

/** Also backfills confirmed iOS registrations created before shared reviews. */
export async function scheduleIosBanReviews(db: Database, country?: string, accountId?: string | number) {
  await db.query(`INSERT INTO desktop_ban_reviews(country_code,account_id,window_id,submitted_at,minute,version,platform_url,due_at,next_attempt_at)
    SELECT a.country_code,a.id,${reviewSubject('a')},submitted.at,timing.minute,
      latest.version,profile.platform_url,due.at,due.at
    FROM email_accounts a
    JOIN country_browser_profiles profile ON profile.country_code=a.country_code
    JOIN LATERAL (SELECT version FROM country_workflows w WHERE w.country_code=a.country_code ORDER BY version DESC LIMIT 1) latest ON true
    CROSS JOIN LATERAL (SELECT CASE WHEN pg_input_is_valid(a.fields->'registration_submitted_at'->>'value','timestamp with time zone')
      THEN (a.fields->'registration_submitted_at'->>'value')::timestamptz END AS at) submitted
    CROSS JOIN ${reviewWindows}
    CROSS JOIN LATERAL (SELECT ((submitted.at AT TIME ZONE 'UTC') + timing.delay) AT TIME ZONE 'UTC' AS at) due
    WHERE a.registration_route='ios' AND a.fields->'registration_confirmed'->>'value'='true'
      AND NULLIF(btrim(a.fields->'shop_name'->>'value'),'') IS NOT NULL AND submitted.at IS NOT NULL
      AND (timing.minute=4320 OR a.fields->'payment_method'->>'value'='MangoPay')
      AND ($1::text IS NULL OR a.country_code=$1) AND ($2::bigint IS NULL OR a.id=$2)
    ON CONFLICT DO NOTHING`,[country??null,accountId??null]);
}

export async function claimBanReview(db: Database): Promise<BanReviewJob | undefined> {
  await db.query(`UPDATE desktop_ban_reviews SET state='pending',lease_until=NULL,last_error='复查进程中断，自动恢复'
    WHERE state='running' AND lease_until < now()`);
  await db.query(`UPDATE desktop_ban_reviews j SET state='cancelled',outcome='account-changed'
    FROM email_accounts a WHERE a.id=j.account_id AND a.country_code=j.country_code AND j.state='pending'
      AND (${reviewSubject('a')} IS DISTINCT FROM j.window_id
        OR a.fields->'registration_submitted_at'->>'value' IS DISTINCT FROM to_char(j.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        OR (a.fields->'shop_status'->>'value'='注册失败' AND NOT COALESCE(
          a.registration_route='ios' AND a.fields->'registration_confirmed'->>'value'='true',false)))`);
  const result = await db.query(`WITH candidate AS (
      SELECT j.id FROM desktop_ban_reviews j WHERE j.state='pending' AND j.next_attempt_at<=now()
      AND EXISTS (SELECT 1 FROM email_accounts a WHERE (a.country_code,a.id)=(j.country_code,j.account_id)
        AND (a.fields->'payment_method'->>'value' IN ('MangoPay','VintedPay')
          OR a.registration_route='ios' AND a.fields->'registration_confirmed'->>'value'='true')
        AND (j.minute=4320 OR a.fields->'payment_method'->>'value'='MangoPay')
        AND (a.registration_route IS DISTINCT FROM 'ios' OR
          (a.fields->'registration_confirmed'->>'value'='true'
            AND NOT EXISTS (SELECT 1 FROM desktop_ios_jobs i WHERE i.country_code=a.country_code AND i.account_id=a.id AND i.status='running')
            AND NOT EXISTS (SELECT 1 FROM desktop_registration_tasks t WHERE t.id=a.registration_task_id AND t.status='running'))))
      AND NOT EXISTS (SELECT 1 FROM desktop_ban_reviews r WHERE r.country_code=j.country_code AND r.account_id=j.account_id AND r.state='running')
      ORDER BY j.next_attempt_at,j.id FOR UPDATE SKIP LOCKED LIMIT 1
    ), claimed AS (
      UPDATE desktop_ban_reviews j SET state='running',attempts=attempts+1,lease_until=now()+interval '3 minutes'
      FROM candidate c WHERE j.id=c.id RETURNING j.*
    ) SELECT j.*,a.fields,CASE WHEN a.registration_route='ios' THEN 'ios' ELSE 'bit' END AS route
      FROM claimed j JOIN email_accounts a ON (a.country_code,a.id)=(j.country_code,j.account_id)`);
  return result.rows[0];
}

export async function savePublicReview(db: Database, job: BanReviewJob, found: boolean, username: string, evidence: string) {
  const previousStatus = job.fields.shop_status?.value ?? null;
  const status = found
    ? (previousStatus === '已封禁' || previousStatus === '已申诉' ? '复查正常' : previousStatus)
    : (previousStatus === '已申诉' ? '已申诉' : '已封禁');
  if (!status) throw new Error('复查账号缺少原店铺状态');
  const checkedAt = new Date();
  const reviewValue = `${checkedAt.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')} · ${found ? '搜到店铺' : '未搜到店铺'}`;
  const remark = formatRemarkEntry(`公开会员搜索${found ? '找到' : '未找到'}完全匹配店铺名 ${username}；${evidence}`)!;
  const detectedAt = status === '已封禁' && !job.fields.ban_detected_at?.value ? checkedAt.toISOString() : null;
  const banFields = detectedAt ? {
    ban_detected_at: { value: detectedAt }, banned_at: { value: detectedAt },
    ban_time_source: { value: 'first-detected' },
    ban_interval: { label: '封禁间隔', value: banInterval(new Date(job.submitted_at).toISOString(), detectedAt, true) },
  } : {};
  const saved = await db.query(`UPDATE email_accounts SET fields=fields ||
      jsonb_build_object('shop_status',jsonb_build_object('label','店铺状态','value',$1::text),
        'public_review_result',jsonb_build_object('label','复查时间/结果','value',$10::text),
        'registration_remark',jsonb_build_object('label','备注','value',
          concat_ws(E'\\n',NULLIF(fields->'registration_remark'->>'value',''),$2::text))) || $9::jsonb
    WHERE country_code=$3 AND id=$4 AND ${reviewSubject('email_accounts')}=$5
      AND fields->'registration_submitted_at'->>'value'=$6
      AND fields->'shop_name'->>'value'=$7
      AND fields->'shop_status'->>'value' IS NOT DISTINCT FROM $8::text
      AND (registration_route IS DISTINCT FROM 'ios' OR
        (fields->'registration_confirmed'->>'value'='true'
          AND NOT EXISTS (SELECT 1 FROM desktop_ios_jobs i WHERE i.country_code=email_accounts.country_code AND i.account_id=email_accounts.id AND i.status='running')
          AND NOT EXISTS (SELECT 1 FROM desktop_registration_tasks t WHERE t.id=email_accounts.registration_task_id AND t.status='running')))
    RETURNING fields->'shop_status'->>'value' AS status`,
  [status,remark,job.country_code,job.account_id,job.window_id,new Date(job.submitted_at).toISOString(),username,previousStatus,JSON.stringify(banFields),reviewValue]);
  if (!saved.rowCount) throw new Error('复查账号的国家、路线、注册批次或任务状态已变化');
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
        '['||to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')||'] 定时复查失败：'||$2)))
    FROM desktop_ban_reviews j WHERE j.id=$1 AND (a.country_code,a.id)=(j.country_code,j.account_id)
      AND ${reviewSubject('a')}=j.window_id AND a.fields->'registration_submitted_at'->>'value'=to_char(j.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    [job.id, error.slice(0,400)]);
}
