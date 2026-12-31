// Targeted real two-phone network regression. Does not register accounts and
// never counts as a substitute for a full UI-started task-one/two/three cycle.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {RemotePool} from '../dist-electron/remote-db.js';
import {claimIosJob,finishIosJob,releaseIosNetwork,setIosJobPhase} from '../dist-electron/ios-jobs.js';
const directory='D:/CodexData/CodexDownloads/ios-network-evidence';
// The production refresh controller imports Electron's session API. Run this
// harness in Electron as well, rather than accidentally testing it under Node.
if(!process.versions.electron){
  const executable=(await import('electron')).default;
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(executable,[fileURLToPath(import.meta.url)],{stdio:'inherit',windowsHide:true,env});
  const code=await new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  process.exit(code??1);
}
const {app}=await import('electron');
async function main(){
const {IosNetwork}=await import('../dist-electron/ios-network.js');
app.setPath('userData',directory+'/network-diagnostic-profile');
await app.whenReady();
const endpoint='https://43.139.54.101/api/v1';
const auth=await onlineLoginStore(process.env.APPDATA+'/autovinted',endpoint).read();
const db=new RemotePool(endpoint);await db.login(auth.username,auth.password);
const trial=Date.now(),instance=randomUUID();
const devices=process.env.AUTOVINTED_IOS_NETWORK_DIAGNOSTIC_DEVICES?.split(',')??['00008030-00192D4402D9802E','00008101-000A4D4C116A001E'];
assert.ok(devices.length>=1&&devices.length<=2&&new Set(devices).size===devices.length);
assert.ok(devices.every(d=>['00008030-00192D4402D9802E','00008101-000A4D4C116A001E'].includes(d)));
const receipt={startedAt:new Date().toISOString(),devices,targetedNetworkOnly:true,twoPhoneTest:devices.length===2,accountRegistrations:0,jobs:[]};
const save=()=>writeFile(directory+'/parallel-network-'+trial+'.json',JSON.stringify(receipt,null,2));
const recorder={request:async(method,path)=>{
  const r=await fetch('http://127.0.0.1:8765'+path,{method});if(!r.ok)throw Error('Recorder read failed');return r.json();
}};
async function execute(job,cleanupOnly){
  const result={id:job.id,udid:job.udid,pairKey:job.pairKey,pairRow:job.pairRow,runs:{}};
  receipt.jobs.push(result);await save();
  const network=new IosNetwork(db,job,recorder,()=>{},true);let requests=Promise.resolve();
  const child=spawn('runtime/python/python.exe',['-I','-B','-X','utf8',
    'ios_automation/'+(cleanupOnly?'run_network_cleanup.py':'run_task_two.py'),job.udid,job.id],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,VINTED_TEST_DB_URL:'http://127.0.0.1:8765',PYTHONIOENCODING:'utf-8'}});
  child.stderr.resume();
  createInterface({input:child.stdout}).on('line',line=>{
    let event;try{event=JSON.parse(line);}catch{return;}
    if(event.type==='started'&&event.runId)requests=requests.then(async()=>{
      result.runs[event.phase]=event.runId;await setIosJobPhase(db,job,event.phase,event.runId);await save();
      console.log(JSON.stringify({id:job.id,phase:event.phase,runId:event.runId}));
    });
    if(event.type==='result')result.status=event.status;
    if(event.type==='error'||event.type==='cleanup-error')result.error=event.detail;
    if(event.type==='rpc')requests=requests.then(async()=>{
      try{const value=await network.request(event.method,event.payload??{});child.stdin.write(JSON.stringify({requestId:event.requestId,result:value})+'\n');}
      catch(error){child.stdin.write(JSON.stringify({requestId:event.requestId,error:error.message})+'\n');}
    });
  });
  const code=await new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});await requests;
  const {rows:[saved]}=await db.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1',[job.id]);
  const disconnected=saved?.evidence?.network_cleanup?.disconnected===true;
  result.networkCyclePassed=!cleanupOnly&&code===0&&result.status==='passed'&&disconnected;
  const steps=result.runs['task-two']?await recorder.request('GET','/steps?run_id='+result.runs['task-two']):[];
  result.providerResults=['ipinfo4','ipinfo6','ipwhois','ipapi'].map(provider=>{
    const step=steps.find(step=>step.action==='Read actual phone proxy exit standalone-provider-'+provider);
    return {provider,status:step?.status??'not_executed',evidence:step?.evidence_json?JSON.parse(step.evidence_json):null};
  });
  result.allProvidersPassed=result.providerResults.every(provider=>provider.status==='passed');
  const passed=result.networkCyclePassed&&result.allProvidersPassed;
  await finishIosJob(db,job,passed?'passed':'failed',cleanupOnly?'Parallel allocation did not complete; actual disconnect verified.':result.error??'Targeted two-phone network regression');
  await releaseIosNetwork(db,job,disconnected,'Targeted real network regression actual disconnect');
  result.status=passed?'passed':'failed';result.networkReleased=disconnected;result.evidence=saved?.evidence;
  await save();return result;
}
try{
  const settled=await Promise.allSettled(devices.map(
    udid=>claimIosJob(db,'GB',udid,'ios-network-parallel-acceptance',instance)));
  const jobs=settled.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
  receipt.allocationErrors=settled.flatMap(r=>r.status==='rejected'?[String(r.reason)]:[]);
  const results=await Promise.all(jobs.map(job=>execute(job,jobs.length!==devices.length)));
  assert.equal(jobs.length,devices.length,'All selected real devices and pairs must be available');
  if(jobs.length===2)assert.notEqual(jobs[0].pairKey,jobs[1].pairKey);
  receipt.passed=results.every(r=>r.status==='passed');
  assert.ok(receipt.passed,'All selected phones must pass configuration, native exit observations, individual providers, AMG and actual disconnect');
}catch(error){receipt.error=String(error);process.exitCode=1;}
finally{receipt.endedAt=new Date().toISOString();await save();await db.end();console.log(JSON.stringify({trial,passed:receipt.passed,error:receipt.error}));app.exit(process.exitCode??0);}
}
// Let Electron finish evaluating its main module before waiting for readiness.
main().catch(error=>{console.error(error);app.exit(1);});
