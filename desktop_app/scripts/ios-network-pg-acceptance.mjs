import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import pg from 'pg';
import {claimIosJob,finishIosJob,releaseIosNetwork,recoverOwnIosJobs} from '../dist-electron/ios-jobs.js';
import {IosResourceUnavailable} from '../dist-electron/ios-scheduler.js';
import {initializeNetworkConfig,networkPairKey,networkResourceKeys,reserveNetworkPair,saveNetworkPairs} from '../dist-electron/network-config.js';

const options={host:'127.0.0.1',port:Number(process.env.AUTOVINTED_TEST_DB_PORT??54329),user:'autovinted'};
const name='ios_network_'+randomUUID().replaceAll('-',''),admin=new pg.Client({...options,database:'postgres'});
const pairs=['a','b'].map(x=>({refreshUrl:`https://${x}.invalid/refresh`,socks5:`${x}.invalid:1080:user:pass`,intervalMinutes:5}));
const owner='synthetic-pg-acceptance',instance=randomUUID(),udids=['a','b','c'].map(x=>x.repeat(40));
const results=[];let pool,created=false;
try{
  await admin.connect();await admin.query('CREATE DATABASE '+name);created=true;
  pool=new pg.Pool({...options,database:name,max:6});
  await pool.query(`CREATE TABLE countries(code text PRIMARY KEY);INSERT INTO countries VALUES('GB'),('IT');
    CREATE TABLE country_config(country_code text PRIMARY KEY,refresh_url text,socks5 text,network_pairs jsonb);
    CREATE TABLE email_accounts(country_code text NOT NULL DEFAULT 'GB',id bigint PRIMARY KEY,email text,
      fields jsonb NOT NULL DEFAULT '{"shop_status":{"value":"未注册"}}',enabled boolean NOT NULL DEFAULT true,
      registration_network_pair_key text,bitbrowser_window_id text,bitbrowser_window_seq text,bitbrowser_device_id text);
    INSERT INTO email_accounts(id,email) SELECT n,'fixture-'||n||'@example.invalid' FROM generate_series(1,8) n;`);
  await initializeNetworkConfig(pool);
  for(const file of ['006_account_routes.sql','007_ios_jobs.sql','009_ios_network.sql'])await pool.query(await readFile(new URL('../../online_service/migrations/'+file,import.meta.url),'utf8'));
  await pool.query('INSERT INTO country_config(country_code,network_pairs) VALUES($1,$2)',['GB',JSON.stringify(pairs)]);
  const jobs=await Promise.all([claimIosJob(pool,'GB',udids[0],owner,instance,1),claimIosJob(pool,'GB',udids[1],owner,instance,2)]);
  assert.notEqual(jobs[0].pairKey,jobs[1].pairKey);results.push('two concurrent phones atomically receive distinct pairs');
  await assert.rejects(claimIosJob(pool,'GB',udids[2],owner,instance,3),IosResourceUnavailable);
  assert.equal((await pool.query('SELECT registration_route FROM email_accounts WHERE id=3')).rows[0].registration_route,null);
  results.push('shortage rolls back route changes and preserves account eligibility');
  await finishIosJob(pool,jobs[0],'passed');
  await assert.rejects(claimIosJob(pool,'GB',udids[2],owner,instance,3),IosResourceUnavailable);
  await releaseIosNetwork(pool,jobs[0],false,'synthetic disconnect failure');
  await assert.rejects(claimIosJob(pool,'GB',udids[0],owner,instance,3),IosResourceUnavailable);
  results.push('terminal job and failed disconnect retain phone/pair lease');
  await assert.rejects(saveNetworkPairs(pool,'GB',[pairs[1]]),/结束/);
  await saveNetworkPairs(pool,'GB',[{...pairs[1],intervalMinutes:7},pairs[0]]);
  results.push('leased pair cannot be removed, but reorder and interval edit preserve identity');
  await releaseIosNetwork(pool,jobs[0],true,'synthetic test proof only');
  await releaseIosNetwork(pool,jobs[0],false,'late failed recovery must not resurrect a released lease');
  assert.equal((await pool.query('SELECT network_state FROM desktop_ios_jobs WHERE id=$1',[jobs[0].id])).rows[0].network_state,'released');
  const third=await claimIosJob(pool,'GB',udids[0],owner,instance,3);
  assert.equal(third.pairKey,jobs[0].pairKey);results.push('only verified release permits reuse');
  await pool.query("UPDATE email_accounts SET registration_route='bit' WHERE id=4");
  const insert=`INSERT INTO desktop_network_windows(pair_key,country_code,account_id,run_token,owner_pid,keep_open,device_id,resource_keys)
    VALUES($1,'GB',4,$2,1,false,'fixture',$3)`;
  await assert.rejects(pool.query(insert,[third.pairKey,randomUUID(),networkResourceKeys(third.pair)]),/iOS/);
  const alias={...third.pair,refreshUrl:'https://alias.invalid/refresh'};
  await assert.rejects(pool.query(insert,[networkPairKey(alias),randomUUID(),networkResourceKeys(alias)]),/iOS/);
  results.push('bit conflicts include a different rotation URL for the same proxy');
  await recoverOwnIosJobs(pool,owner,randomUUID());
  const states=await pool.query("SELECT status,network_state FROM desktop_ios_jobs WHERE network_state<>'released'");
  assert.equal(states.rows.length,2);assert.ok(states.rows.every(j=>j.status==='interrupted'&&j.network_state==='held'));
  results.push('restart marks interrupted without manufacturing physical disconnect');
  await releaseIosNetwork(pool,third,true,'synthetic test proof only');
  await pool.query(`UPDATE email_accounts SET registration_route='ios',
    fields=fields || '{"registration_attempt":{"value":"uncertain-prior-submission"}}'::jsonb WHERE id=8`);
  await assert.rejects(claimIosJob(pool,'GB',udids[2],owner,instance,8),/禁止重新注册/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM desktop_ios_jobs WHERE account_id=8')).rows[0].n,0);
  results.push('uncertain prior iOS submission cannot bypass shared registration eligibility');
  const bit=await reserveNetworkPair(pool,'GB',4,undefined,randomUUID(),false,undefined,undefined,'fixture');
  await assert.rejects(claimIosJob(pool,'GB',udids[0],owner,instance,5),IosResourceUnavailable);
  assert.equal(bit.key,third.pairKey);results.push('bit reservation prevents subsequent iOS allocation');
  await assert.rejects(claimIosJob(pool,'IT',udids[2],owner,instance,5),/英国站/);
  results.push('country boundary remains enforced');
  const dir='D:/CodexData/CodexDownloads/ios-network-evidence';await mkdir(dir,{recursive:true});
  await writeFile(dir+'/postgres-acceptance.json',JSON.stringify({status:'passed',database:name,synthetic:true,results},null,2));
  console.log(JSON.stringify({status:'passed',checks:results.length,results}));
}finally{
  if(pool)await pool.end();if(created)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');await admin.end();
}
