import assert from 'node:assert/strict';
import pg from 'pg';
import { _electron as electron, chromium } from 'playwright';
import electronPath from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { initializeAutoAppeals, scheduleAutoAppeal, claimAutoAppeal, finishAutoAppeal, recoverAutoAppeals } from '../dist-electron/auto-appeal.js';
import { scheduleBanReviews } from '../dist-electron/ban-review.js';

const root='D:/CodexData/CodexDownloads/vinted-auto-appeal';
const dbname='autovinted_auto_appeal_test';
const config={host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted'};
await mkdir(root,{recursive:true});
const admin=new pg.Pool({...config,database:'postgres'});
try { if(!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[dbname])).rowCount) await admin.query('CREATE DATABASE autovinted_auto_appeal_test'); }
finally { await admin.end(); }
const db=new pg.Pool({...config,database:dbname});
let app, context;
const env={...process.env,VINTED_DESKTOP_DB_PORT:String(config.port),VINTED_DESKTOP_DATABASE:dbname,
  BITBROWSER_CACHE_DIR:root+'/cache',VITE_DEV_SERVER_URL:'',VINTED_SCENARIO_SCREENSHOT_DIR:root+'/fixture-screenshots'};
const emit=(action,evidence)=>console.log('EVIDENCE '+JSON.stringify({action,...evidence}));
const until=async(fn,ms=45000)=>{const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,200));}throw new Error('Timed out waiting for acceptance condition');};
const start=async()=>{app=await electron.launch({executablePath:electronPath,args:['.'],env});const ui=await app.firstWindow();await ui.getByLabel('邮箱账号',{exact:true}).click();await ui.getByRole('columnheader',{name:'封禁间隔',exact:true}).waitFor();return ui;};
try {
  await start(); await app.close();app=undefined;
  await db.query('TRUNCATE desktop_auto_appeals,desktop_ban_reviews,email_accounts,email_imports RESTART IDENTITY CASCADE');
  const batch=(await db.query("INSERT INTO email_imports(filename,email_count,country_code) VALUES('fixture.txt',1,'GB') RETURNING id")).rows[0];
  const submittedAt=new Date(Date.now()-27000).toISOString();
  const fields={shop_email:{value:'fixture@example.test'},shop_status:{value:'已封禁'},shop_name:{value:'fixture'},registration_confirmed:{value:'true'},registration_submitted_at:{value:submittedAt}};
  const row=(await db.query("INSERT INTO email_accounts(import_id,email,country_code,bitbrowser_window_id,fields) VALUES($1,'fixture@example.test','GB','fixture-window',$2) RETURNING id",[batch.id,fields])).rows[0].id;
  await initializeAutoAppeals(db);
  for(const source of ['launch','registration','open','scheduled-ban-review']) await scheduleAutoAppeal(db,'GB',row,'fixture-window',source);
  await scheduleAutoAppeal(db,'IT',row,'fixture-window','wrong-country');
  await scheduleAutoAppeal(db,'GB',row,'wrong-window','wrong-window');
  assert.equal((await db.query('SELECT count(*)::int n FROM desktop_auto_appeals')).rows[0].n,1);
  let job=await claimAutoAppeal(db);assert.ok(job);assert.equal(await claimAutoAppeal(db),undefined);
  await finishAutoAppeal(db,job.id,'failed','fixture receipt unavailable');
  assert.equal(await claimAutoAppeal(db),undefined,'A failure does not continuously loop without a new detection');
  await scheduleAutoAppeal(db,'GB',row,'fixture-window','later-detection');
  job=await claimAutoAppeal(db);assert.ok(job,'Every later detection retries unappealed accounts');
  assert.match((await db.query('SELECT fields FROM email_accounts WHERE id=$1',[row])).rows[0].fields.registration_remark.value,/receipt unavailable/);
  await db.query("UPDATE desktop_auto_appeals SET state='running'");await recoverAutoAppeals(db);job=await claimAutoAppeal(db);assert.ok(job);
  await finishAutoAppeal(db,job.id,'completed');await scheduleAutoAppeal(db,'GB',row,'fixture-window','repeat');assert.equal(await claimAutoAppeal(db),undefined);
  emit('Verify durable first-ban queue guards and interrupted recovery',{country:'GB',row,window:'fixture-window',deduplicatedSources:4,blockedWaitsForLaterDetection:true,laterDetectionResumes:true});

  await db.query('DELETE FROM desktop_auto_appeals');
  await db.query("UPDATE email_accounts SET fields=jsonb_set(fields,'{shop_status,value}','\"待验证手机号\"') WHERE id=$1",[row]);
  const profile=root+'/profile';
  context=await chromium.launchPersistentContext(profile,{executablePath:'D:/CodexData/CodexDownloads/playwright-browsers/chromium-1259/chrome-win64/chrome.exe',headless:true,args:['--remote-debugging-port=0'],timezoneId:'Europe/London'});
  await mkdir(root+'/cache/fixture-window',{recursive:true});
  await writeFile(root+'/cache/fixture-window/DevToolsActivePort',await readFile(profile+'/DevToolsActivePort'));
  const site='https://www.vinted.co.uk';
  let submissions=0,body='',holdReceipt=false,releaseReceipt,receiptMissing=false;
  const fixtureRequests=[];
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());fixtureRequests.push({method:req.method(),path:url.pathname});
    if(url.origin!==site) return route.abort();
    let html='';
    if(req.method()==='POST') {assert.equal(url.pathname,'/inbox/support');submissions++;body=new URLSearchParams(req.postData()).get('message');}
    if(url.pathname==='/main/banned') html='<h1>Your account is blocked</h1><header><a href="/inbox">Inbox</a></header>';
    else if(url.pathname==='/inbox') html='<a href="/inbox/ban" data-testid="inbox-list-item-description">Account banned</a>';
    else if(url.pathname==='/inbox/ban') html=`<h2>Account banned</h2><div data-testid="conversation-content"><div><span title="24/12/2026, 12:00:00">now</span><p>Dear fixture, Your account has been permanently banned</p></div></div><a href="/dsa/appeal_education?conversation_id=ban">appeal</a>${body&&!receiptMissing?`<p>${body}</p><p>Our team has received your appeal.</p>`:''}`;
    else if(url.pathname==='/dsa/appeal_education') html=url.searchParams.has('view')
      ? '<form action="/dsa/notice_appeal"><label><input type="checkbox" required>I acknowledge and wish to continue.</label><button>Continue</button></form>'
      : '<form action="/dsa/appeal_education"><input type="hidden" name="view" value="agreement"><label><input type="checkbox" required>none of the above apply to my case</label><button>Continue</button></form>';
    else if(url.pathname==='/dsa/notice_appeal') html='<h1>Appeal a decision</h1><form method="POST" action="/inbox/support"><textarea name="message"></textarea><button>Submit appeal</button></form>';
    else if(url.pathname==='/inbox/support') { if(holdReceipt)await new Promise(r=>releaseReceipt=r);html=`<h1>Vinted support</h1><p>${body}</p><p>Our team has received your appeal.</p>`; }
    else throw new Error('Unrecognized local fixture path '+url.pathname);
    await route.fulfill({contentType:'text/html',body:`<html lang="en"><body>${html}</body></html>`});
  });
  await context.pages()[0].goto(site+'/main/banned');
  let ui=await start();
  const version=(await db.query("SELECT max(version) v FROM country_workflows WHERE country_code='GB'")).rows[0].v;
  await scheduleBanReviews(db,'GB',row,'fixture-window',submittedAt,version,site+'/');
  await db.query("UPDATE desktop_ban_reviews SET next_attempt_at=now()-interval '1 second' WHERE minute=1");
  holdReceipt=true;
  await until(async()=>submissions===1);
  const tr=ui.locator('tbody tr').filter({hasText:'fixture@example.test'});
  await until(()=>tr.getByRole('button',{name:'申诉',exact:true}).getAttribute('data-loading'));
  assert.equal(await tr.getByRole('button',{name:'申诉',exact:true}).isDisabled(),true);
  await ui.getByRole('status').filter({hasText:'其他账号可正常操作'}).waitFor();
  assert.equal((await db.query('SELECT state FROM desktop_auto_appeals')).rows[0].state,'running');
  await ui.screenshot({path:root+'/fixture-screenshots/auto-appeal-running.png',fullPage:true});
  emit('Verify background detection automatically dispatches one appeal and shows row loading',{row,submissions,country:'GB',window:'fixture-window',screenshot:root+'/fixture-screenshots/auto-appeal-running.png'});
  holdReceipt=false;releaseReceipt();
  await until(async()=>(await db.query('SELECT state FROM desktop_auto_appeals')).rows[0]?.state==='done');
  await until(async()=>(await ui.evaluate(()=>window.desktop.getCountryEvents('GB'))).find(e=>e.type==='queue')?.status==='completed');
  assert.equal((await db.query('SELECT fields FROM email_accounts WHERE id=$1',[row])).rows[0].fields.shop_status.value,'已申诉');
  await until(async()=>await ui.locator('button[data-loading]').count()===0);
  assert.equal(await ui.getByRole('status').filter({hasText:'其他账号可正常操作'}).count(),0);
  await scheduleAutoAppeal(db,'GB',row,'fixture-window','repeated-detection');
  await app.close();app=undefined;ui=await start();
  assert.equal(submissions,1);
  assert.equal((await db.query('SELECT count(*)::int n FROM desktop_auto_appeals')).rows[0].n,1);
  emit('Verify matching receipt, no duplicate after restart, and released row controls',{row,status:'已申诉',submissions,jobs:(await db.query('SELECT source,state,last_error FROM desktop_auto_appeals')).rows});

  // Interrupted after saving an attempt: restart must only read its receipt.
  await app.close();app=undefined;
  await db.query("UPDATE email_accounts SET fields=jsonb_set(fields,'{shop_status,value}','\"已封禁\"') WHERE id=$1",[row]);
  await db.query("UPDATE desktop_auto_appeals SET state='running',finished_at=NULL");
  ui=await start();
  await until(async()=>(await db.query('SELECT state FROM desktop_auto_appeals')).rows[0]?.state==='done');
  await until(async()=>(await ui.evaluate(()=>window.desktop.getCountryEvents('GB'))).find(e=>e.type==='queue')?.status==='completed');
  assert.equal(submissions,1);
  emit('Verify interrupted submission only restores matching receipt',{row,status:'已申诉',submissions});
  await app.close();app=undefined;
  await db.query("UPDATE email_accounts SET fields=jsonb_set(fields,'{shop_status,value}','\"已封禁\"') WHERE id=$1",[row]);
  await db.query("UPDATE desktop_auto_appeals SET state='pending',finished_at=NULL");
  receiptMissing=true;
  await context.pages()[0].goto(site+'/main/banned');
  ui=await start();
  await until(async()=>(await db.query('SELECT state FROM desktop_auto_appeals')).rows[0]?.state==='blocked');
  assert.equal(submissions,1);
  const failed=(await db.query('SELECT fields FROM email_accounts WHERE id=$1',[row])).rows[0].fields;
  assert.equal(failed.shop_status.value,'已封禁');assert.match(failed.registration_remark.value,/自动申诉未完成/);
  await until(async()=>await ui.locator('button[data-loading]').count()===0);
  const retry=ui.locator('tbody tr').filter({hasText:'fixture@example.test'}).getByRole('button',{name:'申诉',exact:true});
  assert.equal(await retry.isEnabled(),true);
  await ui.screenshot({path:root+'/fixture-screenshots/auto-appeal-blocked.png',fullPage:true});
  emit('Verify missing receipt preserves ban and unlocks manual recovery',{row,submissions,status:'已封禁',screenshot:root+'/fixture-screenshots/auto-appeal-blocked.png'});
  receiptMissing=false;
  await context.pages()[0].reload();
  await scheduleAutoAppeal(db,'GB',row,'fixture-window','later-confirmed-ban');
  await until(async()=>(await db.query('SELECT state FROM desktop_auto_appeals')).rows[0]?.state==='done');
  await until(async()=>(await ui.evaluate(()=>window.desktop.getCountryEvents('GB'))).find(e=>e.type==='queue')?.status==='completed');
  assert.equal(submissions,1);
  emit('Verify later ban detection automatically recovers blocked appeal without resubmission',{row,status:'已申诉',submissions});
  const hashes={};for(const name of ['main','worker','auto-appeal','ban-review-page'])hashes[name]=createHash('sha256').update(await readFile(`dist-electron/${name}.js`)).digest('hex');
  await writeFile(root+'/acceptance.json',JSON.stringify({database:dbname,submissions,fixtureRequests,hashes},null,2));
  emit('Verify compiled implementation and fixture request audit',{database:dbname,submissions,hashes,externalRequests:0});
} finally { await app?.close().catch(()=>{});await context?.close().catch(()=>{});await db.end(); }
