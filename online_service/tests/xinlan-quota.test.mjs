import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyXinlanQuota} from '../src/xinlan-quota.mjs';

// Synthetic examples only: these do not establish a real vendor error code.
test('explicit service error text identifies MS-helper quota without guessing numeric codes',()=>{
  for(const code of [2,19,701]){
    assert.deepEqual(classifyXinlanQuota({code,msg:'MS邮箱辅助插件调用次数已用完，请充值'}),{
      scope:'ms_helper',code:'XINLAN_QUOTA_EXHAUSTED',message:'心蓝 MS 邮箱辅助插件额度不足，请充值后继续邮箱验证。'});
  }
  assert.equal(classifyXinlanQuota({code:3,msg:'HTTP API 返回：MS 邮箱辅助插件额度不足'}).scope,'ms_helper');
});

test('HTTP API quota and unscoped quota remain distinct from the MS-helper counter',()=>{
  assert.equal(classifyXinlanQuota({code:9,errorMessage:'HTTP API 插件调用次数不足，请充值'}).scope,'http_api');
  assert.equal(classifyXinlanQuota({code:9,error:'HTTP API credits exhausted'}).scope,'http_api');
  assert.equal(classifyXinlanQuota({code:9,msg:'可用次数已经耗尽'}).scope,'unknown');
  assert.equal(classifyXinlanQuota({code:9,msg:'MS辅助插件和HTTP API插件额度不足'}).scope,'unknown');
});

test('a successful envelope can contain an explicitly failed result object or framed error text',()=>{
  for(const result of [
    {status:'failed',message:'MS邮箱辅助插件剩余次数不足'},
    {success:false,msg:'MS邮箱辅助插件额度不足'},
    {error:{message:'MS邮箱辅助插件调用次数用尽'}},
    'Error: MS邮箱辅助插件次数不足',
    'MS邮箱辅助插件调用失败：次数不足',
  ])assert.equal(classifyXinlanQuota({code:0,data:{result}})?.scope,'ms_helper');
});

test('async task identifiers, no-match and ordinary operational errors are not quota evidence',()=>{
  for(const response of [
    null,{}, {code:5,msg:'123456'}, {code:5,msg:'MS邮箱辅助插件额度不足'},
    {code:7,msg:'未找到匹配的新邮件'}, {code:0,msg:'Done'},
    {code:3,msg:'授权失效'}, {code:4,msg:'客户端未在线'}, {code:9,msg:'接口调用失败'},
    {code:9,msg:'尚未收到当前邮箱本次请求的数字验证码'},
    {code:9,msg:'本次收信已达到查询次数上限'}, {code:9,msg:'rate limit: quota exhausted'},
    {code:9,msg:'邮箱容量不足'}, {code:9,msg:'mailbox quota exhausted'},
    {code:9,msg:'不是MS邮箱辅助插件额度不足'}, {code:9,msg:'MS辅助插件额度不足问题已解决'},
  ])assert.equal(classifyXinlanQuota(response),null,JSON.stringify(response));
});

test('metadata counters and remaining zero alone never block normal mail receiving',()=>{
  for(const response of [
    {code:0,data:{times:300,maxTimes:300}},
    {code:0,data:{msHelperRemaining:0}},
    {code:0,msg:'MS邮箱辅助插件剩余次数：0'},
    {code:0,msg:'HTTP API used=300, limit=300'},
  ])assert.equal(classifyXinlanQuota(response),null);
});

test('normal mail bodies, subjects, and unframed result strings are never scanned',()=>{
  const content='MS邮箱辅助插件额度不足，请充值';
  const mail=`example@example.invalid||sender@example.invalid||example@example.invalid||2026-12-30 10:00:00||${content}||${content}`;
  for(const response of [
    {code:0,data:{result:mail}},
    {code:0,msg:content,data:{result:mail}},
    {code:0,data:{result:content}},
    {code:0,data:{result:{subject:content,body:content,message:content}}},
    {code:0,subject:content,body:content,data:{subject:content,body:content}},
    {code:0,data:{result:'Subject: Error: MS邮箱辅助插件次数不足'}},
    {code:0,data:{result:'<p>Error: MS邮箱辅助插件次数不足</p>'}},
  ])assert.equal(classifyXinlanQuota(response),null);
});

test('safe classified messages never echo vendor text or credentials',()=>{
  const result=classifyXinlanQuota({code:701,error:{message:'MS邮箱辅助插件次数不足；sign=synthetic-secret&uid=123456'}});
  assert.equal(result.scope,'ms_helper');
  assert.doesNotMatch(JSON.stringify(result),/synthetic-secret|123456|sign=/);
});
