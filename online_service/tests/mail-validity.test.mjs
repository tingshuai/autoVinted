import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCodeMail} from '../src/xinlan-mail.mjs';

const email='receipt@example.test',sender='no-reply@vinted.co.uk';
const requested=Date.parse('2026-12-31T12:35:59.975Z');
const received=Date.parse('2026-12-31T12:36:25Z');
const checked=Date.parse('2026-12-31T12:54:36.154Z');
const body=minutes=>`Use this code to verify your email address on Vinted:123456This one-time use code will expire in ${minutes} minutes.`;
const envelope=content=>({code:0,data:{time:received,result:`${email}||${sender}||${email}||unused||Verify your email address||${content}`}});

test('18-minute delivery observation remains usable when this mail explicitly says 30 minutes',()=>{
  const result=parseCodeMail(envelope(body(30)),email,sender,requested,'UTC',checked);
  assert.equal(result.expiresAt,new Date(requested+30*60000).toISOString());
  assert.equal(result.validForSeconds,1800);
  assert.equal(result.validitySource,'mail-body');
  assert.equal(result.expiryBasis,'request-time-conservative');
});

test('mail validity is neither guessed nor extended by delayed delivery',()=>{
  for(const content of [body(30).replace('30 minutes','minutes'),body(30)+' The code expires in 10 minutes.',body(0),body(61)]) {
    assert.throws(()=>parseCodeMail(envelope(content),email,sender,requested,'UTC',checked),
      error=>error.code==='XINLAN_CODE_VALIDITY_UNKNOWN');
  }
  assert.throws(()=>parseCodeMail(envelope(body(10)),email,sender,requested,'UTC',checked),
    error=>error.code==='XINLAN_CODE_EXPIRED');
});

test('the code-below template also carries its explicit lifetime',()=>{
  const result=parseCodeMail(envelope('Verify your email address by entering the code below on Vinted. The code expires in 30 minutes and can only be used once.\n123456'),email,sender,requested,'UTC',checked);
  assert.equal(result.validForSeconds,1800);
});
