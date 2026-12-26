import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVintedCodeMail } from '../dist-electron/vinted-mail.js';
const email='fixture@outlook.com', sender='no-reply@vinted.co.uk';
const now=Date.now(), since=now-60000;
const body='Use this code to verify your email address on Vinted:123456This one-time use code will expire in 30 minutes.';
const receipt=(overrides={})=>({code:0,data:{result:`${email}||Team Vinted<${sender}>||${email}<${email}>||2026-12-24 16:46:06||Verify your email||${body}`,time:now,...overrides}});
test('actual Vinted text format extracts digits joined to following prose',()=>{
  assert.equal(parseVintedCodeMail(receipt(),email,sender,since,now).code,'123456');
  assert.throws(()=>parseVintedCodeMail(receipt({result:receipt().data.result.replace('Verify your email','A different notification')}),email,sender,since,now),/主题/);
});
test('reject wrong mailbox, sender, recipient, old mail and incomplete receipts',()=>{
  for(const value of [receipt({result:receipt().data.result.replace(email,'other@outlook.com')}),receipt({result:receipt().data.result.replace(sender,'attacker@example.test')}),receipt({result:receipt().data.result.replace(`${email}<${email}>`,'other@outlook.com')}),receipt({time:since-1}),receipt({time:since}),receipt({time:NaN}),receipt({result:'123456'})]) assert.throws(()=>parseVintedCodeMail(value,email,sender,since,now));
  assert.equal(parseVintedCodeMail(receipt({time:since+1}),email,sender,since,now).code,'123456');
});
test('confirmation link mail and unrelated or conflicting numbers are never codes',()=>{
  const prefix=`${email}||${sender}||${email}||unused||Confirm your email address||`;
  assert.throws(()=>parseVintedCodeMail(receipt({result:prefix+'Confirm your email. Order 123456'}),email,sender,since,now),/链接邮件/);
  assert.throws(()=>parseVintedCodeMail(receipt({result:prefix+body+' verification code:654321'}),email,sender,since,now),/唯一/);
});
test('missing API timestamp uses the local client receipt time and rejects invalid time',()=>{
  const local=new Date(2026,11,24,16,46,6).getTime();
  assert.equal(parseVintedCodeMail(receipt({time:undefined}),email,sender,local-1000,local+1000).code,'123456');
  assert.throws(()=>parseVintedCodeMail(receipt({time:undefined,result:receipt().data.result.replace('2026-12-24 16:46:06','invalid')}),email,sender,local-1000,local+1000),/时间/);
});
