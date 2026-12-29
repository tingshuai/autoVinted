// Resume only the actual disconnect of one terminal, still-reserved test job.
// Never allocates a new pair, refreshes an IP or changes the account outcome.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {RemotePool} from '../dist-electron/remote-db.js';
import {setIosJobPhase,releaseIosNetwork} from '../dist-electron/ios-jobs.js';
import {IosNetwork} from '../dist-electron/ios-network.js';

const id=process.argv[2];assert.match(id??'',/^[a-f\d-]{36}$/i);
const directory='D:/CodexData/CodexDownloads/ios-network-evidence';
const endpoint='https://43.139.54.101/api/v1';
const auth=await onlineLoginStore(process.env.APPDATA+'/autovinted',endpoint).read();
const db=new RemotePool(endpoint);await db.login(auth.username,auth.password);
const result={jobId:id,startedAt:new Date().toISOString(),cleanupOnly:true};
try{
  const {rows:[row]}=await db.query(`SELECT id,country_code,account_id,udid,pair_key,network_snapshot,status,network_state,recorder_runs
    FROM desktop_ios_jobs WHERE id=$1`,[id]);
  assert.ok(row&&row.status!=='running'&&row.network_state!=='released');
  assert.equal(row.udid,'00008101-000A4D4C116A001E');
  assert.ok(row.network_snapshot&&row.pair_key);
  result.priorStatus=row.status;result.priorRuns=row.recorder_runs;
  const job={id,country:row.country_code,accountId:row.account_id??undefined,udid:row.udid,
    pair:row.network_snapshot,pairKey:row.pair_key,phase:'network-cleanup'};
  const recorder={request:async(method,path)=>{
    const r=await fetch('http://127.0.0.1:8765'+path,{method});if(!r.ok)throw Error('Recorder read failed');return r.json();
  }};
  const network=new IosNetwork(db,job,recorder,()=>{});let requests=Promise.resolve();
  const child=spawn('runtime/python/python.exe',['-I','-B','-X','utf8','ios_automation/run_network_cleanup.py',row.udid,id],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,VINTED_TEST_DB_URL:'http://127.0.0.1:8765',PYTHONIOENCODING:'utf-8'}});
  let stderr='';child.stderr.on('data',d=>{stderr=(stderr+d).slice(-2000);});
  createInterface({input:child.stdout}).on('line',line=>{
    let event;try{event=JSON.parse(line);}catch{return;}
    if(event.type==='started'&&event.runId){result.runId=event.runId;requests=requests.then(()=>setIosJobPhase(db,job,'network-cleanup',event.runId));}
    if(event.type==='error'||event.type==='cleanup-error')result.error=event.detail;
    if(event.type==='rpc')requests=requests.then(async()=>{
      try{const value=await network.request(event.method,event.payload??{});child.stdin.write(JSON.stringify({requestId:event.requestId,result:value})+'\n');}
      catch(error){child.stdin.write(JSON.stringify({requestId:event.requestId,error:error.message})+'\n');}
    });
  });
  result.exitCode=await new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});await requests;
  const {rows:[saved]}=await db.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1',[id]);
  const disconnected=saved?.evidence?.network_cleanup?.runId===result.runId&&saved?.evidence?.network_cleanup?.disconnected===true;
  await releaseIosNetwork(db,job,disconnected,'Existing test job cleanup recovery; original account result retained');
  const {rows:[after]}=await db.query('SELECT status,network_state FROM desktop_ios_jobs WHERE id=$1',[id]);
  result.onlineReadback=after;result.disconnected=disconnected;
  assert.equal(after.status,row.status);
  assert.ok(disconnected&&after.network_state==='released',result.error??stderr??'Actual disconnect not verified');
}catch(error){result.error=String(error);process.exitCode=1;}
finally{
  result.endedAt=new Date().toISOString();
  await writeFile(directory+'/cleanup-recovery-'+Date.now()+'.json',JSON.stringify(result,null,2));
  await db.end();console.log(JSON.stringify(result));
}
