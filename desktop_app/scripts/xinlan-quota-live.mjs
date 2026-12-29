// Authorized live quota study: one mailbox preparation, no receive/register/delete action.
// Run inside db.client.Recorder; provide the loopback recorder URL and live run ID below.
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareEmailSource } from '../dist-electron/email-import.js';
import { MAIL_FIELDS,parseCodeMail } from '../../online_service/src/xinlan-mail.mjs';

const required = key => {const value=process.env[key];if(!value)throw new Error('Missing required '+key);return value;};
const inputFile=required('XINLAN_QUOTA_TEST_FILE');
const authFile=required('XINLAN_QUOTA_AUTH_FILE');
const evidenceDirectory=required('XINLAN_QUOTA_EVIDENCE_DIR');
const passwordFile=required('XINLAN_QUOTA_OPERATOR_PASSWORD_FILE');
const profileId=required('XINLAN_QUOTA_PROFILE_ID');
// Zero-based index in prepareEmailSource.unique. Explicit selection also supports
// repeating the preparation measurement with the same now-existing mailbox.
const requestedIndexText=process.env.XINLAN_QUOTA_TEST_MAIL_INDEX??process.env.TEST_MAIL_INDEX;
if(requestedIndexText!==undefined&&!/^\d+$/.test(requestedIndexText))throw new Error('Test mailbox index must be a zero-based integer');
const requestedIndex=requestedIndexText===undefined?undefined:Number(requestedIndexText);
if(requestedIndex!==undefined&&!Number.isSafeInteger(requestedIndex))throw new Error('Test mailbox index is too large');
const receiveOnly=process.env.XINLAN_QUOTA_MODE==='receive-only';
const recorderUrl=required('XINLAN_QUOTA_RECORDER_URL');
const runId=required('XINLAN_QUOTA_RECORDER_RUN_ID');
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(recorderUrl))throw new Error('Recorder must use explicit loopback HTTP');
if(!/^[0-9a-f-]{36}$/i.test(profileId) || !/^[0-9a-f-]{36}$/i.test(runId))throw new Error('Invalid opaque test reference');
const onlineBase='https://43.139.54.101/api/v1';
const regions={mainland:'https://bsh.bhdata.com:30015/bhmailer',hongkong:'https://authhk.bhdata.com:30015/bhmailer'};
const utc=()=>new Date().toISOString();
let sequence=0,token,authorization,base,originalEnabled,paused=false,nonMetadataRequests=0;
const measurements=[];
const summary={runId,startedAt:utc(),country:'GB',scope:receiveOnly?'one-existing-mailbox-receive-probe':'one-mailbox-preparation-only',sourceIndexBase:0,
  limitations:['Visible shared-service tasks are checked and this shared profile is paused. Other old clients using the API directly cannot be proven idle. Deltas are observed counter changes, not an independently proven exclusive billing attribution.'],measurements};
async function recorder(route,method='GET',body){
  const response=await fetch(recorderUrl+route,{method,headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Recorder unavailable');return response.json();
}
async function step(action,operation,metadata={}){
  const id=randomUUID(),started=Date.now();
  await recorder('/steps','POST',{id,run_id:runId,seq:++sequence,action,status:'running',started_at:utc(),metadata_json:metadata});
  try{
    const result=await operation();
    await recorder('/steps/'+id,'PATCH',{status:result.stepStatus??'passed',ended_at:utc(),duration_ms:Date.now()-started,evidence_json:result.evidence??{},
      ...(result.stepStatus==='failed'?{error_type:'OfficialOperationResult',error_message:'Official operation did not return business success; readback remains the authority'}:{})});
    return result.value;
  }catch(error){
    await recorder('/steps/'+id,'PATCH',{status:'failed',ended_at:utc(),duration_ms:Date.now()-started,error_type:error.name,error_message:error.safeMessage??'Operation failed; no raw vendor data or credential-bearing request was recorded'});
    throw error;
  }
}
function failure(message){const error=new Error(message);error.safeMessage=message;return error;}
async function online(route,method='GET',body){
  let response;
  try{response=await fetch(onlineBase+route,{method,headers:{...(body?{'content-type':'application/json'}:{}),...(token?{authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});}
  catch{throw failure('Official online service transport failed');}
  if(!response.ok)throw failure('Official online service returned HTTP '+response.status);
  try{return await response.json();}catch{throw failure('Official online service response was not valid JSON');}
}
async function raw(action,parameters={}){
  if(action!=='getApiInfo'){
    if(nonMetadataRequests+(summary.previousNonMetadataRequests??0)>=20)throw failure('Probe reached the twenty-request non-metadata limit');
    nonMetadataRequests++;
  }
  const query=new URLSearchParams({uid:authorization.uid,sign:authorization.sign,t:String(Date.now()),...parameters});
  try{
    const response=await fetch(base+'/'+action+'?'+query,{method:'GET',headers:{'User-Agent':'AutoVinted-Live-Quota-Study'},signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!response.ok)throw failure('Official mailbox API HTTP '+response.status);
    const result=await response.json();
    if(!Number.isSafeInteger(result?.code))throw failure('Official mailbox API returned an invalid business response');
    return result;
  }catch(error){if(error.safeMessage)throw error;throw failure('Official mailbox API transport failed or timed out');}
}
async function usage(){
  const result=await raw('getApiInfo');
  if(result.code!==0 || String(result.data?.uid)!==authorization.uid || !Number.isSafeInteger(result.data?.times) || !Number.isSafeInteger(result.data?.maxTimes))throw failure('Usage metadata or authorization identity could not be verified');
  return {at:utc(),used:result.data.times,limit:result.data.maxTimes};
}
async function safeUsage(){try{return await usage();}catch{return {at:utc(),unavailable:true};}}
async function measured(action,parameters={},context={}){
  return step('Measure official '+action,async()=>{
    const before=await usage();let response,error;
    try{response=await raw(action,parameters);}catch(caught){error=caught;}
    const after=await safeUsage();await delay(5000);const delayed=await safeUsage();
    const entry={...context,action,before,after,delayed,businessCode:response?.code??null,
      outcome:response?.code===0?'completed':response?.code===5?'pending':response?.code===7?'no_match':'error',
      operationError:error?.safeMessage??null,delta:Number.isSafeInteger(delayed.used)?delayed.used-before.used:null,
      immediateDelta:Number.isSafeInteger(after.used)?after.used-before.used:null,observedTotal:delayed.used??null};
    measurements.push(entry);
    await writeFile(path.join(evidenceDirectory,'measurements.json'),JSON.stringify(measurements,null,2));
    return {value:{response,error},evidence:entry,stepStatus:error||![0,5,7].includes(response?.code)?'failed':'passed'};
  },context);
}
async function completeInventory(phase){
  const emails=new Set();let total;
  for(let page=1;page<=1000;page++){
    const {response,error}=await measured('accountList',{page:String(page),top:'1000'},{phase,page});
    if(error)throw error;
    if(response.code!==0)throw failure('Mailbox inventory returned business code '+response.code);
    const rows=response.data?.value,count=response.data?.total;
    if(!Array.isArray(rows)||!Number.isSafeInteger(count)||count<0||(total!==undefined&&total!==count))throw failure('Mailbox inventory was incomplete or changed during pagination');
    total=count;
    for(const row of rows){const address=typeof row.email==='string'?row.email.trim().toLowerCase():'';if(!address||emails.has(address))throw failure('Mailbox inventory was not unique and complete');emails.add(address);}
    if(emails.size===total)return emails;
    if(!rows.length||emails.size>total)break;
  }
  throw failure('Mailbox inventory was incomplete');
}
function credentials(account){
  const parameters={email:account.shop_email.value.trim().toLowerCase()};
  if(account.shop_email_password.value)parameters.pass=account.shop_email_password.value;
  const oauth=String(account.login_credentials.value??'').trim();
  if(oauth.startsWith('M.C')||oauth.length>=120){
    const uuid=oauth.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
    parameters.refreshtoken=uuid?oauth.replace(new RegExp(`----+${uuid}$`),'').replace(/----+$/,''):oauth;
    if(uuid)parameters.clientid=uuid;
  }
  if(account.two_factor_auth.value)parameters.tfakey=account.two_factor_auth.value;
  if(account.recovery_email.value)parameters.proofemail=account.recovery_email.value;
  if(!parameters.pass&&!parameters.refreshtoken)throw failure('Selected test mailbox has no usable mailbox credentials');
  return parameters;
}
function mailboxProblem(payload){
  const code=payload?.code;
  if(code===4)return 'Official API reports the heartblue client offline (business code 4)';
  if(code===3)return 'Official API authorization was rejected (business code 3)';
  const text=[payload?.msg,typeof payload?.data?.result==='string'?payload.data.result:''].join(' ');
  if(/invalid_grant|refresh.?token.*(?:invalid|expired)|令牌.*(?:失效|过期)|OAuth.*(?:失败|invalid)/i.test(text))return 'Selected mailbox OAuth authorization was rejected or expired';
  if(/密码.*(?:错|无效|失败)|(?:incorrect|invalid).{0,12}(?:password|credential)|(?:password|credential).{0,20}(?:incorrect|invalid)|登录失败|login.{0,20}fail|authentication.{0,20}(?:fail|unsuccess)/i.test(text))return 'Selected mailbox authentication failed; this does not prove the whole heartblue account is offline';
  if(/账号.*(?:不存在|未导入)|邮箱.*(?:不存在|未导入)|(?:account|mailbox).{0,20}not.{0,8}(?:exist|found)/i.test(text))return 'Selected mailbox was not found by the official operation';
  if(![0,5,7].includes(code))return 'Official mailbox operation failed with business code '+code;
  return null;
}
async function receiveProbe(email){
  let probeStarted=Date.now();
  summary.receiveProbeStartedAt=new Date(probeStarted).toISOString();
  summary.siteVerificationRequested=false;summary.currentRequestCodeSuccess=false;
  if(process.env.XINLAN_QUOTA_RECEIVE_CONTEXT){
    const prior=JSON.parse(await readFile(process.env.XINLAN_QUOTA_RECEIVE_CONTEXT,'utf8'));
    if(prior.selectedMailboxSha256!==summary.selectedMailboxSha256||!prior.measurements?.some(m=>m.action==='mailReceive')||prior.siteVerificationRequested!==false)throw failure('Previous receive context does not match this mailbox-only probe');
    probeStarted=Date.parse(prior.receiveProbeStartedAt);
    if(!Number.isFinite(probeStarted)||probeStarted>Date.now()||Date.now()-probeStarted>3600000)throw failure('Previous receive context timestamp is unavailable or too old');
    summary.previousReceiveRunId=prior.runId;summary.previousNonMetadataRequests=prior.nonMetadataRequests;
    summary.receiveResult=prior.receiveResult??{status:'unknown_transport',businessCode:null,
      reason:'The original mailReceive request had no confirmed response and was not resent',actualNewMessageDeliveryProven:false};
  }else{
    const sync=await measured('mailReceive',{email},{phase:'receive_mailbox',task:'mailReceive'});
    if(sync.error)throw sync.error;
    let receive=sync.response;
    const receiveTaskId=receive.code===5&&typeof receive.msg==='string'?receive.msg:null;
    if(receive.code===5&&!receiveTaskId)throw failure('Official receive operation returned no usable async task identifier');
    for(let attempt=1;receive.code===5&&attempt<=8;attempt++){
      await delay(3000);
      const result=await measured('getResult',{id:receiveTaskId},{phase:'receive_poll',task:'mailReceive',attempt,originalVendorTask:true});
      if(result.error)throw result.error;receive=result.response;
    }
    const receiveError=mailboxProblem(receive);
    summary.receiveResult={businessCode:receive.code,status:receiveError?'failed':receive.code===5?'pending':'completed',reason:receiveError,
      actualNewMessageDeliveryProven:false};
    if(receiveError)throw failure(receiveError);
  }
  summary.receiveProbeStartedAt=new Date(probeStarted).toISOString();
  const query=await measured('checkMail',{email,from:'no-reply@vinted.co.uk',sent:String(probeStarted),fields:MAIL_FIELDS,exmode:'1'},
    {phase:'fresh_vinted_probe',task:'checkMail',siteRequestTriggered:false});
  if(query.error)throw query.error;
  let checked=query.response;
  const checkTaskId=checked.code===5&&typeof checked.msg==='string'?checked.msg:null;
  if(checked.code===5&&!checkTaskId)throw failure('Official check operation returned no usable async task identifier');
  for(let attempt=1;checked.code===5&&attempt<=8;attempt++){
    await delay(3000);
    const result=await measured('getResult',{id:checkTaskId},{phase:'fresh_vinted_poll',task:'checkMail',attempt,originalVendorTask:true});
    if(result.error)throw result.error;checked=result.response;
  }
  const checkError=mailboxProblem(checked);
  summary.freshMailResult={businessCode:checked.code,status:checkError?'failed':checked.code===5?'pending':checked.code===7?'no_match':'returned',
    reason:checkError,strictFreshDigitalMailFound:false,currentSiteRequestCodeSuccess:false};
  if(checkError)throw failure(checkError);
  if(checked.code===0){
    try{
      parseCodeMail(checked,email,'no-reply@vinted.co.uk',probeStarted,summary.clientTimezone);
      summary.freshMailResult.strictFreshDigitalMailFound=true;
      summary.freshMailResult.reason='A strictly matching fresh digital message exists, but this probe did not request a site code, so it is not a successful current-request code test';
    }catch(error){summary.freshMailResult.reason=error.message;}
  }else if(checked.code===7)summary.freshMailResult.reason='No matching new official digital verification mail was found after this probe began';
  await step('Record receive result and strict fresh-mail verification boundary',async()=>({evidence:{receiveResult:summary.receiveResult,freshMailResult:summary.freshMailResult,
    siteVerificationRequested:false,currentRequestCodeSuccess:false,nonMetadataRequests}}));
}

try{
  const run=await recorder('/runs/'+runId);
  if(run.status!=='running')throw failure('Recorder run is not active');
  await mkdir(evidenceDirectory,{recursive:true});
  const source=await step('Parse authorized test file with the production parser',async()=>{
    const bytes=await readFile(inputFile),prepared=prepareEmailSource('GB',path.basename(inputFile),bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
    authorization=JSON.parse(await readFile(authFile,'utf8'));
    if(!/^\d{1,32}$/.test(String(authorization.uid))||typeof authorization.sign!=='string'||authorization.sign.length<6)throw failure('Saved official API authorization is invalid');
    authorization={uid:String(authorization.uid),sign:authorization.sign};
    const password=(await readFile(passwordFile,'utf8')).trim();
    token=(await online('/sessions','POST',{username:'operator',password})).token;
    const {profiles}=await online('/xinlan/profiles');const profile=profiles.find(p=>p.id===profileId);
    if(!profile)throw failure('Specified shared mailbox profile does not exist');
    base=regions[profile.region];if(!base)throw failure('Saved shared profile uses an unsupported official region');
    summary.clientTimezone=profile.clientTimezone;
    const keys=[...prepared.unique.keys()];
    const duplicate=await online('/sql/query','POST',{sql:'SELECT count(*)::int AS count FROM email_accounts WHERE country_code=$1 AND lower(trim(email))=ANY($2::text[])',values:['GB',keys]});
    if(duplicate.rows[0]?.count!==0)throw failure('Source contains existing production business accounts; stopped');
    summary.sourceSha256=createHash('sha256').update(bytes).digest('hex');summary.sourceAccounts=prepared.unique.size;
    return {value:prepared,evidence:{sourceSha256:summary.sourceSha256,uniqueAccounts:prepared.unique.size,productionMatches:0,region:profile.region}};
  });
  await step('Pause the shared profile and verify no visible live service task',async()=>{
    const profile=(await online('/xinlan/profiles')).profiles.find(p=>p.id===profileId);originalEnabled=profile.enabled;
    if(originalEnabled){await online('/xinlan/profiles/'+profileId,'PATCH',{enabled:false});paused=true;}
    const confirmed=(await online('/xinlan/profiles')).profiles.find(p=>p.id===profileId);
    if(confirmed.enabled!==false)throw failure('Shared profile pause did not read back');
    const sql="SELECT count(*) FROM online_auth_xinlan_tasks WHERE profile_id='"+profileId+"'::uuid AND expires_at>now();";
    const {stdout}=await promisify(execFile)('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=10','company-vps','runuser -u postgres -- psql -X -At -d autovinted -c "'+sql+'"'],{encoding:'utf8',windowsHide:true,timeout:15000});
    if(stdout.trim()!=='0')throw failure('A visible service mailbox task is still live; stopped before vendor calls');
    return {evidence:{profileId,originalEnabled,paused:true,visibleUnexpiredTasks:0,legacyClientIdleness:'not_verified'}};
  });
  await step('Control read usage metadata without a mailbox operation',async()=>{
    const first=await usage(),second=await usage();await delay(5000);const delayed=await usage();
    const stable=first.used===second.used&&second.used===delayed.used&&first.limit===delayed.limit;
    summary.control={first,second,delayed,stable};
    if(!stable)throw failure('Usage baseline changed during control reads; stopped');
    summary.baseline=delayed.used;return {evidence:summary.control};
  });
  const inventory=await completeInventory('confirm_missing');
  const choices=[...source.unique.entries()],index=requestedIndex??(receiveOnly?0:choices.findIndex(([email])=>!inventory.has(email)));
  if(index<0||index>=choices.length)throw failure('Selected source mailbox index is unavailable; no mailbox was written');
  const [email,selected]=choices[index];
  summary.selectedSourceIndex=index;summary.selectedMailboxSha256=createHash('sha256').update(email).digest('hex');summary.initialInventoryCount=inventory.size;
  const existed=inventory.has(email);summary.initiallyPresent=existed;
  await step('Confirm selected source mailbox presence from complete inventory',async()=>({evidence:{selectedSourceIndex:index,selectedMailboxSha256:summary.selectedMailboxSha256,completeInventoryCount:inventory.size,absent:!existed}}));
  if(receiveOnly&&!existed)throw failure('Receive-only probe requires an already confirmed existing mailbox; no mailbox was added');
  if(!existed){
    const parameters=credentials(selected);
    // One write only. An unsupported-interface response or uncertain response never causes fallback.
    const write=await measured('accountSet',parameters,{phase:'add_one_mailbox'});
    summary.writeBusinessCode=write.response?.code??null;
  }else summary.writeSkipped='Selected mailbox already exists; no accountSet was made';
  const verified=receiveOnly?inventory:await completeInventory(existed?'readback_existing':'readback_after_add');
  if(!verified.has(email))throw failure('Selected mailbox was not present in complete post-write inventory; no second write attempted');
  summary.finalInventoryCount=verified.size;summary.mailboxReady=true;summary.verificationRequested=false;
  if(receiveOnly)await receiveProbe(email);
  summary.observedTotal=measurements.at(-1).delayed.used??null;
  summary.observedDelta=Number.isSafeInteger(summary.observedTotal)?summary.observedTotal-summary.baseline:null;
  await step('Verify target presence and unchanged business-account absence',async()=>{
    const matched=await online('/sql/query','POST',{sql:'SELECT count(*)::int AS count FROM email_accounts WHERE country_code=$1 AND lower(trim(email))=$2',values:['GB',email]});
    if(matched.rows[0]?.count!==0)throw failure('Unexpected business-account appearance requires review');
    return {evidence:{selectedSourceIndex:index,selectedMailboxSha256:summary.selectedMailboxSha256,presentInCompleteInventory:true,businessMatches:0,observedDelta:summary.observedDelta,verificationRequested:false,mailboxRetained:true}};
  });
  summary.status='passed';
}catch(error){summary.status='failed';summary.failureReason=error.safeMessage??'Test could not complete; raw vendor or credential details withheld';process.exitCode=1;}
finally{
  if(paused){
    try{await step('Restore original shared-profile enabled state',async()=>{
      await online('/xinlan/profiles/'+profileId,'PATCH',{enabled:originalEnabled});
      const profile=(await online('/xinlan/profiles')).profiles.find(p=>p.id===profileId);
      if(profile.enabled!==originalEnabled)throw failure('Original shared-profile enabled state did not read back');
      summary.profileRestored=true;return {evidence:{profileId,enabled:profile.enabled,readbackVerified:true}};
    });}catch{summary.profileRestored=false;summary.status='failed';summary.failureReason='Shared profile state could not be restored; immediate operator review required';process.exitCode=1;}
  }else summary.profileRestored=originalEnabled===false;
  summary.endedAt=utc();
  summary.nonMetadataRequests=nonMetadataRequests;
  if(measurements.length){
    summary.observedTotal=measurements.at(-1).delayed.used??null;
    summary.observedDelta=Number.isSafeInteger(summary.observedTotal)&&Number.isSafeInteger(summary.baseline)?summary.observedTotal-summary.baseline:null;
  }
  await mkdir(evidenceDirectory,{recursive:true});
  await writeFile(path.join(evidenceDirectory,'quota-summary.json'),JSON.stringify(summary,null,2));
  console.log(JSON.stringify({status:summary.status,runId,selectedSourceIndex:summary.selectedSourceIndex,mailboxReady:summary.mailboxReady??false,initialInventoryCount:summary.initialInventoryCount,finalInventoryCount:summary.finalInventoryCount,baseline:summary.baseline,observedTotal:summary.observedTotal,observedDelta:summary.observedDelta,profileRestored:summary.profileRestored,evidenceDirectory}));
}
