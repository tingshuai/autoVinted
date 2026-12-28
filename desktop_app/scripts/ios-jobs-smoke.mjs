import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {IosAccountBridge} from '../dist-electron/ios-account-bridge.js';

const options = {host:'127.0.0.1',port:Number(process.env.AUTOVINTED_TEST_DB_PORT ?? 54329),user:'autovinted'};
const database = 'bit_ios_jobs_' + randomUUID().replaceAll('-','');
const admin = new pg.Client({...options,database:'postgres'});
let pool;
try {
  await admin.connect();
  await admin.query('CREATE DATABASE '+database);
  pool = new pg.Pool({...options,database,max:3});
  await pool.query(`CREATE TABLE countries(code text PRIMARY KEY);
    INSERT INTO countries VALUES('GB');
    CREATE TABLE country_config(country_code text PRIMARY KEY REFERENCES countries(code));
    INSERT INTO country_config VALUES('GB');
    CREATE TABLE email_accounts(country_code text NOT NULL DEFAULT 'GB',id bigint PRIMARY KEY,email text,
      fields jsonb NOT NULL DEFAULT '{"shop_status":{"value":"未注册"}}',enabled boolean NOT NULL DEFAULT true,
      registration_network_pair_key text,bitbrowser_window_id text,bitbrowser_window_seq text,bitbrowser_device_id text);
    CREATE TABLE desktop_network_windows(pair_key text PRIMARY KEY,country_code text,account_id bigint);
    INSERT INTO email_accounts(id,email) VALUES(1,'one@example.com'),(2,'two@example.com'),(3,'three@example.com');`);
  for (const name of ['006_account_routes.sql','007_ios_jobs.sql']) {
    await pool.query(await readFile(new URL('../../online_service/migrations/'+name,import.meta.url),'utf8'));
  }
  const udid = '00008030-00192D4402D9802E';
  const device = randomUUID();
  const instance = randomUUID();
  const insert = `INSERT INTO desktop_ios_jobs
    (id,country_code,account_id,udid,pair_key,action,status,phase,owner_device_id,owner_instance_id)
    VALUES($1,'GB',$2,$3,$4,'vinted.google_register','running','task-one',$5,$6)`;
  await assert.rejects(pool.query(insert,[randomUUID(),1,udid,'pair-a',device,instance]),/iOS 路线/);
  await pool.query("UPDATE email_accounts SET registration_route='ios' WHERE id=1");
  const first = randomUUID();
  await pool.query(insert,[first,1,udid,'pair-a',device,instance]);
  await pool.query(`UPDATE email_accounts SET fields=fields || $1::jsonb WHERE id=1`,
    [JSON.stringify({registration_attempt:{value:'2026-12-28T01:00:00Z'},
      registration_submitted_at:{value:'2026-12-28T01:00:10Z'},shop_status:{value:'待复核'}})]);
  const bridge = new IosAccountBridge(pool,{id:first,country:'GB',accountId:1,udid});
  await bridge.request('accepted',{username:'testshop1'});
  await bridge.request('accepted',{username:'testshop1'});
  const {rows:[accepted]} = await pool.query(`SELECT fields,ios_device_udid FROM email_accounts WHERE id=1`);
  assert.equal(accepted.fields.shop_status.value,'待验证邮箱');
  assert.equal(accepted.fields.registration_confirmed.value,'true');
  assert.equal(accepted.fields.shop_name.value,'testshop1');
  assert.equal(accepted.ios_device_udid,null);
  await assert.rejects(pool.query(insert,[randomUUID(),1,udid,'pair-b',device,instance]),error=>error.code==='23505');
  await assert.rejects(pool.query("INSERT INTO desktop_network_windows VALUES('pair-a','GB',2)"),/iOS 任务占用/);
  await pool.query("UPDATE desktop_ios_jobs SET status='passed' WHERE id=$1",[first]);
  await pool.query("INSERT INTO desktop_network_windows VALUES('pair-a','GB',2)");
  await assert.rejects(pool.query(insert,[randomUUID(),1,udid,'pair-a',device,instance]),/比特窗口占用/);
  await pool.query("DELETE FROM desktop_network_windows WHERE pair_key='pair-a'");
  await pool.query(insert,[randomUUID(),1,udid,'pair-a',device,instance]);
  const {rows} = await pool.query("SELECT count(*)::int AS total FROM desktop_ios_jobs WHERE status='running'");
  assert.equal(rows[0].total,1);
  console.log('Passed: iOS route, accepted email checkpoint, device and pair exclusion, BitBrowser conflict and release.');
} finally {
  if (pool) await pool.end();
  try {await admin.query('DROP DATABASE '+database+' WITH (FORCE)');} catch {}
  await admin.end();
}
