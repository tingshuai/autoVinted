import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRegistrationRejection } from '../dist-electron/registration-rejection.js';
import { cleanupUnregisteredWindow, assertUnregisteredCleanupProof } from '../dist-electron/unregistered-cleanup.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { registrationEligibility } from '../dist-electron/registration-eligibility.js';

const owner = { country: 'GB', row: 1, windowId: 'bound-one', deviceId: 'device-one' };
const submittedAt = '2026-12-29T14:37:02.739Z';
const refusal = { status: 403, path: '/web/api/auth/email-register', at: submittedAt };
function proven() {
  return classifyRegistrationRejection({ status: 'session blocked', remark: 'live blocked registration page',
    attemptedUsername: 'uncertain', registrationSubmittedAt: submittedAt }, refusal, '/member/register/email');
}
function account() { return { registration_route: 'bit', bitbrowser_window_id: owner.windowId,
  bitbrowser_device_id: owner.deviceId, fields: registrationFieldPatch(proven()) }; }

test('only this registration endpoint refusal plus the terminal registration page permits unregistered cleanup', () => {
  assert.equal(proven().status, '未注册');
  assert.equal(proven().registrationUnregistered, true);
  const result = { status: 'session blocked', remark: '', registrationSubmittedAt: submittedAt };
  for (const [response, path, registered] of [[undefined,'/member/register/email'], [{...refusal,status:200},'/member/register/email'],
    [{...refusal,path:'/analytics'},'/member/register/email'], [refusal,'/settings/account'], [refusal,'/users/verification/email_code'],
    [refusal,'/member/register/email',true]]) {
    assert.equal(classifyRegistrationRejection(result, response, path, registered).registrationUnregistered, undefined);
  }
  for (const status of ['未知','验证邮箱失败','待验证邮箱','正常']) {
    assert.equal(classifyRegistrationRejection({...result,status}, refusal, '/member/register/email').registrationUnregistered, undefined);
  }
  assert.equal(classifyRegistrationRejection({...result,submitted:true}, refusal, '/member/register/email').registrationUnregistered, undefined);
  assert.equal(classifyRegistrationRejection({...result,preserveStatus:true}, refusal, '/member/register/email').registrationUnregistered, undefined);
  assert.throws(() => registrationFieldPatch({...proven(),registrationResponseStatus:200}), /禁止删除窗口/);
  const patch = registrationFieldPatch(proven());
  assert.equal(patch.registration_confirmed, undefined);
  assert.equal(patch.shop_password, undefined);
  assert.equal(registrationEligibility(patch), 'eligible', 'A proven rejection allows explicit retry independently of cleanup');
});

test('accepted, existing, foreign, stale and incomplete account evidence blocks every destructive operation', () => {
  assert.doesNotThrow(() => assertUnregisteredCleanupProof(account(), owner));
  for (const change of [{registration_confirmed:'true'}, {shop_status:'待验证邮箱'}, {shop_name:'already-known'},
    {shop_password:'existing'}, {registration_response_status:'500'}, {registration_response_path:'/other'},
    {registration_cleanup_submission_at:'other-attempt'}, {registration_unregistered_confirmed:'false'}]) {
    const a = account(); Object.assign(a.fields,Object.fromEntries(Object.entries(change).map(([key,value])=>[key,{value}])));
    assert.throws(() => assertUnregisteredCleanupProof(a, owner));
  }
  assert.throws(() => assertUnregisteredCleanupProof({...account(),bitbrowser_device_id:'another-device'},owner));
  assert.throws(() => assertUnregisteredCleanupProof({...account(),bitbrowser_window_id:'other-window'},owner));
});

function fixture({ deleteFailure = false, timeoutAfterDeletion = false, readFailure = false } = {}) {
  const current = account(), calls = [];
  let present = true;
  const db = { async query(sql, values) {
    if (sql.startsWith('SELECT fields')) return {rows:[structuredClone(current)],rowCount:1};
    if (sql.startsWith('SELECT 1')) return {rows:[],rowCount:0};
    if (sql.startsWith('UPDATE email_accounts SET bitbrowser_window_id=NULL')) {
      calls.push('unbind'); assert.equal(present,false);
      if (readFailure) throw new Error('Online persistence unavailable');
      current.bitbrowser_window_id=null;current.bitbrowser_device_id=null;
      Object.assign(current.fields,JSON.parse(values[4])); return {rows:[{id:1}],rowCount:1};
    }
    if (sql.startsWith('DELETE FROM desktop_network_windows')) {calls.push('release'); return {rows:[],rowCount:1};}
    if (sql.startsWith('UPDATE email_accounts SET fields=')) {calls.push('failure-note'); return {rows:[],rowCount:1};}
    assert.fail(sql);
  } };
  const api = {
    async list() { return present ? [{id:'unrelated'},{id:owner.windowId}] : [{id:'unrelated'}]; },
    async pids(id) { assert.equal(id,owner.windowId); return null; },
    async close() { assert.fail('Already closed profile must not be closed again'); },
    async post(route,payload) {
      calls.push('delete');assert.equal(route,'/browser/delete');assert.deepEqual(payload,{id:owner.windowId});
      if (deleteFailure) throw new Error('Delete refused');
      present=false;if(timeoutAfterDeletion)throw new Error('Delete acknowledgement timed out');
    },
  };
  return { db,api,calls,current };
}

test('delete only the owned profile, verify absence, then unbind online, release and recover idempotently',async()=>{
  const f=fixture();
  await cleanupUnregisteredWindow(f.db,f.api,owner);
  assert.deepEqual(f.calls,['delete','unbind','release']);
  assert.equal(f.current.fields.registration_cleanup_state.value,'deleted');
  assert.equal(f.current.fields.registration_submitted_at.value,submittedAt);
  assert.equal((await cleanupUnregisteredWindow(f.db,f.api,owner)).recovered,true);
  assert.deepEqual(f.calls,['delete','unbind','release']);
});

test('failed deletion or failed online persistence never reports unbound or releases its lease',async()=>{
  for(const mode of [{deleteFailure:true},{readFailure:true}]){
    const f=fixture(mode);await assert.rejects(cleanupUnregisteredWindow(f.db,f.api,owner));
    assert.equal(f.current.bitbrowser_window_id,owner.windowId);
    assert.ok(!f.calls.includes('release'));assert.equal(f.calls.at(-1),'failure-note');
  }
  const f=fixture({timeoutAfterDeletion:true});await cleanupUnregisteredWindow(f.db,f.api,owner);
  assert.equal(f.calls.filter(x=>x==='delete').length,1,'Resolve uncertain delete by readback, not a second deletion');
});
