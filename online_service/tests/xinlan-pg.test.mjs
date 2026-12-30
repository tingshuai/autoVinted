import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { createOnlineService } from '../src/server.mjs';
import { createXinlanService, createXinlanVault, XinlanError } from '../src/xinlan.mjs';
import { hashPassword } from '../src/security.mjs';

const adminUrl=process.env.XINLAN_TEST_ADMIN_URL;
test('real PostgreSQL verifies migration, auth/business isolation, cross-connection idempotence and durable dispatch markers',
  {skip:!adminUrl},async()=>{
    const {default:pg}=await import(process.env.XINLAN_TEST_PG_MODULE ?? 'pg');
    const location=new URL(adminUrl);
    assert.ok(['127.0.0.1','localhost'].includes(location.hostname) && location.port === '45679',
      'Only the explicitly provisioned isolated test cluster is allowed');
    const suffix=randomBytes(5).toString('hex'), database='xinlan_qa_'+suffix;
    const authRole='xinlan_auth_'+suffix,businessRole='xinlan_business_'+suffix;
    const admin=new pg.Client({connectionString:adminUrl}); await admin.connect();
    let owner,authPool,businessPool,server;
    try {
      await admin.query(`CREATE DATABASE ${database}`);
      const databaseUrl=new URL(adminUrl);databaseUrl.pathname='/'+database;
      owner=new pg.Client({connectionString:databaseUrl.href});await owner.connect();
      await owner.query(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../migrations/008_shared_xinlan.sql',import.meta.url),'utf8'));
      await owner.query('CREATE TABLE email_accounts(id SERIAL PRIMARY KEY,email TEXT NOT NULL,country_code TEXT NOT NULL,fields JSONB NOT NULL)');
      await owner.query(`CREATE ROLE ${authRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
      await owner.query(`CREATE ROLE ${businessRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
      await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
      await owner.query(`GRANT USAGE ON SCHEMA public TO ${authRole},${businessRole}`);
      await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON online_auth_users,online_auth_sessions,online_auth_xinlan_profiles,online_auth_xinlan_tasks TO ${authRole}`);
      await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON email_accounts TO ${businessRole}`);
      const fields={shop_email_password:{value:'synthetic-pg-mail-password'}};
      const account=(await owner.query("INSERT INTO email_accounts(email,country_code,fields) VALUES('pg-test@example.com','GB',$1) RETURNING id",[fields])).rows[0];
      const userId=randomUUID(),password='synthetic test password',hashed=hashPassword(password);
      await owner.query('INSERT INTO online_auth_users(id,username,password_salt,password_hash) VALUES($1,$2,$3,$4)',[userId,'operator',hashed.salt,hashed.hash]);
      const authUrl=new URL(databaseUrl),businessUrl=new URL(databaseUrl);authUrl.username=authRole;businessUrl.username=businessRole;
      authPool=new pg.Pool({connectionString:authUrl.href,max:5});businessPool=new pg.Pool({connectionString:businessUrl.href,max:5});
      await assert.rejects(businessPool.query('SELECT secret_blob FROM online_auth_xinlan_profiles'),error=>error.code==='42501');
      await assert.rejects(businessPool.query('SELECT state_secret FROM online_auth_xinlan_tasks'),error=>error.code==='42501');
      await assert.rejects(authPool.query('SELECT * FROM email_accounts'),error=>error.code==='42501');
      const key=randomBytes(32).toString('base64'), mailbox=new Set(),calls=[];
      let failCheck=false;
      const api=async(region,authorization,action,parameters={})=>{
        calls.push(action);
        if(action==='getApiInfo')return {code:0,data:{uid:authorization.uid,times:119,maxTimes:300}};
        if(region!=='mainland')return {code:4};
        if(action==='accountList')return {code:0,data:{total:mailbox.size,value:[...mailbox].map(email=>({email}))}};
        if(action==='accountSet'){await new Promise(resolve=>setTimeout(resolve,50));mailbox.add(parameters.email);return {code:0};}
        if(action==='mailReceive') {
          const states=(await owner.query('SELECT state_secret FROM online_auth_xinlan_tasks')).rows;
          assert.ok(states.some(row=>{
            const state=createXinlanVault(key).open(row.state_secret);
            return state.syncStage==='receiving'&&state.inflight===true;
          }),'sync dispatch marker committed before vendor call');
          return {code:0};
        }
        if(action==='mailFind')return {code:7};
        if(action==='checkMail'){
          if(failCheck)throw new XinlanError(503,'Synthetic lost response','XINLAN_TRANSPORT');
          return {code:5,msg:'synthetic-pending-id'};
        }
        throw new Error('Unexpected fake action');
      };
      const xinlan=createXinlanService({authPool,businessPool,encryptionKey:key,api});
      server=createOnlineService({authPool,businessPool,xinlanService:xinlan});
      await new Promise(resolve=>server.server.listen(0,'127.0.0.1',resolve));
      const base=`http://127.0.0.1:${server.server.address().port}/api/v1`;
      let token;
      const http=async(path,body,method='POST')=>{
        const response=await fetch(base+path,{method,headers:{'x-forwarded-proto':'https',...(body?{'content-type':'application/json'}:{}),...(token?{authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});
        return {status:response.status,body:await response.json()};
      };
      token=(await http('/sessions',{username:'operator',password})).body.token;
      const profile=await http('/xinlan/profiles',{uid:'12345',sign:'pg-synthetic-api-key'});
      assert.equal(profile.status,200);assert.equal(profile.body.profile.health,'available');
      assert.ok(!JSON.stringify(profile.body).includes('pg-synthetic-api-key'));
      const body={requestId:randomUUID(),accountId:account.id,countryCode:'GB'};
      const prepared=await Promise.all([http('/xinlan/tasks',body),http('/xinlan/tasks',body)]);
      assert.equal(prepared[0].status,200);assert.deepEqual(prepared[0],prepared[1]);
      assert.equal(calls.filter(action=>action==='accountSet').length,1);
      const profileId=profile.body.profile.id;
      await http('/xinlan/profiles/'+profileId,{enabled:false},'PATCH');
      const resent=await http('/xinlan/tasks',{...body,requestId:randomUUID(),previousTaskId:prepared[0].body.id});
      assert.equal(resent.status,200);assert.equal(resent.body.profileId,profileId);
      const contextExpiries=(await owner.query('SELECT expires_at FROM online_auth_xinlan_tasks WHERE id=ANY($1::uuid[])',[[prepared[0].body.id,resent.body.id]])).rows;
      assert.equal(contextExpiries[0].expires_at.toISOString(),contextExpiries[1].expires_at.toISOString());
      await http('/xinlan/profiles/'+profileId,{enabled:true},'PATCH');
      const stored=(await owner.query('SELECT account_id,state_secret FROM online_auth_xinlan_tasks')).rows[0];
      assert.equal(typeof stored.account_id,'string','real PostgreSQL BIGINT differs from account SERIAL id');
      assert.ok(!stored.state_secret.includes('pg-synthetic-api-key'));
      const sqlLeak=await http('/sql/query',{sql:'SELECT secret_blob FROM online_auth_xinlan_profiles'});
      assert.equal(sqlLeak.status,400);assert.equal(sqlLeak.body.code,'42501');
      const syncBody={requestedAfter:Date.now(),sync:true};
      const syncPath=`/xinlan/tasks/${prepared[0].body.id}/code`;
      const syncResults=await Promise.all([http(syncPath,syncBody),http(syncPath,syncBody)]);
      assert.ok(syncResults.every(r=>r.status===200));
      assert.deepEqual(syncResults.map(r=>r.body.status).sort(),['empty','pending']);
      const restoredSync=createXinlanService({authPool,businessPool,encryptionKey:key,api});
      assert.equal((await restoredSync.code(userId,prepared[0].body.id,syncBody)).status,'empty');
      assert.equal(calls.filter(action=>action==='mailReceive').length,1);
      assert.equal(calls.filter(action=>action==='mailFind').length,1);
      const uncertain=await http('/xinlan/tasks',{...body,requestId:randomUUID()});
      failCheck=true;
      const requestedAfter=Date.now();
      const failure=await http(`/xinlan/tasks/${uncertain.body.id}/code`,{requestedAfter});
      assert.equal(failure.status,503);
      const dispatch=(await owner.query('SELECT state_secret FROM online_auth_xinlan_tasks WHERE id=$1',[uncertain.body.id])).rows[0];
      assert.equal(createXinlanVault(key).open(dispatch.state_secret).inflight,true,'marker committed despite vendor exception');
      const restarted=createXinlanService({authPool,businessPool,encryptionKey:key,api});
      await assert.rejects(restarted.code(userId,uncertain.body.id,{requestedAfter}),error=>error.code==='XINLAN_UNCERTAIN_REQUEST');
      assert.equal(calls.filter(action=>action==='checkMail').length,1);
    } finally {
      if(server) {await server.close();authPool=null;businessPool=null;}
      await Promise.allSettled([authPool?.end(),businessPool?.end(),owner?.end()]);
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${authRole}`);
      await admin.query(`DROP ROLE IF EXISTS ${businessRole}`);
      await admin.end();
    }
  });
