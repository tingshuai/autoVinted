// Diagnose the exact saved rotation API under a real resource reservation.
// Account registration is never invoked; cleanup still requires phone evidence.
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {RemotePool} from '../dist-electron/remote-db.js';
import {claimIosJob,finishIosJob,releaseIosNetwork,setIosJobPhase} from '../dist-electron/ios-jobs.js';
import {IosNetwork} from '../dist-electron/ios-network.js';
const directory='D:/CodexData/CodexDownloads/ios-network-evidence';
const endpoint='https://43.139.54.101/api/v1';
const auth=await onlineLoginStore(process.env.APPDATA+'/autovinted',endpoint).read();
const db=new RemotePool(endpoint);await db.login(auth.username,auth.password);
let job;
const cleanupOnly=process.argv.includes('--cleanup-only');
const result={diagnosticOnly:true,cleanupOnly,startedAt:new Date().toISOString()};
try{
  job=await claimIosJob(db,'GB','00008030-00192D4402D9802E','ios-network-live-acceptance',randomUUID());
  result.jobId=job.id;result.pairRow=job.pairRow;
  if(!cleanupOnly)try{
    const response=await fetch(job.pair.refreshUrl,{redirect:'manual',signal:AbortSignal.timeout(25000)});
    const body=await response.text();result.httpStatus=response.status;result.contentType=response.headers.get('content-type');
    result.body=body.slice(0,4096);
  }catch(error){result.error=error.message;result.cause=error.cause?.code??error.cause?.message;}
  await db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('refresh_diagnostic',$2::jsonb) WHERE id=$1`,[job.id,JSON.stringify(result)]);
}finally{
  if(job){
    const recorder={request:async(method,path)=>{const r=await fetch('http://127.0.0.1:8765'+path,{method});if(!r.ok)throw Error('Recorder read failed');return r.json();}};
    const network=new IosNetwork(db,job,recorder,()=>{});let requests=Promise.resolve();
    const child=spawn('runtime/python/python.exe',['-I','-B','-X','utf8','ios_automation/run_network_cleanup.py',job.udid,job.id],
      {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,VINTED_TEST_DB_URL:'http://127.0.0.1:8765',PYTHONIOENCODING:'utf-8'}});
    child.stderr.resume();
    createInterface({input:child.stdout}).on('line',line=>{
      let event;try{event=JSON.parse(line);}catch{return;}
      if(event.type==='started'&&event.runId)requests=requests.then(()=>setIosJobPhase(db,job,'network-cleanup',event.runId));
      if(event.type==='rpc')requests=requests.then(async()=>{
        try{const response=await network.request(event.method,event.payload??{});child.stdin.write(JSON.stringify({requestId:event.requestId,result:response})+'\n');}
        catch(error){child.stdin.write(JSON.stringify({requestId:event.requestId,error:error.message})+'\n');}
      });
    });
    await new Promise(resolve=>child.once('close',resolve));await requests;
    const {rows:[saved]}=await db.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1',[job.id]);
    const disconnected=saved?.evidence?.network_cleanup?.disconnected===true;
    await finishIosJob(db,job,'interrupted','授权网络诊断结束；没有执行注册或完整任务二。');
    await releaseIosNetwork(db,job,disconnected,'网络诊断后的实际手机断开核验。');
    result.networkReleased=disconnected;
  }
  await writeFile(directory+(cleanupOnly?'/cleanup-diagnostic-'+Date.now()+'.json':'/refresh-diagnostic.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));await db.end();
}
