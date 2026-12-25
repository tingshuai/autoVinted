import assert from 'node:assert/strict';
import pg from 'pg';
import { _electron as electron, chromium } from 'playwright';
import electronPath from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { scheduleAutoAppeal } from '../dist-electron/auto-appeal.js';

const root='D:/CodexData/CodexDownloads/vinted-account-isolation',dbname='autovinted_account_isolation_test';
const config={host:'127.0.0.1',port:45432,user:'autovinted'};
const admin=new pg.Pool({...config,database:'postgres'});
try {if(!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[dbname])).rowCount)await admin.query('CREATE DATABASE autovinted_account_isolation_test');}finally{await admin.end();}
const db=new pg.Pool({...config,database:dbname});
const apiRequests=[],listGates=[];
let holdLists=false;
const api=createServer((req,res)=>{apiRequests.push(req.url);req.resume();const reply=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({success:true,data:req.url==='/browser/list'?[]:{}}));};if(holdLists&&req.url==='/browser/list')listGates.push(reply);else reply();});
await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
await mkdir(root+'/fixture-screenshots',{recursive:true});
const contexts=[],holds=new Map(),gates=new Map(),requests=[];
const evidence=(action,data)=>console.log('EVIDENCE '+JSON.stringify({action,...data}));
const until=async(fn,timeout=20000)=>{const end=Date.now()+timeout;while(Date.now()<end){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,100));}throw new Error('Acceptance condition timed out');};
let app,ui;
const events=()=>ui.evaluate(()=>window.desktop.getCountryEvents('GB'));
const active=async row=>(await events()).find(e=>e.type==='task-state'&&String(e.row)===String(row))?.active===true;
const status=async row=>(await db.query('SELECT fields FROM email_accounts WHERE id=$1',[row])).rows[0].fields.shop_status.value;
const rowUI=row=>ui.locator('tbody tr').filter({hasText:`isolation${row}@example.test`});
const reset=async rows=>{await db.query("UPDATE email_accounts SET fields=jsonb_set(fields,'{shop_status,value}','\"已封禁\"') WHERE id=ANY($1::bigint[])",[rows]);await ui.getByRole('button',{name:'刷新',exact:true}).click();for(const row of rows)await until(async()=>(await ui.getByLabel(`isolation${row}@example.test 店铺状态`,{exact:true}).innerText()).trim()==='已封禁');};
const release=row=>{holds.set(row,false);gates.get(row)?.();gates.delete(row);};
try {
 app=await electron.launch({executablePath:electronPath,args:['.'],env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:dbname,VINTED_DESKTOP_DB_PORT:String(config.port),BITBROWSER_CACHE_DIR:root+'/cache',BITBROWSER_API_URL:`http://127.0.0.1:${api.address().port}`,VINTED_SCENARIO_SCREENSHOT_DIR:root+'/fixture-screenshots'}});
 ui=await app.firstWindow();await ui.getByLabel('邮箱账号',{exact:true}).click();await ui.getByRole('columnheader',{name:'封禁间隔',exact:true}).waitFor();
 await db.query('TRUNCATE desktop_auto_appeals,desktop_ban_reviews,email_accounts,email_imports RESTART IDENTITY CASCADE');
 const batch=(await db.query("INSERT INTO email_imports(filename,email_count,country_code) VALUES('isolation-fixture.txt',4,'GB') RETURNING id")).rows[0].id;
 for(let n=1;n<=4;n++) {
  const windowId=`isolation-window-${n===4?1:n}`;
  const pending={decision:'/inbox/ban',body:`Please review the account restriction for fixture ${n}.`,template:1};
  await db.query('INSERT INTO email_accounts(import_id,email,country_code,bitbrowser_window_id,fields) VALUES($1,$2,$3,$4,$5)',[batch,`isolation${n}@example.test`,'GB',windowId,{shop_email:{value:`isolation${n}@example.test`},shop_status:{value:'已封禁'},registration_confirmed:{value:'true'},appeal_attempt:pending}]);
  if(n===4)continue;
  const profile=`${root}/profile-${n}`;
  const context=await chromium.launchPersistentContext(profile,{executablePath:'D:/CodexData/CodexDownloads/playwright-browsers/chromium-1259/chrome-win64/chrome.exe',headless:true,args:['--remote-debugging-port=0']});contexts.push(context);
  await mkdir(`${root}/cache/${windowId}`,{recursive:true});await writeFile(`${root}/cache/${windowId}/DevToolsActivePort`,await readFile(profile+'/DevToolsActivePort'));
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());requests.push({account:n,path:url.pathname,method:req.method()});
   assert.equal(url.origin,'https://www.vinted.co.uk');assert.equal(req.method(),'GET','Existing attempts must only recover receipts');
   if(url.pathname==='/inbox/ban'&&holds.get(n))await new Promise(resolve=>gates.set(n,resolve));
   const html=url.pathname==='/inbox/ban'?`<h1>Vinted support</h1><p>${pending.body}</p><p>Our team has received your appeal.</p>`:'<h1>Your account is blocked</h1><header><a href="/inbox">Inbox</a></header>';
   await route.fulfill({contentType:'text/html',body:`<html lang="en"><body>${html}</body></html>`}).catch(()=>{});
  });
  await context.pages()[0].goto('https://www.vinted.co.uk/main/banned');
 }
 await ui.getByRole('button',{name:'刷新',exact:true}).click();
 holds.set(1,true);
 await rowUI(1).getByRole('button',{name:'申诉',exact:true}).click();
 await until(()=>gates.has(1));
 for(const label of ['启动','打开','邮箱注册','申诉'])assert.equal(await rowUI(1).getByRole('button',{name:label,exact:true}).isDisabled(),true);
 assert.equal(await rowUI(2).getByRole('button',{name:'申诉',exact:true}).isEnabled(),true);
 const rejection=await ui.evaluate(async()=>{
  const results=[];for(const op of [()=>window.desktop.startAppeal(1,'GB'),()=>window.desktop.openBoundWindow(1,'GB'),()=>window.desktop.startRegistration({row:1},'GB'),()=>window.desktop.start([{row:1}],1,'GB',true),()=>window.desktop.startAppeal(4,'GB')]){
   try{await op();results.push('unexpected acceptance');}catch(e){results.push(String(e));}
  }return results;
 });
 assert.ok(rejection.every(r=>/正在执行|占用/.test(r)));
 await rowUI(2).getByRole('button',{name:'申诉',exact:true}).click();
 await until(async()=>await status(2)==='已申诉'&&!await active(2));
 assert.equal(await active(1),true);assert.equal(await status(1),'已封禁');
 assert.equal(await rowUI(1).getByRole('button',{name:'申诉',exact:true}).getAttribute('data-loading'),'true');
 await ui.reload();await ui.getByLabel('邮箱账号',{exact:true}).click();
 await until(async()=>await rowUI(1).getByRole('button',{name:'申诉',exact:true}).getAttribute('data-loading')==='true');
 await ui.screenshot({path:root+'/fixture-screenshots/parallel-completion.png',fullPage:true});
 evidence('Verify B completes while A remains active; same account and shared window reject; reload restores only A',{country:'GB',accounts:[1,2],rejection,screenshot:root+'/fixture-screenshots/parallel-completion.png'});
 release(1);await until(async()=>!await active(1));assert.equal(await status(1),'已申诉');

 await reset([1]);holds.set(1,true);await contexts[0].pages()[0].goto('https://www.vinted.co.uk/main/banned');
 await ui.evaluate(()=>window.desktop.startAppeal(1,'GB'));await until(()=>gates.has(1));
 await scheduleAutoAppeal(db,'GB',1,'isolation-window-1','busy-oldest');
 await scheduleAutoAppeal(db,'GB',3,'isolation-window-3','other-account');
 await until(async()=>await status(3)==='已申诉'&&!await active(3),12000);
 assert.equal(await active(1),true);
 assert.equal((await db.query('SELECT state FROM desktop_auto_appeals WHERE account_id=1')).rows[0].state,'pending');
 evidence('Verify automatic appeal skips busy oldest account and completes another account',{busyAccount:1,completedAccount:3,status:'已申诉'});
 release(1);await until(async()=>!await active(1));

 await reset([1,2]);for(const n of [1,2]){holds.set(n,true);await contexts[n-1].pages()[0].goto('https://www.vinted.co.uk/main/banned');}
 const started=await ui.evaluate(()=>Promise.all([window.desktop.startAppeal(1,'GB'),window.desktop.startAppeal(2,'GB')]));
 await until(()=>gates.has(1)&&gates.has(2));
 const killed=await app.evaluate((_electron,token)=>{
  const child=process._getActiveHandles().find(h=>Array.isArray(h.spawnargs)&&h.spawnargs.includes(token));
  if(!child)throw new Error('Only the selected task child may be killed');const pid=child.pid;child.kill();return pid;
 },started[0].runId);
 await until(async()=>!await active(1));assert.equal(await active(2),true);
 assert.equal(await rowUI(1).getByRole('button',{name:'申诉',exact:true}).isEnabled(),true);
 assert.equal(await rowUI(2).getByRole('button',{name:'申诉',exact:true}).getAttribute('data-loading'),'true');
 await ui.screenshot({path:root+'/fixture-screenshots/worker-interruption-isolated.png',fullPage:true});
 release(1);release(2);await until(async()=>!await active(2));assert.equal(await status(2),'已申诉');assert.equal(await status(1),'已封禁');
 evidence('Verify one Worker interruption only unlocks its account; other Worker finishes normally',{killedPid:killed,failedAccount:1,completedAccount:2,screenshot:root+'/fixture-screenshots/worker-interruption-isolated.png'});
  const recorded=await (await fetch('http://127.0.0.1:8765/runs?flow_name='+encodeURIComponent('申述')+'&limit=30')).json();
  const interrupted=recorded.find(r=>r.result_code==='worker_interrupted'&&r.metadata_json&&JSON.parse(r.metadata_json).account_row==1);
  assert.ok(interrupted,'Interrupted child Recorder run must reach a final status');
  assert.equal(interrupted.status,'failed');
  const interruptedSteps=await (await fetch('http://127.0.0.1:8765/steps?run_id='+interrupted.id)).json();assert.ok(interruptedSteps.every(s=>s.status!=='running'));
  evidence('Verify interrupted Recorder run and all its steps are finalized',{runId:interrupted.id,status:interrupted.status,steps:interruptedSteps.length});

  // Queue workers also isolate accounts. Hold their local API checks and let one
  // fail its missing configuration while the other remains in that check.
  await db.query("INSERT INTO email_import_groups(country_code,filename,group_id) VALUES('GB','isolation-fixture.txt','fixture-group') ON CONFLICT DO NOTHING");
  const queued=[];
  for(const n of [5,6])queued.push((await db.query("INSERT INTO email_accounts(import_id,email,country_code,fields) VALUES($1,$2,'GB',$3) RETURNING id",[batch,`isolation${n}@example.test`,{shop_email:{value:`isolation${n}@example.test`},shop_status:{value:'未注册'}}])).rows[0].id);
  holdLists=true;
  await ui.evaluate(rows=>window.desktop.start(rows.map(row=>({row})),2,'GB'),queued);
  await until(()=>listGates.length===2);
  const taskEvents=(await events()).filter(e=>e.type==='task-state'&&e.active&&queued.includes(String(e.row)));
  assert.equal(taskEvents.length,2);assert.notEqual(taskEvents[0].runId,taskEvents[1].runId);
  const pids=await app.evaluate((_electron,tokens)=>tokens.map(token=>process._getActiveHandles().find(h=>Array.isArray(h.spawnargs)&&h.spawnargs.includes(token))?.pid),taskEvents.map(e=>e.runId));
  assert.ok(pids.every(Boolean));assert.notEqual(pids[0],pids[1]);
  listGates.shift()();
  await until(async()=>Number(await active(queued[0]))+Number(await active(queued[1]))===1);
  evidence('Verify workbench queue uses distinct per-account Workers and independent failure release',{rows:queued,pids,stillActive:await active(queued[0])?queued[0]:queued[1]});
  listGates.shift()();holdLists=false;await until(async()=>!await active(queued[0])&&!await active(queued[1]));
  const serial=[];
  for(const n of [7,8])serial.push((await db.query("INSERT INTO email_accounts(import_id,email,country_code,fields) VALUES($1,$2,'GB',$3) RETURNING id",[batch,`isolation${n}@example.test`,{shop_email:{value:`isolation${n}@example.test`},shop_status:{value:'未注册'}}])).rows[0].id);
  await ui.getByRole('button',{name:'刷新',exact:true}).click();holdLists=true;
  await ui.evaluate(rows=>window.desktop.start(rows.map(row=>({row})),1,'GB'),serial);
  await until(()=>listGates.length===1);
  const pending=(await events()).find(e=>e.type==='task-state'&&String(e.row)===serial[1]);assert.equal(pending.action,'queued');
  assert.equal(await rowUI(8).locator('button[data-loading]').count(),0,'Queued accounts are reserved without pretending to execute');
  assert.equal(await rowUI(8).getByRole('button',{name:'启动',exact:true}).isDisabled(),true);
  await ui.evaluate(()=>window.desktop.stop('GB'));listGates.shift()();holdLists=false;
  await until(async()=>!await active(serial[0])&&!await active(serial[1]));assert.equal(listGates.length,0);
  evidence('Verify queued row has no execution spinner and stop releases unstarted accounts',{rows:serial,queuedSpinner:false,unstartedAccount:serial[1]});
 const runs=(await db.query('SELECT country_code,stage,status FROM country_workflow_runs ORDER BY created_at DESC LIMIT 8')).rows;
 const hashes={};for(const name of ['main','worker','account-locks','auto-appeal','ban-review'])hashes[name]=createHash('sha256').update(await readFile(`dist-electron/${name}.js`)).digest('hex');
 await writeFile(root+'/acceptance.json',JSON.stringify({runs,hashes,requests,apiRequests,killed},null,2));
 evidence('Verify final run persistence and local-only request audit',{database:dbname,runs,hashes,posts:requests.filter(r=>r.method!=='GET').length});
}finally{for(const n of [1,2,3])release(n);await app?.close().catch(()=>{});await Promise.all(contexts.map(c=>c.close().catch(()=>{})));await db.end();await new Promise(r=>api.close(r));}
