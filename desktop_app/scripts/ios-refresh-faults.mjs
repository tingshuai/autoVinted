// Authorized refresh transport fault simulation: localhost only, no supplier request.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import http from 'node:http';
import {writeFile} from 'node:fs/promises';
if(!process.versions.electron){
  const executable=(await import('electron')).default;
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(executable,[fileURLToPath(import.meta.url),...process.argv.slice(2)],{env,stdio:'inherit',windowsHide:true});
  const code=await new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  process.exit(code??1);
}
const {app}=await import('electron');
app.setPath('userData','D:/CodexData/CodexDownloads/ios-network-evidence/native-https-specialty/refresh-fault-profile');
const {executeRefreshAttempt,prepareRefreshAttempt,refreshTarget}=await import('../dist-electron/ios-refresh-attempt.js');
const results=[];let mode='success',count=0;
const server=http.createServer((request,response)=>{
  count++;
  if(mode==='reset'){request.socket.destroy();return;}
  if(mode==='failure'){response.writeHead(429,{'Retry-After':'300','Content-Type':'application/json'});response.end('{"status":"cooldown","message":"please try again in 300 seconds"}');return;}
  response.writeHead(200,{'Content-Type':'application/json'});
  response.end(mode==='success'?'{"status":"ok"}':'{"status":"pending","message":"unknown"}');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
  for(const [scenario,expected] of [['success','success'],['reset','unknown'],['failure','failed'],['unknown','unknown']]) {
    mode=scenario;const before=count;
    const target=refreshTarget(`http://127.0.0.1:${server.address().port}/r/simulated-sensitive-token`);
    const attempt=await executeRefreshAttempt(target,prepareRefreshAttempt(target));
    const calls=count-before;
    if(attempt.outcome!==expected||calls!==1||JSON.stringify(attempt).includes('simulated-sensitive-token'))throw Error('Refresh fault invariant failed: '+scenario);
    if(scenario==='reset'&&!JSON.stringify(attempt.error).includes('ECONNRESET'))throw Error('Original reset code was lost');
    results.push({scenario,expected,calls,faultInjected:true,realSupplierCalled:false,attempt});
  }
  await writeFile(process.argv[2],JSON.stringify({passed:true,simulation:true,results},null,2));
  console.log(JSON.stringify({passed:true,simulation:true,scenarios:results.length}));
}finally{await new Promise(resolve=>server.close(resolve));app.quit();}
