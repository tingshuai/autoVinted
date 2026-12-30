import test from 'node:test';
import assert from 'node:assert/strict';
import {loginAfterExistingAccount} from '../src-electron/existing-account-login.ts';

const rejected = {status:'未知', remark:'邮箱已注册', registrationConfirmed:true,
  registrationRejected:'email-already-registered', attemptedUsername:'new-candidate'};

test('saves existing-account evidence before logging in with the saved store password', async () => {
  const calls=[];
  const result=await loginAfterExistingAccount(rejected,'saved-store-password',async r=>calls.push(['save',r]),async password=>{
    calls.push(['login',password]);
    return {status:'待验证手机号',remark:'受保护设置已确认邮箱',username:'actual-shop'};
  });
  assert.equal(calls[0][0],'save');
  assert.deepEqual(calls[1],['login','saved-store-password']);
  assert.equal(result.registrationConfirmed,true);
  assert.equal(result.status,'待验证手机号');
  assert.equal(result.username,'actual-shop');
  assert.equal(result.attemptedUsername,undefined);
  assert.equal(result.submitted,false);
});

test('missing credentials or failed verification never uses the new candidate or erases the evidence', async () => {
  const saved=[];
  const result=await loginAfterExistingAccount(rejected,undefined,async r=>saved.push(r),async password=>{
    assert.equal(password,undefined);
    throw new Error('账号归属无法核实');
  });
  assert.equal(saved.length,1);
  assert.equal(result.registrationConfirmed,true);
  assert.equal(result.status,'未知');
  assert.match(result.remark,/无法核实/);
  assert.equal(result.shopPassword,undefined);
  assert.equal(result.attemptedUsername,undefined);
});

test('unrelated registration results never start login or save early', async () => {
  const result={status:'注册失败',remark:'其他错误'};
  assert.equal(await loginAfterExistingAccount(result,'pw',()=>assert.fail(),()=>assert.fail()),result);
});
