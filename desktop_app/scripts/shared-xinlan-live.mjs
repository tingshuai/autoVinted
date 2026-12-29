// Explicit live acceptance: reuse the operator-authorized local legacy connection.
// Does not request mail, write mailbox accounts, register, or submit verification.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {RemotePool} from '../dist-electron/remote-db.js';

const credentialFile=process.env.XINLAN_SHARED_LIVE_AUTH_FILE;
const operatorFile=process.env.AUTOVINTED_OPERATOR_PASSWORD_FILE;
const evidenceDirectory=process.env.XINLAN_SHARED_LIVE_EVIDENCE_DIR;
assert.ok(credentialFile && operatorFile && evidenceDirectory,'Provide authorized credential file paths and evidence directory');
const authorization=JSON.parse(await readFile(credentialFile,'utf8'));
const password=(await readFile(operatorFile,'utf8')).trim();
const endpoint='https://43.139.54.101/api/v1';
const first=new RemotePool(endpoint), second=new RemotePool(endpoint);
try {
  await first.login('operator',password);
  await second.login('operator',password);
  const before=await first.xinlanRequest('/xinlan/profiles');
  const name='共享心蓝';
  const existing=before.profiles.find(profile=>profile.name===name);
  assert.ok(existing || before.profiles.length===0,'Existing profiles require explicit selection; do not overwrite another connection');
  const {profile}=await first.xinlanRequest(existing?`/xinlan/profiles/${existing.id}`:'/xinlan/profiles',existing?'PATCH':'POST',{
    name,uid:String(authorization.uid),sign:String(authorization.sign),
    region:authorization.base?.includes('authhk')?'hongkong':'mainland',
    clientTimezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  assert.equal(profile.health,'available','The real online client must respond, not just authorization metadata');
  assert.ok(!('uid' in profile) && !('sign' in profile) && !('secret_blob' in profile));
  const readSecond=async()=> (await second.xinlanRequest('/xinlan/profiles')).profiles.find(p=>p.id===profile.id);
  assert.equal((await readSecond()).id,profile.id);
  await first.xinlanRequest(`/xinlan/profiles/${profile.id}`,'PATCH',{enabled:false});
  assert.equal((await readSecond()).enabled,false);
  await first.xinlanRequest(`/xinlan/profiles/${profile.id}`,'PATCH',{enabled:true});
  assert.equal((await readSecond()).enabled,true);
  const final=(await second.xinlanRequest('/xinlan/profiles')).profiles;
  assert.equal(final.length,existing?before.profiles.length:before.profiles.length+1);
  const evidence={checkedAt:new Date().toISOString(),endpoint,profile:final.find(p=>p.id===profile.id),
    realVendorClientConfirmed:true,independentAuthenticatedSessions:2,sharedStateReadback:true,
    disableReadback:true,reenableReadback:true,mailRequested:false,mailboxWritten:false,
    automaticUiCredentialCaptureTested:false,legacyAuthorizedConnectionReused:true};
  await mkdir(evidenceDirectory,{recursive:true});
  await writeFile(`${evidenceDirectory}/live-shared-profile.json`,JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence));
} finally {await Promise.all([first.end(),second.end()]);}
