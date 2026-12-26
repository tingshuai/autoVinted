import pg from 'pg';
import { BhMailerApi } from '../dist-electron/bhmailer-api.js';
import { parseVintedCodeMail, VINTED_MAIL_FIELDS } from '../dist-electron/vinted-mail.js';

// Independent delivery check. Only receipt metadata is reported.
const sender = 'no-reply@vinted.co.uk';
const id = process.argv[2];
const sinceInput = process.argv[3];
const started = Date.now();
const since = sinceInput ? Date.parse(sinceInput) : started - 30 * 86400000;
if (!/^[1-9]\d*$/.test(id ?? '') || process.argv.length > 4 ||
    (sinceInput && !/(Z|[+-]\d\d:\d\d)$/i.test(sinceInput)) || !Number.isFinite(since) || since > started) {
  throw new Error('Usage: node scripts/xinlan-delivery-receipt.mjs GB_ACCOUNT_ID [ISO_TIMESTAMP_WITH_ZONE]');
}
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329),
  user: 'autovinted', database: process.env.VINTED_DESKTOP_DATABASE ?? 'autovinted' });
const api = BhMailerApi.fromEnv();
if (!api) throw new Error('未配置心蓝 API');
const addresses = text => text.toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [];
await db.connect();
try {
  const { rows } = await db.query(`SELECT email FROM email_accounts WHERE country_code='GB' AND id=$1
    AND fields->'registration_confirmed'->>'value'='true'`, [id]);
  if (rows.length !== 1) throw new Error('账号必须已确认注册');
  const email = rows[0].email.trim().toLowerCase();
  const searches = [
    { type: '数字验证码', title: 'Verify your email address' },
    { type: '确认邮箱主题', title: 'Confirm your email' },
    { type: '确认邮箱主题', title: 'Verify your email to start using Vinted' },
  ];
  const results = [];
  for (const search of searches) {
    const response = await api.findMail(email, { title: search.title, from: sender, sent: String(since),
      fields: search.type === '数字验证码' ? VINTED_MAIL_FIELDS : '$EMAIL$||$FROMEMAIL$||$TO$||$RECEIVED$' });
    if (response.code !== 0) {
      results.push({ ...search, confirmed: false, apiCode: response.code });
      continue;
    }
    if (search.type === '数字验证码') {
      const { receivedAt } = parseVintedCodeMail(response, email, sender, since);
      results.push({ ...search, confirmed: true, receivedAt, receivedSinceStart: Date.parse(receivedAt) >= started });
      continue;
    }
    const parts = String(response.data?.result ?? '').split('||').map(value => value.trim());
    if (parts.length !== 4) throw new Error('心蓝回执字段不完整');
    const [mailbox, from, to, clientTime] = parts;
    if (mailbox.toLowerCase() !== email || addresses(from).join(',') !== sender || !addresses(to).includes(email)) {
      throw new Error('邮箱、发件人或收件人不匹配');
    }
    // RECEIVED uses the local BHMailer client's timezone. Some versions omit data.time.
    const time = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(clientTime)
      ? Date.parse(clientTime.replace(' ', 'T')) : NaN;
    if (!Number.isFinite(time) || time < since || time > Date.now()) throw new Error('邮件接收时间不在核查区间内');
    results.push({ ...search, confirmed: true, receivedAt: new Date(time).toISOString(),
      receivedSinceStart: time >= started });
  }
  console.log(JSON.stringify({ country: 'GB', accountId: id, since: new Date(since).toISOString(), results }));
  if (!results.some(result => result.confirmed)) process.exitCode = 1;
} finally {
  await db.end();
}
