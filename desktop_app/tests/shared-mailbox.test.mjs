import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedXinlanMailbox } from '../dist-electron/shared-mailbox.js';
import { planEmailImport, verifyArchivedEmails } from '../dist-electron/email-import.js';

const since = Date.now() - 10000;
const email = 'fixture@outlook.com';
const receipt = {code:'123456',email,sender:'no-reply@vinted.co.uk',recipient:email,
  receivedAt:new Date(since+1000).toISOString(),requestedAfter:new Date(since).toISOString()};

test('shared mailbox requires preparation, fixes one task and follows pending results', async () => {
  const calls=[]; let pending=true; let pageChecks=0;
  const mailbox=new SharedXinlanMailbox(async payload=>{
    calls.push(payload);
    if(payload.operation==='prepare')return {id:'task-1',ready:true};
    if(pending){pending=false;return {status:'pending'};}
    return {status:'received',receipt};
  },async()=>{});
  await assert.rejects(mailbox.codeFor(email,{}, {requestedAfter:since}),/准备/);
  await mailbox.prepare(' Fixture@outlook.com ');
  await mailbox.prepare(email);
  assert.equal(calls.length,1);
  const code=await mailbox.codeFor(email, {pass:'must-not-transmit'}, {requestedAfter:since,checkPage:async()=>{pageChecks++;}});
  assert.equal(code,'123456');
  assert.ok(pageChecks >= 2);
  assert.deepEqual(calls.slice(1).map(x=>x.taskId),['task-1','task-1']);
  assert.ok(!JSON.stringify(calls).includes('must-not-transmit'));
});

test('shared mailbox rejects old, wrong-address and wrong-sender receipts', async () => {
  for(const changes of [{email:'other@outlook.com'},{recipient:'other@outlook.com'},
    {sender:'attacker@example.test'},{receivedAt:new Date(since).toISOString()},{receivedAt:'invalid'}, {code:'link'}]) {
    const mailbox=new SharedXinlanMailbox(async p=>p.operation==='prepare'?{id:'task-1',ready:true}:{status:'received',receipt:{...receipt,...changes}},async()=>{});
    await mailbox.prepare(email);
    await assert.rejects(mailbox.codeFor(email,{}, {requestedAfter:since}),/回执/);
  }
});

test('page block stops pending polling without requesting another code', async()=>{
  let codeCalls=0;
  const mailbox=new SharedXinlanMailbox(async p=>{
    if(p.operation==='prepare')return {id:'task-1',ready:true};
    codeCalls++;return {status:'pending'};
  },async()=>{});
  await mailbox.prepare(email);
  await assert.rejects(mailbox.codeFor(email,{}, {requestedAfter:since,checkPage:async()=>{throw new Error('session blocked');}}),/blocked/);
  assert.equal(codeCalls,0);
});

test('page block is detected while a single remote request is still in flight',async()=>{
  let codeCalls=0, checks=0, resolveRequest;
  const mailbox=new SharedXinlanMailbox(async p=>{
    if(p.operation==='prepare')return {id:'task-1',ready:true};
    codeCalls++;return new Promise(resolve=>{resolveRequest=resolve;});
  },async()=>{});
  await mailbox.prepare(email);
  await assert.rejects(mailbox.codeFor(email,{}, {requestedAfter:since,checkPage:async()=>{
    if(++checks >= 2)throw new Error('session blocked during remote request');
  }}),/blocked during/);
  assert.equal(codeCalls,1);
  resolveRequest({status:'received',receipt});
});

test('archived pending heart-blue batch is reused without reading old inventory flags',async()=>{
  const calls=[];
  const client={query:async(sql)=>{calls.push(sql);return {rows:[{id:'7',filename:'original.txt',xinlan_sync_state:'pending'}]};}};
  const plan=await planEmailImport(client,'GB',{source:Buffer.from('fixture'),unique:new Map([[email,{}]]),repeated:0});
  assert.equal(plan.kind,'skip');
  assert.equal(plan.batch.id,'7');
  assert.equal(calls.length,1);
});

test('online readback fails if a target mailbox is missing or archived bytes differ',async()=>{
  await assert.rejects(verifyArchivedEmails({query:async()=>({rows:[]})},'GB',[email]),/不完整/);
  const client={query:async sql=>({rows:sql.includes('source_contents')
    ?[{source_contents:Buffer.from('wrong'),email_count:1,account_count:1}]:[{email}]})};
  await assert.rejects(verifyArchivedEmails(client,'GB',[email],{
    id:1,source:Buffer.from('original'),count:1,deviceId:'3b72dede-a425-4a90-bb0b-f7067bfd3286',
  }),/不一致/);
});

test('a new batch must read back with its originating device', async () => {
  const expected = { id: 1, source: Buffer.from('fixture'), count: 1, deviceId: '3b72dede-a425-4a90-bb0b-f7067bfd3286' };
  for (const deviceId of [null, '0fcb9c8f-19a3-4321-8345-509ea0a7e561', expected.deviceId]) {
    const client = { query: async sql => ({ rows: sql.includes('source_contents')
      ? [{ source_contents: expected.source, email_count: 1, account_count: 1, import_device_id: deviceId }] : [{ email }] }) };
    const readback = verifyArchivedEmails(client, 'GB', [email], expected);
    if (deviceId === expected.deviceId) await readback;
    else await assert.rejects(readback, /不一致/);
  }
});
