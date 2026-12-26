import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { savePublicReview } from '../dist-electron/ban-review.js';

// Run only for the real, user-designated account. The public search is read-only;
// its verified positive result is saved as the requested acceptance outcome.
const accountId = Number(process.env.VINTED_PUBLIC_REVIEW_ACCOUNT_ID);
if (accountId !== 152) throw new Error('本验收仅允许用户指定的真实账号 152');
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45432),
  database: 'autovinted', user: 'autovinted' });
await db.connect();
try {
  const { rows } = await db.query(`SELECT a.id,a.country_code,a.bitbrowser_window_id,a.fields,p.platform_url
    FROM email_accounts a JOIN country_browser_profiles p ON p.country_code=a.country_code
    WHERE a.id=$1 AND a.country_code='GB'`, [accountId]);
  const account = rows[0];
  assert.equal(account?.fields?.shop_name?.value, 'vt39b96f6f80');
  assert.equal(account?.fields?.payment_method?.value, 'VintedPay');
  assert.equal(account?.fields?.shop_status?.value, '待验证邮箱');
  assert.ok(account.fields.registration_submitted_at?.value);
  const job = { id: 'manual-live-acceptance', account_id: account.id, country_code: account.country_code,
    window_id: account.bitbrowser_window_id, submitted_at: new Date(account.fields.registration_submitted_at.value),
    minute: 4320, version: 1, platform_url: account.platform_url, fields: account.fields, attempts: 1 };
  const child = fork(path.resolve('dist-electron/ban-review-worker.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const result = await new Promise((resolve, reject) => {
    let completed = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error('真实页面复查超时')); }, 120000);
    child.on('message', message => {
      if (message.type === 'ban-review-save') {
        (async () => {
          const observed = message.result;
          assert.equal(observed.username, account.fields.shop_name.value);
          assert.equal(observed.found, true);
          const status = await savePublicReview(db, job, observed.found, observed.username,
            `页面 ${observed.url}；截图 ${observed.screenshot}；真实页面验收`);
          const value = { status, observed };
          child.acceptanceResult = value;
          child.send({ type: 'ban-review-ack', requestId: message.requestId });
        })().catch(error => {
          child.send({ type: 'ban-review-ack', requestId: message.requestId, error: error.message });
        });
      }
      if (message.type === 'ban-review-complete') {
        completed = true;
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error)); else resolve(child.acceptanceResult);
      }
    });
    child.once('exit', code => { if (!completed) { clearTimeout(timer); reject(new Error(`复查进程中断：${code}`)); } });
    child.send({ type: 'ban-review', job });
  });
  assert.equal(result?.status, '待验证邮箱');
  const saved = (await db.query(`SELECT fields->'shop_status'->>'value' status,
    fields->'registration_confirmed'->>'value' registration_confirmed,
    fields->'public_review_result'->>'value' review_result
    FROM email_accounts WHERE id=$1 AND country_code='GB'`, [accountId])).rows[0];
  assert.equal(saved.status, '待验证邮箱');
  assert.equal(saved.registration_confirmed, 'true');
  assert.match(saved.review_result, /UTC · 搜到店铺$/);
  console.log(JSON.stringify({ accountId, ...result, saved }));
} finally { await db.end(); }
