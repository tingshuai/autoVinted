import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';

// Execute the changed source in memory; do not build or replace the running app.
async function sourceModule(name) {
  const source=await readFile(new URL(`../src-electron/${name}.ts`,import.meta.url),'utf8');
  const outputText=stripTypeScriptTypes(source,{mode:'transform'});
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}
const {parseVintedCodeMail}=await sourceModule('vinted-mail');
const {SharedXinlanMailbox,assertMailReceiptValidity}=await sourceModule('shared-mailbox');
const email='offline@example.test';
const now=Date.now(),requested=now-18*60000,received=requested+25000;
const response={code:0,data:{time:received,result:`${email}||no-reply@vinted.co.uk||${email}||unused||Verify your email||Use this code to verify your email address on Vinted:123456This one-time use code will expire in 30 minutes.`}};

test('desktop parser and shared bit/iOS validator preserve the declared 30-minute expiry',()=>{
  const receipt=parseVintedCodeMail(response,email,'no-reply@vinted.co.uk',requested,now);
  assert.equal(receipt.expiresAt,new Date(requested+30*60000).toISOString());
  assertMailReceiptValidity(receipt,now);
  assert.throws(()=>assertMailReceiptValidity(receipt,requested+30*60000),error=>error.code==='XINLAN_CODE_EXPIRED');
  assert.throws(()=>assertMailReceiptValidity({...receipt,expiryBasis:'guessed'},now),error=>error.code==='XINLAN_CODE_VALIDITY_UNKNOWN');
});

test('shared mailbox persists only diagnostic metadata and returns this code once',async()=>{
  const receipt=parseVintedCodeMail(response,email,'no-reply@vinted.co.uk',requested,now);
  const events=[],calls=[];
  const mailbox=new SharedXinlanMailbox(async payload=>{
    calls.push(payload.operation);
    return payload.operation==='prepare'?{ready:true,id:'offline-task'}:{status:'received',receipt};
  },async()=>{});
  await mailbox.prepare(email);
  const value=await mailbox.codeFor(email,{}, {requestedAfter:requested,onDiagnostic:async entry=>events.push(entry)});
  assert.equal(value,'123456');
  assert.deepEqual(calls,['prepare','code']);
  assert(events.some(event=>event.phase==='mail_receipt_accepted'&&event.validForSeconds===1800));
  assert(!JSON.stringify(events).includes('123456'));
  assert(!JSON.stringify(events).includes(email));
});

test('cached receipts without explicit expiry stop without requesting a replacement code',async()=>{
  const receipt=parseVintedCodeMail(response,email,'no-reply@vinted.co.uk',requested,now);
  delete receipt.expiresAt;
  const calls=[];
  const mailbox=new SharedXinlanMailbox(async payload=>{
    calls.push(payload.operation);
    return payload.operation==='prepare'?{ready:true,id:'offline-task'}:{status:'received',receipt};
  },async()=>{});
  await mailbox.prepare(email);
  await assert.rejects(mailbox.codeFor(email,{}, {requestedAfter:requested}),error=>error.code==='XINLAN_CODE_VALIDITY_UNKNOWN');
  assert.deepEqual(calls,['prepare','code']);
});
