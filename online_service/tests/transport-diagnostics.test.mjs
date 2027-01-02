import test from 'node:test';
import assert from 'node:assert/strict';
import {callXinlan} from '../src/xinlan.mjs';

test('vendor HTTP failure retains status and response stage without leaking authorization',async()=>{
  const fetch=globalThis.fetch;
  globalThis.fetch=async()=>({ok:false,status:503});
  try {
    await assert.rejects(callXinlan('mainland',{uid:'private-user',sign:'private-sign'},'checkMail',
      {email:'private@example.test'},{taskId:'offline-task',requestId:'offline-request'}),error=>{
      assert.equal(error.code,'XINLAN_TRANSPORT');
      assert.equal(error.diagnostics.httpStatus,503);
      assert.equal(error.diagnostics.phase,'http_response');
      const detail=JSON.stringify(error.diagnostics);
      assert(!detail.includes('private-sign'));assert(!detail.includes('private@example.test'));
      return true;
    });
  } finally {globalThis.fetch=fetch;}
});

test('vendor timeout retains safe transport cause and redacts its original error stack',async()=>{
  const fetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw Object.assign(new Error('private-sign private@example.test'),
    {cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});};
  try {
    await assert.rejects(callXinlan('mainland',{uid:'private-user',sign:'private-sign'},'checkMail',
      {email:'private@example.test'}),error=>{
      assert.equal(error.diagnostics.phase,'connect');
      assert.equal(error.diagnostics.causeCode,'UND_ERR_CONNECT_TIMEOUT');
      assert(!error.diagnostics.errorStack.includes('private-sign'));
      assert(!error.diagnostics.errorStack.includes('private@example.test'));
      return true;
    });
  } finally {globalThis.fetch=fetch;}
});
