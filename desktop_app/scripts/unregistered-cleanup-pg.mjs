import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { classifyRegistrationRejection } from '../dist-electron/registration-rejection.js';
import { cleanupUnregisteredWindow } from '../dist-electron/unregistered-cleanup.js';

const name = 'unregistered_cleanup_' + randomUUID().replaceAll('-', '');
assert.match(name, /^unregistered_cleanup_[a-f0-9]{32}$/);
const options = { host: '127.0.0.1', port: 54329, user: 'autovinted' };
const admin = new pg.Client({ ...options, database: 'postgres' });
const db = new pg.Pool({ ...options, database: name });
const at = '2026-12-29T14:37:02.739Z';
const proof = registrationFieldPatch(classifyRegistrationRejection({ status: 'session blocked', remark: 'Simulated blocked registration page',
  registrationSubmittedAt: at, attemptedUsername: 'fixture' }, { status: 403, path: '/web/api/auth/email-register', at }, '/member/register/email'));
const cases = [];
let created = false;
await admin.connect();
try {
  await admin.query(`CREATE DATABASE "${name}"`); created = true;
  await db.query(`CREATE TABLE email_accounts(country_code text,id bigint,fields jsonb NOT NULL,
    bitbrowser_window_id text,bitbrowser_window_seq text,bitbrowser_device_id text,registration_network_pair_key text,
    PRIMARY KEY(country_code,id));
    CREATE TABLE desktop_network_windows(country_code text,account_id bigint,window_id text,device_id text);`);
  await db.query(await readFile(new URL('../../online_service/migrations/006_account_routes.sql', import.meta.url), 'utf8'));
  await db.query(`INSERT INTO email_accounts(country_code,id,fields,bitbrowser_window_id,bitbrowser_device_id)
    VALUES('GB',1,$1,'fixture-owned','fixture-device')`, [JSON.stringify(proof)]);
  const cleared = { ...proof, registration_cleanup_state: {value:'deleted'},registration_cleanup_window_id:{value:'fixture-owned'} };
  const unbind = `UPDATE email_accounts SET fields=$1,bitbrowser_window_id=NULL,bitbrowser_device_id=NULL,
    bitbrowser_window_seq=NULL,registration_network_pair_key=NULL WHERE country_code='GB' AND id=$2`;
  await assert.rejects(db.query(unbind, [JSON.stringify(cleared),1]), /不能覆盖已绑定/);
  cases.push('old-trigger-reproduces-refused-unbinding');
  await db.query(await readFile(new URL('../../online_service/migrations/010_unregistered_window_cleanup.sql', import.meta.url), 'utf8'));
  await db.query(`INSERT INTO desktop_network_windows VALUES('GB',1,'fixture-owned','fixture-device')`);
  let present = true, deleted = 0;
  const api = { async list() {return present?[{id:'fixture-owned'},{id:'untouched'}]:[{id:'untouched'}];},
    async pids() {return null;},async close(){assert.fail('Fixture is already closed');},
    async post(route,body){assert.equal(route,'/browser/delete');assert.deepEqual(body,{id:'fixture-owned'});deleted++;present=false;} };
  await cleanupUnregisteredWindow(db,api,{country:'GB',row:1,windowId:'fixture-owned',deviceId:'fixture-device'});
  const {rows:[saved]}=await db.query(`SELECT * FROM email_accounts WHERE country_code='GB' AND id=1`);
  assert.equal(saved.bitbrowser_window_id,null);assert.equal(saved.bitbrowser_device_id,null);
  assert.equal(saved.registration_route,'bit');assert.equal(saved.fields.shop_status.value,'未注册');
  assert.equal(saved.fields.registration_submitted_at.value,at);assert.equal(saved.fields.registration_confirmed,undefined);
  assert.equal((await db.query('SELECT * FROM desktop_network_windows')).rowCount,0);assert.equal(deleted,1);
  cases.push('real-postgresql-delete-then-unbind-preserves-evidence-and-releases-lease');
  for(const [id,changes] of [[2,{registration_confirmed:{value:'true'}}],[3,{registration_response_status:{value:'200'}}],
    [4,{registration_unregistered_confirmed:{value:'false'}}],[5,{shop_name:{value:'already-registered'}}]]){
    const fields={...proof,...changes};
    await db.query(`INSERT INTO email_accounts(country_code,id,fields,bitbrowser_window_id,bitbrowser_device_id)
      VALUES('GB',$1::bigint,$2,'fixture-'||$1::text,'fixture-device')`,[id,JSON.stringify(fields)]);
    await assert.rejects(db.query(unbind,[JSON.stringify({...cleared,registration_cleanup_window_id:{value:'fixture-'+id}}),id]),/不能覆盖已绑定/);
  }
  cases.push('registered-incomplete-and-existing-store-proofs-cannot-remove-a-window-even-by-direct-update');
  await db.query(`INSERT INTO email_accounts(country_code,id,fields,bitbrowser_window_id,bitbrowser_device_id)
    VALUES('GB',6,$1,'fixture-6','fixture-device')`,[JSON.stringify(proof)]);
  await assert.rejects(db.query(`UPDATE email_accounts SET bitbrowser_window_id='replacement' WHERE id=6`),/不能覆盖已绑定/);
  await assert.rejects(db.query(`UPDATE email_accounts SET registration_route='ios' WHERE id=6`),/不能更改注册路线/);
  cases.push('route-isolation-and-window-replacement-protections-remain');
  const evidence={fixtureOnly:true,database:name,passed:cases.length,cases,productionWindowMutations:0,recordedAt:new Date().toISOString()};
  await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/session-blocked-2026-12-29/postgresql-receipt.json',JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence));
} finally {
  await db.end();
  if(created)await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
