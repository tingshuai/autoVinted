import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import pg from 'pg';
import { banInterval, messageTimestamp } from '../dist-electron/ban-timing.js';
const evidenceDir = resolve(process.argv[2] ?? '');
assert.ok(process.argv[2], 'Explicit audited evidence directory required');
const initial = JSON.parse(await readFile(join(evidenceDir, 'initial-pages.json'), 'utf8'));
const messages = JSON.parse(await readFile(join(evidenceDir, 'confirmed-message-context.json'), 'utf8'));
const submissions = JSON.parse(await readFile(join(evidenceDir, 'registration-submission-evidence.json'), 'utf8'));
const db = new pg.Pool({ host:'127.0.0.1', port:54329, database:'autovinted', user:'autovinted' });
const keys = ['ban_interval', 'registration_submitted_at', 'banned_at', 'ban_time_source', 'ban_detected_at'];
const updates = [], backup = [];
try {
  await db.query('BEGIN');
  for (const audited of initial.accounts) {
    const original = messages.filter(m => m.id === audited.id).flatMap(m => m.msgs)
      .find(m => /Dear .*permanently ban/s.test(m.text));
    if (!original) continue;
    const {rows:[account]} = await db.query('SELECT id,email,country_code,bitbrowser_window_id,fields FROM email_accounts WHERE id=$1 AND country_code=$2 FOR UPDATE', [audited.id, audited.country_code]);
    assert.ok(account && account.email === audited.email && account.bitbrowser_window_id === audited.wid, `Account identity changed: ${audited.id}`);
    const username = account.fields.shop_name?.value;
    if (username) assert.ok(original.text.includes(`Dear ${username},`), 'Original ban must name the bound user');
    const submittedAt = submissions.filter(s => s.account_id === audited.id).map(s => s.started_at).sort()[0];
    const bannedAt = messageTimestamp(original.times[0], 'Europe/London');
    assert.ok(bannedAt);
    if (submittedAt) assert.ok(Date.parse(bannedAt) >= Date.parse(submittedAt));
    const patch = {
      ban_interval:{label:'封禁间隔', value:banInterval(submittedAt, bannedAt)},
      banned_at:{value:bannedAt}, ban_time_source:{value:'official-message'},
      ...(submittedAt ? {registration_submitted_at:{value:submittedAt}} : {}),
    };
    backup.push({id:account.id,country:account.country_code,fields:Object.fromEntries(keys.map(key=>[key,account.fields[key] ?? null]))});
    await db.query('UPDATE email_accounts SET fields=fields || $1::jsonb WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4',[JSON.stringify(patch), account.id, account.country_code, account.bitbrowser_window_id]);
    updates.push({id:account.id,window:audited.seq,interval:patch.ban_interval.value,submittedAt,bannedAt});
  }
  assert.equal(updates.length, 6, 'Expected exactly the six audited accounts');
  await writeFile(join(evidenceDir, `timing-before-${Date.now()}.json`), JSON.stringify(backup,null,2));
  await db.query('COMMIT');
  for (const u of updates) {
    const {rows:[row]} = await db.query("SELECT fields->'ban_interval'->>'value' value FROM email_accounts WHERE id=$1 AND country_code='GB'", [u.id]);
    assert.equal(row.value, u.interval);
  }
  await writeFile(join(evidenceDir, 'backfill-result.json'),JSON.stringify(updates,null,2));
  console.log(JSON.stringify(updates));
} catch(error) { await db.query('ROLLBACK'); throw error; }
finally { await db.end(); }
