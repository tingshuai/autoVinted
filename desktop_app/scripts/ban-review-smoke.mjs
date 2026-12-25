import assert from 'node:assert/strict';
import pg from 'pg';
import { _electron as electron, chromium } from 'playwright';
import electronPath from 'electron';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { initializeBanReviews, scheduleBanReviews, claimBanReview, saveReviewBan, finishBanReview } from '../dist-electron/ban-review.js';
import { reviewBanPage } from '../dist-electron/ban-review-page.js';
import { reserveNetworkPair, saveNetworkPairs } from '../dist-electron/network-config.js';

const root = 'D:/CodexData/CodexDownloads/vinted-ban-review';
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = `${root}/fixture-screenshots`;
await mkdir(root, { recursive: true });
const config = { host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??54329),user:'autovinted' };
const dbname = 'autovinted_ban_review_test';
const admin = new pg.Pool({ ...config, database:'postgres' });
try {
  if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[dbname])).rowCount)
    await admin.query('CREATE DATABASE autovinted_ban_review_test');
} finally { await admin.end(); }
const database = new pg.Pool({ ...config, database:dbname });
const unit = new pg.Pool({ ...config, database:dbname, options:'-c search_path=review_unit' });
let app, context;
const pair = { refreshUrl:'https://review.example.invalid/', socks5:'review.example.invalid:1080', intervalMinutes:5 };
const browserApi = createServer(async (req,res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body || '{}');
  const data = req.url === '/browser/list' ? {list:[]} :
    req.url === '/browser/pids/alive' ? Object.fromEntries((payload.ids ?? []).filter(id=>id==='fixture-window').map(id=>[id,123])) :
    req.url === '/browser/detail' ? {proxyType:'socks5',host:'review.example.invalid',port:1080} : {};
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({success:true,data}));
});
await new Promise(resolve=>browserApi.listen(0,'127.0.0.1',resolve));
try {
  await database.query(`CREATE SCHEMA IF NOT EXISTS review_unit;
    CREATE TABLE IF NOT EXISTS review_unit.countries(code TEXT PRIMARY KEY);
    INSERT INTO review_unit.countries VALUES('GB'),('IT') ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS review_unit.country_workflows(country_code TEXT,version INTEGER,PRIMARY KEY(country_code,version));
    INSERT INTO review_unit.country_workflows VALUES('GB',1),('IT',1) ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS review_unit.country_browser_profiles(country_code TEXT PRIMARY KEY,platform_url TEXT);
    CREATE TABLE IF NOT EXISTS review_unit.email_accounts(id BIGINT PRIMARY KEY,country_code TEXT,bitbrowser_window_id TEXT,fields JSONB)`);
  await initializeBanReviews(unit);
  await unit.query('TRUNCATE desktop_ban_reviews,email_accounts RESTART IDENTITY');
  const submittedAt = new Date(Date.now()-5000).toISOString();
  const fields = {payment_method:{value:'MangoPay'},registration_submitted_at:{value:submittedAt},shop_status:{value:'待验证手机号'},shop_name:{value:'fixture'},shop_email:{value:'fixture@example.test'},verification_email_completed:{value:'true'},verification_phone_completed:{value:'true'},verification_identity_completed:{value:'true'}};
  await unit.query('INSERT INTO email_accounts VALUES(1,$1,$2,$3)', ['GB','fixture-window',fields]);
  await scheduleBanReviews(unit,'GB',1,'fixture-window',submittedAt,1,'https://www.vinted.co.uk/');
  await scheduleBanReviews(unit,'GB',1,'fixture-window',submittedAt,1,'https://www.vinted.co.uk/');
  const plan=(await unit.query('SELECT minute,extract(epoch from due_at-submitted_at)::int seconds FROM desktop_ban_reviews ORDER BY minute')).rows;
  assert.deepEqual(plan.map(row=>row.minute),[1440,10080,43200,216000]);
  assert.equal(plan[0].seconds,86400);
  assert.equal(plan[1].seconds,604800);
  assert.equal(await claimBanReview(unit),undefined);
  await scheduleBanReviews(unit,'IT',1,'fixture-window',submittedAt,1,'https://www.vinted.it/');
  assert.equal((await unit.query("SELECT count(*)::int n FROM desktop_ban_reviews WHERE country_code='IT'")).rows[0].n,0);
  await unit.query("UPDATE desktop_ban_reviews SET next_attempt_at=now()-interval '1 second' WHERE minute=1440");
  let job=await claimBanReview(unit);
  assert.equal(job.minute,1440);
  assert.equal(await claimBanReview(unit),undefined,'A claimed job cannot run twice');
  await finishBanReview(unit,job,'network unavailable');
  assert.equal(await claimBanReview(unit),undefined,'Failed checks use persisted backoff');
  assert.equal((await unit.query("SELECT fields->'shop_status'->>'value' status FROM email_accounts")).rows[0].status,'待验证手机号');
  await unit.query("UPDATE desktop_ban_reviews SET state='running',lease_until=now()-interval '1 second',next_attempt_at=now()-interval '1 second' WHERE minute=1440");
  job=await claimBanReview(unit);
  assert.equal(job.attempts,2,'Expired lease recovers after interruption');
  await finishBanReview(unit,job);
  await unit.query("UPDATE desktop_ban_reviews SET next_attempt_at=now()-interval '1 second' WHERE minute=10080");
  job=await claimBanReview(unit);
  const banned={status:'已封禁',remark:'fixture',registrationSubmittedAt:submittedAt,bannedAt:new Date(Date.parse(submittedAt)+27000).toISOString(),banTimeSource:'official-message',banInterval:'27秒'};
  await assert.rejects(saveReviewBan(unit,{...job,country_code:'IT'},banned),/已变化/);
  await saveReviewBan(unit,job,banned);
  await finishBanReview(unit,job);
  assert.equal((await unit.query("SELECT count(*)::int n FROM desktop_ban_reviews WHERE state='pending'")).rows[0].n,2);
  await unit.query("UPDATE email_accounts SET fields=jsonb_set(fields,'{shop_status,value}','\"已申诉\"')");
  await saveReviewBan(unit,job,banned);
  assert.equal((await unit.query("SELECT fields->'shop_status'->>'value' status FROM email_accounts")).rows[0].status,'已申诉');

  // Real Chromium and the actual Electron scheduler, routed entirely to local
  // fixtures. All outgoing non-GET requests fail this acceptance.
  const cache = `${root}/cache`;
  const profile = `${root}/chromium-profile`;
  context=await chromium.launchPersistentContext(profile,{
    executablePath:'D:/CodexData/CodexDownloads/playwright-browsers/chromium-1259/chrome-win64/chrome.exe',
    headless:true,args:['--remote-debugging-port=0'],timezoneId:'Europe/London',
  });
  let mode='empty', requests=[], statusWrites=[];
  const noticeTime=new Date(Math.floor(Date.now()/1000)*1000-10000);
  const submitTime=new Date(noticeTime.getTime()-27000).toISOString();
  const title=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(noticeTime);
  await context.route('**/*',async route=>{
    const req=route.request(); requests.push({method:req.method(),url:req.url()});
    assert.equal(req.method(),'GET','Background checks must not submit anything');
    const pathname=new URL(req.url()).pathname;
    let body='';
    if(pathname==='/settings/account') { body=`<html><body><main>fixture@example.test ${mode==='pending'?'Add your phone number':''}</main></body></html>`; await route.fulfill({contentType:'text/html',body}); return; }
    if(mode==='offline') { await route.abort('internetdisconnected'); return; }
    if(mode==='signed-out') {await route.fulfill({status:302,headers:{location:'https://www.vinted.co.uk/member/login'}});return;}
    if(mode==='pending') body='<h1>Inbox</h1><p>No messages yet</p>';
    else if(mode==='email-pending') body='<script>if(!location.pathname.includes("verification"))location.replace("/users/verification/email")</script><h1>Verify your email</h1>';
    else if(mode==='empty') body='<h1>Inbox</h1><p>No messages yet</p>';
    else if(pathname==='/inbox')body='<a href="/inbox/ban" data-testid="inbox-list-item-description">Account banned</a>';
    else body=`<div data-testid="conversation-content"><div><span title="${title}">now</span><p>Dear fixture, Your account has been permanently banned</p></div><div><span title="23/12/2026, 23:59:59">Appeal receipt</span></div></div>`;
    await route.fulfill({contentType:'text/html',body:`<html lang="en"><body>${body}</body></html>`});
  });
  const page=context.pages()[0];
  const step=async(_name,op)=>op();
  const flat={registration_submitted_at:submitTime,shop_name:'fixture',shop_email:'fixture@example.test',verification_email_completed:'true',verification_phone_completed:'true',verification_identity_completed:'true'};
  await reviewBanPage(page,'https://www.vinted.co.uk/',flat,step,async r=>statusWrites.push(r));
  assert.equal(statusWrites.at(-1)?.status,'正常','Verified email and no pending prompt is classified normal');
  mode='pending';
  await reviewBanPage(page,'https://www.vinted.co.uk/',flat,step,async r=>statusWrites.push(r));
  assert.equal(statusWrites.at(-1)?.status,'待验证手机号','Pending phone verification is persisted');
  mode='email-pending';
  await reviewBanPage(page,'https://www.vinted.co.uk/',flat,step,async r=>statusWrites.push(r));
  assert.equal(statusWrites.at(-1)?.status,'待验证邮箱','Email verification page is persisted');
  mode='empty';
  mode='offline';
  await assert.rejects(reviewBanPage(page,'https://www.vinted.co.uk/',flat,step,async r=>statusWrites.push(r)));
  assert.equal(statusWrites.length,3,'Network failure cannot overwrite a prior status');
  mode='banned';
  const timed=await reviewBanPage(page,'https://www.vinted.co.uk/',flat,step,async r=>statusWrites.push(r));
  assert.equal(timed.banInterval,'27秒');assert.equal(timed.banTimeSource,'official-message');
  assert.equal(statusWrites.at(-2).status,'已封禁','Ban persisted before timestamp collection');
  assert.equal(context.pages().length,1,'Owned temporary tabs are closed');
  mode='empty';
  await page.goto('https://www.vinted.co.uk/main/banned');
  const delayed=await reviewBanPage(page,'https://www.vinted.co.uk/',flat,step,async r=>statusWrites.push(r));
  assert.equal(delayed.status,'已封禁','A late ban in the bound tab is direct evidence');
  assert.equal(statusWrites.at(-1).status,'已封禁');
  assert.equal(context.pages().length,1,'Late ban probe tabs are closed');
  await page.goto('about:blank');
  mode='banned';

  await mkdir(`${cache}/fixture-window`,{recursive:true});
  await writeFile(`${cache}/fixture-window/DevToolsActivePort`,await readFile(`${profile}/DevToolsActivePort`));
  app=await electron.launch({executablePath:electronPath,args:['.'],cwd:process.cwd(),env:{...process.env,
    VINTED_DESKTOP_DATABASE:dbname,BITBROWSER_CACHE_DIR:cache,VITE_DEV_SERVER_URL:'',
    BITBROWSER_API_URL:`http://127.0.0.1:${browserApi.address().port}`}});
  const ui=await app.firstWindow();
  await ui.getByLabel('邮箱账号',{exact:true}).click();
  await ui.getByRole('columnheader',{name:'封禁间隔',exact:true}).waitFor();
  await database.query('TRUNCATE desktop_network_windows');
  await saveNetworkPairs(database,'GB',[pair]);
  await database.query("DELETE FROM email_accounts WHERE email='ban-review-fixture@example.test'");
  const batch=(await database.query("INSERT INTO email_imports(filename,email_count,country_code) VALUES('ban-review-fixture.txt',1,'GB') RETURNING id")).rows[0];
  const account=(await database.query(`INSERT INTO email_accounts(import_id,email,country_code,bitbrowser_window_id,fields)
    VALUES($1,'ban-review-fixture@example.test','GB','fixture-window',$2) RETURNING id`,[batch.id,{shop_email:{value:'ban-review-fixture@example.test'},shop_status:{value:'待验证手机号'},shop_name:{value:'fixture'},registration_submitted_at:{value:submitTime},payment_method:{value:'MangoPay'}}])).rows[0];
  const busy = randomUUID();
  await reserveNetworkPair(database,'GB',Number(account.id)+1,'busy-window',busy,true);
  const version=(await database.query("SELECT max(version) version FROM country_workflows WHERE country_code='GB'")).rows[0].version;
  await scheduleBanReviews(database,'GB',account.id,'fixture-window',submitTime,version,'https://www.vinted.co.uk/');
  await database.query("UPDATE desktop_ban_reviews SET next_attempt_at=now()-interval '1 second' WHERE account_id=$1 AND minute=1440",[account.id]);
  await new Promise(resolve=>setTimeout(resolve,6000));
  assert.equal((await database.query('SELECT attempts FROM desktop_ban_reviews WHERE account_id=$1 AND minute=1440',[account.id])).rows[0].attempts,0);
  await database.query('DELETE FROM desktop_network_windows WHERE run_token=$1',[busy]);
  let persisted;
  for(let i=0;i<100;i++){
    persisted=(await database.query("SELECT fields FROM email_accounts WHERE id=$1",[account.id])).rows[0].fields;
    const state=(await database.query('SELECT state FROM desktop_ban_reviews WHERE account_id=$1 AND minute=1440',[account.id])).rows[0].state;
    if(persisted.ban_time_source?.value==='official-message'&&state==='done')break;
    await new Promise(resolve=>setTimeout(resolve,300));
  }
  assert.equal(persisted.shop_status.value,'已封禁');assert.equal(persisted.ban_interval.value,'27秒');
  const jobs=(await database.query('SELECT minute,state,attempts,last_error FROM desktop_ban_reviews WHERE account_id=$1 ORDER BY minute',[account.id])).rows;
  assert.deepEqual(jobs.map(j=>j.state),['done','pending','pending','pending']);
  // The real production event handler must refresh the renderer as well.
  await ui.locator('tbody tr').filter({hasText:'ban-review-fixture@example.test'}).getByText('已封禁',{exact:true}).waitFor();
  assert.ok(requests.every(r=>r.method==='GET'));
  await writeFile(`${root}/acceptance.json`,JSON.stringify({plan,jobStates:jobs,interval:persisted.ban_interval.value,requests:requests.length,methods:[...new Set(requests.map(r=>r.method))],database:dbname},null,2));
  console.log('PASS persistent schedule, idempotency, retry, lease recovery, country guards, pending-state preservation, original-message timing, real Electron dispatch/worker/persistence/renderer, zero POST or appeal');
} finally {await app?.close().catch(()=>{});await context?.close().catch(()=>{});browserApi.close();await unit.end();await database.end();}
