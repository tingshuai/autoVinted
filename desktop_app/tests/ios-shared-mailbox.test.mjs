import test from 'node:test';
import assert from 'node:assert/strict';
import { IosAccountBridge, prepareIosMailbox } from '../dist-electron/ios-account-bridge.js';

test('iOS forwards fallback sync on the existing task without a new registration or resend',async()=>{
  const f=fixture(),bridge=new IosAccountBridge(f.db,f.job,f.service);
  const attempt=await bridge.request('attempt',{});
  await bridge.request('submission',{});await bridge.request('accepted',{username:'ios-shop'});
  const before=f.events.length;
  bridge.mailbox.timeoutMs=0;
  const result=await bridge.request('code',{email:f.row.email,requested_after:attempt.requested_at});
  assert.equal(result.code,'123456');
  const requests=f.events.slice(before).filter(e=>e[0]==='service');
  assert.equal(requests.length,1);assert.equal(requests[0][1],'/xinlan/tasks/task-1/code');
  assert.equal(requests[0][3].sync,true);
  assert.equal(requests[0][3].requestedAfter,Math.round(attempt.requested_at*1000));
  assert.equal(f.row.fields.registration_confirmed.value,'true');
});

function fixture() {
  const events = [];
  const row = {email:'ios@example.invalid',registration_route:'ios',ios_device_udid:null,
    fields:{shop_email:{value:'ios@example.invalid'},shop_status:{value:'未注册'}}};
  let active = true;
  let index = 0;
  const db = {
    async query(sql, values = []) {
      if(sql.includes('SELECT registration_task_id FROM email_accounts'))return {rows:[{registration_task_id:job.id}],rowCount:1};
      if(sql.includes('SELECT 1 FROM desktop_registration_tasks'))return {rows:[{}],rowCount:1};
      if (sql.includes('SELECT 1 FROM desktop_ios_jobs')) return {rowCount:active ? 1 : 0,rows:active ? [{}] : []};
      if (sql.includes('SELECT email,fields')) return {rowCount:1,rows:[structuredClone(row)]};
      if (sql.includes('UPDATE email_accounts SET fields=')) {
        const patch = JSON.parse(values[2]); Object.assign(row.fields,patch);
        events.push(['account-write',patch]); return {rowCount:1,rows:[{id:42}]};
      }
      if (sql.includes('SELECT 1 FROM email_accounts')) return {rowCount:0,rows:[]};
      if (sql.includes('UPDATE desktop_ios_jobs')) {events.push(['evidence',JSON.parse(values[1])]);return {rowCount:active ? 1 : 0,rows:[]};}
      return {rowCount:0,rows:[]};
    },
    async connect() {return {...this,release(){}};},
  };
  const service = { async xinlanRequest(route, method, body) {
    events.push(['service',route,method,body]);
    if(route === '/xinlan/tasks') return {id:`task-${++index}`,profileId:'same-profile',ready:true};
    return {status:'received',receipt:{code:'123456',email:row.email,recipient:row.email,
      sender:'no-reply@vinted.co.uk',requestedAfter:new Date(body.requestedAfter).toISOString(),
      receivedAt:new Date(body.requestedAfter+1).toISOString()}};
  }};
  const job = {id:'job-1',country:'GB',accountId:42,udid:'a'.repeat(40)};
  return {db,row,events,service,job,setActive:value=>{active=value;}};
}

test('iOS eligibility preflight does not access Xinlan or perform a speculative mail read', async () => {
  const f=fixture(); await prepareIosMailbox(f.db,'GB',42);
  assert.equal(f.events.length,0);
  f.row.registration_route='bit'; await prepareIosMailbox(f.db,'GB',42);
  assert.equal(f.events.length,0,'A previous route does not block preflight');
});

test('registration request prepares the shared mailbox before persisting the click timestamp', async () => {
  const f=fixture(), bridge=new IosAccountBridge(f.db,f.job,f.service);
  const attempt=await bridge.request('attempt',{});
  assert.equal(f.events[0][0],'service');
  assert.equal(f.events[0][1],'/xinlan/tasks');
  assert.equal(f.events[0][3].accountId,42);
  assert.equal(f.events[0][3].countryCode,'GB');
  assert.equal(f.events.filter(event=>event[0]==='service').length,1);
  assert.equal(Math.round(attempt.requested_at*1000),Date.parse(f.row.fields.email_code_requested_at.value));
  await bridge.request('submission',{});
  await bridge.request('accepted',{username:'ios-shop'});
  assert.equal(f.row.fields.registration_confirmed.value,'true');
  assert.equal(f.row.fields.shop_status.value,'待验证邮箱');
  const result=await bridge.request('code',{email:f.row.email,requested_after:attempt.requested_at});
  assert.match(result.code,/^\d{6}$/);
  assert.equal(f.events.filter(event=>event[0]==='service').length,2);
  assert.equal(f.events.at(-1)[0],'evidence');
  assert.equal('code' in f.events.at(-1)[1],false);
});

test('an actual resend gets a new server task linked to the same prior profile task', async () => {
  const f=fixture(), bridge=new IosAccountBridge(f.db,f.job,f.service);
  await bridge.request('attempt',{}); await bridge.request('submission',{});
  const resent=await bridge.request('resent',{});
  const prepares=f.events.filter(event=>event[0]==='service'&&event[1]==='/xinlan/tasks');
  assert.equal(prepares.length,2);
  assert.equal(prepares[1][3].previousTaskId,'task-1');
  assert.equal(resent.taskId,'task-2');
  await bridge.request('prepare-code',{});
  assert.equal(f.events.filter(event=>event[0]==='service'&&event[1]==='/xinlan/tasks').length,2);
});

test('code rejects mismatched mailbox, missing actual request, old timestamp or ended job', async () => {
  const f=fixture(), bridge=new IosAccountBridge(f.db,f.job,f.service);
  await assert.rejects(bridge.request('code',{email:'other@example.invalid',requested_after:Date.now()/1000}),/所选账号/);
  await assert.rejects(bridge.request('code',{email:f.row.email,requested_after:Date.now()/1000}),/实际请求/);
  const first=await bridge.request('attempt',{});await bridge.request('submission',{});await bridge.request('accepted',{username:'ios-shop'});
  await assert.rejects(bridge.request('code',{email:f.row.email,requested_after:first.requested_at-10}),/实际请求/);
  f.setActive(false); await assert.rejects(bridge.request('prepare-code',{}),/任务已结束/);
});

test('a desktop without local Xinlan still uses the service; missing service refuses preparation', async () => {
  const f=fixture(), bridge=new IosAccountBridge(f.db,f.job,null);
  await assert.rejects(bridge.request('prepare-code',{}),/线上服务/);
  assert.equal(f.events.length,0);
});
