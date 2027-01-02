import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createXinlanService, createXinlanVault, callXinlan, XinlanError } from '../src/xinlan.mjs';
import { parseCodeMail, receivedUtc } from '../src/xinlan-mail.mjs';
import { XinlanPgStore } from '../src/xinlan-store.mjs';

class MemoryStore {
  profiles=new Map(); tasks=new Map(); tails=new Map();
  async locked(key,action) {
    const previous=this.tails.get(key) ?? Promise.resolve();
    let done; const tail=new Promise(resolve => {done=resolve;}); this.tails.set(key,tail);
    await previous;
    try { return await action(this); } finally { done(); if (this.tails.get(key) === tail) this.tails.delete(key); }
  }
  async listProfiles() { return structuredClone([...this.profiles.values()]); }
  async profile(id) { return structuredClone(this.profiles.get(id)); }
  async putProfile(p) { this.profiles.set(p.id,structuredClone(p)); }
  async task(id) { return structuredClone(this.tasks.get(id)); }
  async taskByRequest(user,request) { return structuredClone([...this.tasks.values()].find(t => t.user_id === user && t.request_id === request)); }
  async putTask(t) { this.tasks.set(t.id,structuredClone(t)); }
  async updateHealth(id,revision,health,time,reason) {
    const p=this.profiles.get(id); if (p?.revision === revision) Object.assign(p,{health,last_checked_at:time,failure_reason:reason});
  }
  async prune() {}
}

function fixture() {
  let now=Date.parse('2026-12-29T00:00:00Z');
  const store=new MemoryStore(), calls=[], mailboxes=new Set(), key=randomBytes(32).toString('base64');
  const state={region:'mainland', incomplete:false, offline:false, responses:[], failWrite:false, failCheck:false};
  const businessPool={async query(sql,values) {
    if (values[0] !== 17 || values[1] !== 'GB') return {rows:[]};
    return {rows:[{id:17,email:' TEST@example.com ',country_code:'GB',fields:{shop_email_password:{value:'synthetic-mailbox-password'}}}]};
  }};
  const api=async(region,authorization,action,parameters={}) => {
    calls.push({region,action,parameters});
    if (action === 'getApiInfo') return {code:0,data:{uid:authorization.uid,times:119,maxTimes:300}};
    if (region !== state.region || state.offline) return {code:4};
    if (action === 'accountList') return {code:0,data:{total:mailboxes.size+(state.incomplete ? 1 : 0),value:parameters.page === '1' ? [...mailboxes].map(email => ({email})) : []}};
    if (action === 'accountSet') { mailboxes.add(parameters.email); if (state.failWrite) throw new XinlanError(503,'lost write response','XINLAN_TRANSPORT'); return {code:0}; }
    if (action === 'checkMail') {
      const task=[...store.tasks.values()].findLast(t=>createXinlanVault(key).open(t.state_secret).requestedAfter===Number(parameters.sent));
      assert.equal(createXinlanVault(key).open(task.state_secret).inflight,true,'dispatch marker committed before request');
      if (state.failCheck) throw new XinlanError(503,'lost mail response','XINLAN_TRANSPORT');
    }
    if (action === state.failSyncAction) throw new XinlanError(503,'lost sync response','XINLAN_TRANSPORT');
    if (['checkMail','getResult','mailReceive','mailFind'].includes(action)) return state.responses.shift() ?? {code:7};
    throw new Error('Unexpected action '+action);
  };
  const service=createXinlanService({store,api,businessPool,encryptionKey:key,now:()=>now});
  return {service,store,calls,state,mailboxes,key,businessPool,now:()=>now,advance:ms=>{now+=ms;}};
}
const connect=f => f.service.saveProfile({uid:'123456789',sign:'synthetic-api-key',clientTimezone:'Asia/Shanghai'});
const prepare=f => f.service.prepare('user-a',{requestId:randomUUID(),accountId:17,countryCode:'GB'});
const mail=(stamp,overrides={}) => ({code:0,data:{time:stamp,result:'test@example.com||no-reply@vinted.co.uk||test@example.com||2026-12-29 08:00:02||Verify your email address||Use this code to verify your email address on Vinted: 456789This one-time use code will expire in 30 minutes.',...overrides}});

test('local control observations match only the selected enabled shared client without vendor calls or secret output',async()=>{
  const f=fixture();const {profile}=await connect(f);const calls=f.calls.length;
  const hash=createHash('sha256').update('123456789').digest('hex');
  assert.deepEqual(await f.service.matchLocalClient(profile.id,{uidHash:hash}),{matched:true});
  assert.deepEqual(await f.service.matchLocalClient(profile.id,{uidHash:'0'.repeat(64)}),{matched:false});
  await assert.rejects(f.service.matchLocalClient(profile.id,{uidHash:'123456789'}));
  await assert.rejects(f.service.matchLocalClient(randomUUID(),{uidHash:hash}),e=>e.status===404);
  f.store.profiles.get(profile.id).enabled=false;
  assert.deepEqual(await f.service.matchLocalClient(profile.id,{uidHash:hash}),{matched:false});
  assert.equal(f.calls.length,calls);
});

test('explicit quota failure from checkMail or original async result stops one task and preserves its typed reason',async()=>{
  for(const asynchronous of [false,true]){
    const f=fixture();await connect(f);const task=await prepare(f);const since=f.now();
    f.state.responses.push(...(asynchronous?[{code:5,msg:'original-vendor-task'}]:[]),
      {code:7,msg:'MS邮箱辅助插件调用次数不足，请充值'});
    if(asynchronous){assert.equal((await f.service.code('user-a',task.id,{requestedAfter:since})).status,'pending');f.advance(3000);}
    await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since}),e=>
      e.code==='XINLAN_QUOTA_EXHAUSTED'&&e.quotaScope==='ms_helper');
    const calls=f.calls.length;
    await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since}),e=>e.code==='XINLAN_QUOTA_EXHAUSTED');
    assert.equal(f.calls.length,calls,'a failed quota task sends no further vendor requests');
    const saved=[...f.store.tasks.values()].find(t=>t.id===task.id);
    const state=createXinlanVault(f.key).open(saved.state_secret);
    assert.equal(saved.status,'failed');assert.equal(state.quotaScope,'ms_helper');
    assert.equal([...f.store.profiles.values()][0].health,'available','MS quota is not an offline-client result');
    assert.equal(f.calls.filter(c=>c.action==='checkMail').length,1);
    if(asynchronous)assert.equal(f.calls.find(c=>c.action==='getResult').parameters.id,'original-vendor-task');
  }
});

test('a successful API envelope containing an explicit failed plugin result is not retried as missing mail',async()=>{
  const f=fixture();await connect(f);const task=await prepare(f);
  f.state.responses.push({code:0,data:{result:{success:false,errorMessage:'MS邮箱辅助插件额度不足'}}});
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:f.now()}),e=>e.code==='XINLAN_QUOTA_EXHAUSTED');
  assert.equal(f.calls.filter(c=>c.action==='checkMail').length,1);
});

test('polling supports 20 minutes and a resend retains enough of the fixed context lifetime',async()=>{
  const f=fixture();await connect(f);const first=await prepare(f),since=f.now();
  for(let elapsed=0;elapsed<20*60_000;elapsed+=120000){
    assert.equal((await f.service.code('user-a',first.id,{requestedAfter:since})).status,'pending');
    f.advance(120000);
  }
  f.state.responses=[{code:0},{code:7}];
  const body={requestedAfter:since,sync:true};
  await f.service.code('user-a',first.id,body);assert.equal((await f.service.code('user-a',first.id,body)).status,'empty');
  const second=await f.service.prepare('user-a',{requestId:randomUUID(),accountId:17,countryCode:'GB',previousTaskId:first.id});
  assert.equal(second.profileId,first.profileId);
  const expiry=Date.parse((await f.store.task(second.id)).expires_at);
  assert.ok(expiry-f.now()>=22*60_000);
  assert.equal(expiry,Date.parse((await f.store.task(first.id)).expires_at));
  const secondSince=f.now();f.advance(17*60_000);f.state.responses=[mail(f.now())];
  assert.equal((await f.service.code('user-a',second.id,{requestedAfter:secondSince})).status,'received');
});

test('offline sync stops before searching instead of allowing a resend',async()=>{
  const f=fixture();await connect(f);const task=await prepare(f),body={requestedAfter:f.now(),sync:true};
  f.advance(20*60_000);f.state.responses=[{code:4}];
  await assert.rejects(f.service.code('user-a',task.id,body),err=>err.code==='XINLAN_OFFLINE');
  assert.equal((await f.store.task(task.id)).status,'failed');
  assert.equal(f.calls.filter(c=>c.action==='mailFind').length,0);
});

test('profiles share state without exposing authorization, and metadata alone is not online proof',async()=>{
  const f=fixture(); f.state.region='hongkong';
  const {profile}=await connect(f);
  assert.equal(profile.region,'hongkong'); assert.equal(profile.health,'available');
  assert.equal(profile.used,119); assert.equal(profile.limit,300);
  const result=JSON.stringify(await f.service.listProfiles());
  assert.ok(!result.includes('123456789')); assert.ok(!result.includes('synthetic-api-key'));
  assert.ok(!JSON.stringify([...f.store.profiles.values()]).includes('synthetic-api-key'));
  const count=f.calls.length; await f.service.checkProfile(profile.id); await f.service.listProfiles();
  assert.equal(f.calls.length,count,'client refreshes reuse central status');
  await assert.rejects(connect(f),error=>error.status===409);
});

test('authorization metadata in both regions does not mark an offline client available',async()=>{
  const f=fixture(); f.state.offline=true;
  const {profile}=await connect(f); assert.equal(profile.health,'offline');
  await assert.rejects(prepare(f),/未在线/);
});

test('full inventory is required before import; incomplete reads do not write a mailbox',async()=>{
  const f=fixture(); await connect(f); f.state.incomplete=true;
  await assert.rejects(prepare(f),/清单不完整/);
  assert.equal(f.calls.filter(c=>c.action==='accountSet').length,0);
});

test('missing mailbox is added once and read back; ambiguous write responses use inventory evidence',async()=>{
  const f=fixture(); const {profile}=await connect(f); f.state.failWrite=true;
  const [a,b]=await Promise.all([prepare(f),prepare(f)]);
  assert.equal(a.ready,true); assert.equal(b.ready,true); assert.equal(a.profileId,profile.id);
  assert.equal(f.calls.filter(c=>c.action==='accountSet').length,1);
  const after=f.calls.findIndex(c=>c.action==='accountSet');
  assert.equal(f.calls[after+1].action,'accountList');
  const requestId=randomUUID(), body={requestId,accountId:17,countryCode:'GB'};
  const first=await f.service.prepare('user-a',body), count=f.calls.length;
  assert.deepEqual(await f.service.prepare('user-a',body),first); assert.equal(f.calls.length,count);
  await assert.rejects(f.service.prepare('user-a',{...body,countryCode:'IT'}),error=>error.status===404);
});

test('async polling uses the original task, then returns a strictly verified fresh code idempotently',async()=>{
  const f=fixture(); f.mailboxes.add('test@example.com'); await connect(f);
  const task=await prepare(f), since=f.now()+1;
  f.state.responses=[{code:5,msg:'vendor-task-1'},mail(since+1000)];
  assert.equal((await f.service.code('user-a',task.id,{requestedAfter:since})).status,'pending');
  assert.equal((await f.service.code('user-a',task.id,{requestedAfter:since})).status,'pending');
  assert.equal(f.calls.filter(c=>c.action==='checkMail').length,1);
  f.advance(3000);
  const result=await f.service.code('user-a',task.id,{requestedAfter:since});
  assert.equal(result.status,'received'); assert.equal(result.receipt.code,'456789');
  assert.equal(f.calls.find(c=>c.action==='getResult').parameters.id,'vendor-task-1');
  const count=f.calls.length;
  assert.deepEqual(await f.service.code('user-a',task.id,{requestedAfter:since}),result);
  assert.equal(f.calls.length,count);
  await assert.rejects(f.service.code('other-user',task.id,{requestedAfter:since}),error=>error.status===404);
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since+1}),error=>error.status===409);
});

test('no-hit polling is throttled without poisoning shared health and stays on the selected profile',async()=>{
  const f=fixture(); const {profile}=await connect(f), task=await prepare(f), since=f.now()+1;
  const first=await f.service.code('user-a',task.id,{requestedAfter:since}); assert.equal(first.retryAfterMs,20000);
  await f.service.code('user-a',task.id,{requestedAfter:since});
  assert.equal(f.calls.filter(c=>c.action==='checkMail').length,1);
  assert.equal((await f.service.listProfiles()).profiles[0].health,'available');
  await f.service.saveProfile({enabled:false},profile.id);
  await assert.rejects(prepare(f),/没有已启用/);
  f.advance(20000); f.state.responses=[mail(since+1000)];
  assert.equal((await f.service.code('user-a',task.id,{requestedAfter:since})).status,'received','disable does not cancel an existing task');
});

test('uncertain dispatched checkMail survives service restart and is never silently resent',async()=>{
  const f=fixture(); await connect(f); const task=await prepare(f), since=f.now()+1;
  f.state.failCheck=true;
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since}),/lost mail response/);
  const restarted=createXinlanService({store:f.store,encryptionKey:f.key,api:()=>{throw new Error('must not send');},now:f.now});
  await assert.rejects(restarted.code('user-a',task.id,{requestedAfter:since}),error=>error.code==='XINLAN_UNCERTAIN_REQUEST');
  assert.equal(f.calls.filter(c=>c.action==='checkMail').length,1);
});

test('reconnect updates original configuration, invalidates old prepared credentials and supports region changes',async()=>{
  const f=fixture(); const {profile}=await connect(f), task=await prepare(f);
  f.state.region='hongkong';
  const updated=await f.service.saveProfile({uid:'123456789',sign:'replacement-test-key'},profile.id);
  assert.equal(updated.profile.id,profile.id); assert.equal(updated.profile.region,'hongkong');
  assert.equal((await f.service.listProfiles()).profiles.length,1);
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:f.now()+1}),/授权已变更/);
});

test('resend preparation preserves the original profile even after disablement and does not extend its context lifetime',async()=>{
  const f=fixture();const {profile}=await connect(f),first=await prepare(f);
  await f.service.saveProfile({uid:'987654321',sign:'second-synthetic-key'});
  await f.service.saveProfile({enabled:false},profile.id);
  f.advance(10000);
  const body={requestId:randomUUID(),accountId:17,countryCode:'GB',previousTaskId:first.id};
  const second=await f.service.prepare('user-a',body);
  assert.equal(second.profileId,first.profileId);
  assert.equal((await f.store.task(second.id)).expires_at,(await f.store.task(first.id)).expires_at);
  assert.deepEqual(await f.service.prepare('user-a',body),second);
  await assert.rejects(f.service.prepare('user-a',{...body,previousTaskId:null}),/其他取码上下文/);
  const initial=await prepare(f);assert.notEqual(initial.profileId,first.profileId,'new jobs obey disablement');
  f.advance(60*60_000);
  await assert.rejects(f.service.prepare('user-a',{...body,requestId:randomUUID()}),/上下文已过期/);
});

test('resend preparation rejects another user, account, changed authorization or unavailable original profile without fallback',async()=>{
  const f=fixture();const {profile}=await connect(f),first=await prepare(f);
  const body={requestId:randomUUID(),accountId:17,countryCode:'GB',previousTaskId:first.id};
  await assert.rejects(f.service.prepare('other-user',body),error=>error.status===404);
  const originalQuery=f.businessPool.query;
  f.businessPool.query=async(sql,values)=>values[0]===18?{rows:[{id:18,email:'other@example.com',country_code:'GB',fields:{}}]}:originalQuery(sql,values);
  await assert.rejects(f.service.prepare('user-a',{...body,accountId:18}),/不属于当前账号和国家/);
  await f.service.saveProfile({uid:'987654321',sign:'second-synthetic-key'});
  const saved=await f.store.profile(profile.id);saved.health='offline';saved.failure_reason='Original client offline';await f.store.putProfile(saved);
  await assert.rejects(f.service.prepare('user-a',body),/Original client offline/);
  await f.service.saveProfile({uid:'123456789',sign:'replacement-synthetic-key'},profile.id);
  await assert.rejects(f.service.prepare('user-a',body),/授权或邮箱已变更/);
});

test('mail verification rejects wrong recipients, old mail, links and ambiguous client wall clock times',()=>{
  const since=Date.parse('2026-12-29T00:00:00Z'), now=since+3000;
  assert.equal(parseCodeMail(mail(since+2000),'test@example.com','no-reply@vinted.co.uk',since,'Asia/Shanghai',now).code,'456789');
  assert.throws(()=>parseCodeMail(mail(since),'test@example.com','no-reply@vinted.co.uk',since,'Asia/Shanghai',now),/时间/);
  assert.throws(()=>parseCodeMail(mail(since+2000,{result:'test@example.com||no-reply@vinted.co.uk||other@example.com||2026-12-29 08:00:02||Verify your email address||verification code: 456789'}),'test@example.com','no-reply@vinted.co.uk',since,'Asia/Shanghai',now),/不匹配/);
  assert.throws(()=>parseCodeMail(mail(since+2000,{result:'test@example.com||no-reply@vinted.co.uk||test@example.com||2026-12-29 08:00:02||Confirm your email||Click https://www.vinted.co.uk/confirm'}),'test@example.com','no-reply@vinted.co.uk',since,'Asia/Shanghai',now),/链接邮件/);
  assert.equal(receivedUtc('2026-12-29 08:00:02','Asia/Shanghai'),since+2000);
  assert.ok(Number.isNaN(receivedUtc('2026-10-25 01:30:00','Europe/London')));
  assert.ok(Number.isNaN(receivedUtc('2026-03-29 01:30:00','Europe/London')));
});

test('encrypted task and credential state authenticates ciphertext and requires a configured master key',async()=>{
  const key=randomBytes(32).toString('base64'), vault=createXinlanVault(key), sealed=vault.seal({value:'private-example'});
  assert.deepEqual(vault.open(sealed),{value:'private-example'});
  const damaged=Buffer.from(sealed,'base64'); damaged[30]^=1;
  assert.throws(()=>vault.open(damaged.toString('base64')),/存储不可读/);
  assert.throws(()=>createXinlanVault('wrong'),/32-byte/);
  const unconfigured=createXinlanService({authPool:{},businessPool:{},encryptionKey:''});
  await assert.rejects(unconfigured.listProfiles(),error=>error.code==='XINLAN_NOT_CONFIGURED');
});

test('PostgreSQL lock commits each dispatch write and always releases the session advisory lock',async()=>{
  const queries=[], client={async query(text,values){queries.push({text,values});return {rows:[]};},release(destroy){queries.push({release:true,destroy});}};
  const store=new XinlanPgStore({async connect(){return client;}});
  await assert.rejects(store.locked('example',async repository=>{
    await repository.putTask({id:'a',status:'ready'});throw new Error('vendor timeout');
  }),/vendor timeout/);
  assert.match(queries[0].text,/pg_advisory_lock/);
  assert.match(queries[1].text,/INSERT INTO online_auth_xinlan_tasks/);
  assert.match(queries[2].text,/pg_advisory_unlock/);
  assert.ok(!queries.some(q=>q.text==='BEGIN'),'dispatch must commit before the external request');
});

test('official receive/search transport preserves the 45-second budget and never retries uncertain requests',async()=>{
  const originalFetch=globalThis.fetch,originalTimeout=AbortSignal.timeout,durations=[];
  let calls=0;
  try{
    AbortSignal.timeout=milliseconds=>{durations.push(milliseconds);return originalTimeout(milliseconds);};
    globalThis.fetch=async()=>{calls++;return {ok:true,json:async()=>({code:7})};};
    for(const action of ['checkMail','mailReceive','mailFind','getResult','accountList','getApiInfo']){
      await callXinlan('mainland',{uid:'123',sign:'synthetic-key'},action);
    }
    assert.deepEqual(durations,[45000,45000,45000,15000,15000,15000]);
    globalThis.fetch=async()=>{calls++;throw new Error('vendor failure with synthetic-key');};
    await assert.rejects(callXinlan('mainland',{uid:'123',sign:'synthetic-key'},'checkMail'),error=>error.code==='XINLAN_TRANSPORT'&&!error.message.includes('synthetic-key'));
    assert.equal(calls,7,'one failed dispatch must not produce a hidden fallback request');
  }finally{globalThis.fetch=originalFetch;AbortSignal.timeout=originalTimeout;}
});

test('fallback sync follows original async IDs across restart, then strictly searches without another site request',async()=>{
  const f=fixture();await connect(f);const task=await prepare(f),since=f.now();
  f.state.responses=[{code:5,msg:'original-check'}, {code:7}, {code:5,msg:'sync-job'}, {code:5}, {code:0}, {code:5,msg:'search-job'},mail(since+18*60_000)];
  await f.service.code('user-a',task.id,{requestedAfter:since});
  f.advance(20*60_000);
  const body={requestedAfter:since,sync:true};
  await f.service.code('user-a',task.id,body); // finish original check before syncing
  await f.service.code('user-a',task.id,body); // dispatch one receive
  const restarted=createXinlanService({store:f.store,encryptionKey:f.key,now:f.now,
    api:async(region,auth,action,parameters)=>{
      f.calls.push({action,parameters});return f.state.responses.shift();
    }});
  for(let n=0;n<3;n++){f.advance(3000);await restarted.code('user-a',task.id,body);}
  f.advance(3000);
  const result=await restarted.code('user-a',task.id,body);
  assert.equal(result.status,'received');assert.equal(result.receipt.code,'456789');
  assert.deepEqual(f.calls.filter(c=>['checkMail','getResult','mailReceive','mailFind'].includes(c.action)).map(c=>[c.action,c.parameters.id]),
    [['checkMail',undefined],['getResult','original-check'],['mailReceive',undefined],['getResult','sync-job'],['getResult','sync-job'],['mailFind',undefined],['getResult','search-job']]);
  const search=f.calls.find(c=>c.action==='mailFind');
  assert.equal(search.parameters.sent,String(since));assert.equal(search.parameters.exmode,'1');
  assert.equal(search.parameters.email,'test@example.com');assert.equal(search.parameters.from,'no-reply@vinted.co.uk');
  assert.equal((await restarted.code('user-a',task.id,body)).status,'received');
  assert.equal(f.calls.filter(c=>c.action==='mailReceive').length,1);
});

test('empty sync is durable and concurrent retries cannot dispatch another receive or search',async()=>{
  const f=fixture();await connect(f);const task=await prepare(f),since=f.now();
  f.advance(20*60_000);f.state.responses=[{code:0},{code:7}];
  const body={requestedAfter:since,sync:true};
  await f.service.code('user-a',task.id,body);
  const results=await Promise.all([f.service.code('user-a',task.id,body),f.service.code('user-a',task.id,body)]);
  assert.ok(results.every(r=>r.status==='empty'));
  assert.equal(f.calls.filter(c=>c.action==='mailReceive').length,1);
  assert.equal(f.calls.filter(c=>c.action==='mailFind').length,1);
  assert.equal((await f.service.code('user-a',task.id,{requestedAfter:since})).status,'empty');
  const state=createXinlanVault(f.key).open((await f.store.task(task.id)).state_secret);
  assert.equal(state.syncStage,'complete');assert.ok(state.syncStartedAt&&state.syncCompletedAt);
});

test('sync search rejects old mail, another recipient and links using the original request timestamp',async()=>{
  for(const response of [mail(Date.parse('2026-12-29T00:00:00Z')),
    mail(Date.parse('2026-12-29T00:00:02Z'),{result:'test@example.com||no-reply@vinted.co.uk||other@example.com||2026-12-29 08:00:02||Verify your email||verification code: 456789'}),
    mail(Date.parse('2026-12-29T00:00:02Z'),{result:'test@example.com||no-reply@vinted.co.uk||test@example.com||2026-12-29 08:00:02||Confirm your email||Click https://www.vinted.co.uk/confirm'})]) {
    const f=fixture();await connect(f);const task=await prepare(f),body={requestedAfter:f.now(),sync:true};
    f.advance(20*60_000);f.state.responses=[{code:0},response];
    await f.service.code('user-a',task.id,body);
    assert.equal((await f.service.code('user-a',task.id,body)).status,'empty');
    assert.notEqual((await f.store.task(task.id)).status,'received');
  }
});

test('uncertain sync receive or search is not repeated after a lost response',async()=>{
  for(const action of ['mailReceive','mailFind']) {
    const f=fixture();await connect(f);const task=await prepare(f),body={requestedAfter:f.now(),sync:true};
    f.advance(20*60_000);f.state.responses=[{code:0}];
    if(action==='mailFind')await f.service.code('user-a',task.id,body);
    f.state.failSyncAction=action;
    await assert.rejects(f.service.code('user-a',task.id,body),/lost sync response/);
    await assert.rejects(f.service.code('user-a',task.id,body),err=>err.code==='XINLAN_UNCERTAIN_REQUEST');
    assert.equal(f.calls.filter(c=>c.action===action).length,1);
  }
});

test('sync cannot bypass ownership, fixed timestamp, revision or expiry checks',async()=>{
  const f=fixture();await connect(f);const task=await prepare(f),since=f.now();
  await f.service.code('user-a',task.id,{requestedAfter:since});
  await assert.rejects(f.service.code('other-user',task.id,{requestedAfter:since,sync:true}),err=>err.status===404);
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since+1,sync:true}),/不能更换/);
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since,sync:'yes'}),/参数无效/);
  await f.service.saveProfile({uid:'123456789',sign:'new-synthetic-key'},task.profileId);
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since,sync:true}),/授权已变更/);
  f.advance(60*60_000+1);
  await assert.rejects(f.service.code('user-a',task.id,{requestedAfter:since,sync:true}),/已过期/);
  assert.equal(f.calls.filter(c=>c.action==='mailReceive').length,0);
});
