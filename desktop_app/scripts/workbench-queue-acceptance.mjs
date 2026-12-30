import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { chromium, _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import electronPath from 'electron';
import { reserveNetworkPair } from '../dist-electron/network-config.js';

const connection={host:'127.0.0.1',port:54329,user:'autovinted'};
const name='desktop_workbench_'+randomUUID().slice(0,8);
const admin=new pg.Pool({...connection,database:'postgres'});
const directory=await mkdtemp('D:/CodexData/CodexDownloads/vinted-test-evidence/workbench-fixture-');
const chrome='D:/CodexData/CodexDownloads/playwright-browsers/chromium-1259/chrome-win64/chrome.exe';
const emit=(action,data={})=>console.log('EVIDENCE '+JSON.stringify({action,fixture:true,country:'GB',...data}));
const profiles=new Map(), browsers=new Map(), submissions=[], opened=[];
const groups=[], windowActions=[];
const waitForConfig=process.env.VINTED_FIXTURE_WAITING_PAIR==='1';
const delayedBan=process.env.VINTED_FIXTURE_DELAYED_BAN==='1';
const selectionOnly=process.argv.includes('--selection-only');
const retryFirst=process.env.VINTED_FIXTURE_RETRY_FIRST==='1';
const existingFirst=process.env.VINTED_FIXTURE_EXISTING_FIRST==='1';
const appealSubmissions=[], acceptedPrivacy=[];
const heldId='fixture-manually-held';
let holdSecondPair=waitForConfig;
let app, db, testPage, created=false, releaseSubmit;
const holdSubmit=new Promise(resolve=>{releaseSubmit=resolve;});
let sequence=0;
const recordFailure=[];
const api=createServer(async (request,response)=>{
  try {
    let raw='';
    for await(const chunk of request)raw+=chunk;
    const payload=JSON.parse(raw||'{}');
    let data={};
    switch(request.url){
    case '/group/list': data={list:groups,totalNum:groups.length};break;
    case '/group/add': {
      assert.equal(payload.groupName,'[GB] queue-fixture.txt');
      assert.equal(groups.length,0,'The next window must reuse the first group');
      data={id:'fixture-group',groupName:payload.groupName};
      groups.push(data);
      windowActions.push('group-add');
      break;
    }
    case '/browser/list': data={list:[{id:'baseline',name:'VintedDesktop-Profile-001'},...profiles.values()]};break;
    case '/browser/fingerprint/random': data={webGLManufacturer:'AMD',webGLRender:'AMD fixture'};break;
    case '/browser/update': {
      assert.equal(payload.groupId,'fixture-group');
      windowActions.push('profile-create');
      const id='fixture-'+(++sequence);
      data={id}; profiles.set(id,{...payload,id,seq:sequence});break;
    }
    case '/browser/detail': data=profiles.get(payload.id);break;
    case '/browser/pids/alive': data=Object.fromEntries(payload.ids.filter(id=>browsers.has(id)).map(id=>[id,200+Number(id.split('-').at(-1))]));
      if (holdSecondPair && payload.ids.includes(heldId)) data[heldId]=381;
      break;
    case '/browser/open': {
      const id=payload.id;
      const context=await chromium.launchPersistentContext(path.join(directory,id),{executablePath:chrome,headless:true,args:['--remote-debugging-port=0']});
      browsers.set(id,context);
      opened.push(id);
      let email='',existingLogged=false;
      let showBan=false, appealBody='';
      if (delayedBan) await context.exposeBinding('acceptFixturePrivacy', () => acceptedPrivacy.push(email));
      await context.route(/^https?:\/\//,route=>route.abort());
      await context.route('https://www.vinted.co.uk/**',async route=>{
        const url=new URL(route.request().url());
        let body='';
        if (route.request().method()==='POST'){
          if(existingFirst && url.pathname==='/login'){
            const data=new URLSearchParams(route.request().postData());
            assert.equal(data.get('username'),email);assert.equal(data.get('password'),'Fixture-existing-store-123!');
            existingLogged=true;
            return route.fulfill({contentType:'text/html',body:'<script>location.replace("/")</script>'});
          }
          if (delayedBan && url.pathname==='/inbox/ban') {
            appealBody=new URLSearchParams(route.request().postData()).get('message');
            appealSubmissions.push(email);
            return route.fulfill({contentType:'text/html',body:`<html lang="en"><p>${appealBody}</p><p>Our team has received your appeal.</p></html>`});
          }
          assert.equal(url.pathname,'/submit');
          email=new URLSearchParams(route.request().postData()).get('email');
          submissions.push(email);
          if(email==='manual-first@example.invalid')await holdSubmit;
          if (existingFirst && email==='manual-first@example.invalid') {
            body='<script>location.replace("/member/register/email?existing=1")</script>';
          } else if (delayedBan) {
            setTimeout(()=>{showBan=true;}, 40_000).unref();
            body='<h1>Registration is processing</h1><script>setTimeout(() => location.replace("/main/banned"), 40000)</script>';
          } else body='<script>location.replace("/users/verification/phone")</script>';
        }else if (url.pathname==='/')body=existingFirst&&existingLogged?'<header><button data-testid="user-menu-button">Profile</button></header>':'<header><a data-testid="header--login-button" href="/member/register/select_type">Sign up | Log in</a></header>';
        else if(url.pathname==='/member/register/select_type')body='<a data-testid="auth-select-type--register-email" href="/member/register/email">email</a><a data-testid="auth-select-type--register-switch" href="/member/login/select_type">Log in</a>';
        else if(url.pathname==='/member/login/select_type')body='<a data-testid="auth-select-type--login-email" href="/member/login/email">email</a>';
        else if(url.pathname==='/member/login/email')body='<form method="POST" action="/login"><input name="username"><input type="password" name="password"><button>Continue</button></form>';
        else if(url.pathname==='/member/register/email')body=url.searchParams.has('existing')?'<form><p role="alert">This email is already registered on Vinted</p></form>':'<form action="/submit" method="post"><input name="login"><input type="email" name="email"><input type="password" name="password" minlength="8"><label for="queue-fixture-terms"><input id="queue-fixture-terms" type="checkbox">I accept terms</label><button>Continue</button></form>';
        else if(url.pathname==='/users/verification/phone')body='<h1>Add a phone number to secure your account</h1>';
        else if(url.pathname==='/wallet/setup')body='<p>Your Vinted Balance is managed by VintedPay, a licensed payment service provider.</p>';
        else if(url.pathname==='/settings/account')body=delayedBan || existingFirst&&!existingLogged
          ? '<script>location.replace("/member/register/select_type")</script>' : '<h1>Account settings</h1><p>'+email+'</p>'+(existingFirst?'<input name="username" value="actual-existing-shop">':'')+'<p>Add a phone number</p>';
        else if(url.pathname==='/main/banned'&&delayedBan) {
          body='<h1>Your account is blocked</h1><a href="/inbox">Go to Inbox</a>';
          if(email==='manual-first@example.invalid') body+=`
            <div id="onetrust-consent-sdk" hidden style="position:fixed;inset:0;background:#ddd;z-index:10">
              <h2>Your privacy preferences</h2><button id="onetrust-accept-btn-handler"
                onclick="document.querySelector('#onetrust-consent-sdk').hidden=true;acceptFixturePrivacy()">Accept all</button>
            </div><script>setTimeout(() => document.querySelector('#onetrust-consent-sdk').hidden=false, 250)</script>`;
        }
        else if(url.pathname==='/inbox')body=delayedBan && showBan
          ? '<a data-testid="inbox-list-item-description" href="/inbox/ban">Account banned</a>' : '<h1>Inbox</h1>';
        else if(url.pathname==='/inbox/ban'&&delayedBan)body='<div data-testid="conversation-content"><div><p>Your account has been permanently banned</p></div></div><a href="/dsa/appeal_education?conversation_id=ban">appeal</a>';
        else if(url.pathname==='/dsa/appeal_education'&&delayedBan)body=url.searchParams.has('view')
          ? '<form action="/dsa/notice_appeal"><label><input type="checkbox" required>I acknowledge and wish to continue</label><button>Continue</button></form>'
          : '<form action="/dsa/appeal_education"><input type="hidden" name="view" value="conditions"><label><input type="checkbox" required>None of the above apply to my case</label><button>Continue</button></form>';
        else if(url.pathname==='/dsa/notice_appeal'&&delayedBan)body='<h1>Appeal a decision</h1><form method="post" action="/inbox/ban"><textarea name="message" maxlength="2000"></textarea><button>Submit appeal</button></form>';
        else throw Error('Unexpected fixture request '+url.pathname);
        await route.fulfill({contentType:'text/html',body:'<html lang="en"><title>Vinted | queue fixture</title><body>'+body+'</body></html>'});
      });
      const [port,socket]=(await readFile(path.join(directory,id,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/);
      data={ws:`ws://127.0.0.1:${port}${socket}`};break;
    }
    case '/browser/close': {
      const context=browsers.get(payload.id);
      if(context){await context.close();browsers.delete(payload.id);}
      break;
    }
    case '/r/queue-fixture-a':
    case '/r/queue-fixture-b': windowActions.push('refresh');response.end(JSON.stringify({status:'ok'}));return;
    default: throw Error('Unexpected fixture API request: '+request.url);
    }
    response.end(JSON.stringify({success:true,data}));
  } catch(error){recordFailure.push(error.message);response.statusCode=500;response.end('{}');}
});
await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+api.address().port;
try {
  await admin.query('CREATE DATABASE '+name);created=true;
  db=new pg.Pool({...connection,database:name});
  // Only the fixture Worker substitutes the external SOCKS probe.
  const boot=path.join(directory,'worker-test-preload.cjs');
  await writeFile(boot,`
    const cp=require('node:child_process'), {EventEmitter}=require('node:events'), {PassThrough}=require('node:stream');
    const original=cp.spawn;
    cp.spawn=(file, args, options)=>{
      if(file!=='curl.exe')return original(file,args,options);
      const result=new EventEmitter();
      result.stdin=new PassThrough();
      let input='';
      result.stdin.on('data',data=>{input+=data;});
      result.stdin.on('finish',()=>setImmediate(()=>result.emit('close',input.includes('socks5h://127.0.0.1:')?0:97)));
      return result;
    };
    require('node:module').syncBuiltinESMExports();
  `);
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+path.join(directory,'desktop'),'.'],
    env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:name,BITBROWSER_API_URL:base,
      BITBROWSER_CACHE_DIR:path.join(directory,'unused'),VINTED_SCENARIO_SCREENSHOT_DIR:path.join(directory,'scenarios')}});
  const page=await app.firstWindow();
  testPage=page;
  await app.evaluate((_,preload)=>{
    const req=process.getBuiltinModule('node:module').createRequire(process.execPath);
    const cp=req('node:child_process'), original=cp.fork;
    cp.fork=(file,args,options)=>original(file,args,{...options,execArgv:['--require',preload]});
    req('node:module').syncBuiltinESMExports();
  },boot);
  await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));

  const source='queue-fixture.txt';
  const batch=(await db.query("INSERT INTO email_imports(filename,country_code) VALUES($1,'GB') RETURNING id",[source])).rows[0].id;
  const ids={};
  for(const [label,eligible] of [['manual-first',true],['manual-next',true],['automatic',true],['already',false]]){
    const email=`${label}@example.invalid`;
    const fields={shop_email:{value:email},shop_status:{value:eligible?'未注册':'已注册'}};
    if (label === 'manual-first') fields.registration_remark = { value: '队列勾选测试备注' };
    if (label === 'manual-first' && existingFirst) fields.shop_password={value:'Fixture-existing-store-123!'};
    if (label === 'manual-first' && retryFirst) Object.assign(fields, Object.fromEntries(Object.entries({
      registration_submitted_at:'2026-12-29T16:47:50.801Z',registration_attempt:'prior-candidate',
      registration_unregistered_confirmed:'true',registration_rejected:'session-blocked-http-403',
      registration_response_status:'403',registration_response_path:'/web/api/auth/email-register',
      registration_cleanup_submission_at:'2026-12-29T16:47:50.801Z',registration_cleanup_state:'deleted',
    }).map(([key,value])=>[key,{value}])));
    const row=(await db.query("INSERT INTO email_accounts(import_id,email,country_code,fields,registration_route) VALUES($1,$2,'GB',$3,$4) RETURNING id",
      [batch,email,fields,label==='manual-first'&&retryFirst?'bit':null])).rows[0];
    ids[label]=row.id;
  }
  if(retryFirst)await db.query("UPDATE email_accounts SET bitbrowser_window_id='old-foreign-window',bitbrowser_device_id='fixture-other-desktop' WHERE id=$1",[ids['manual-first']]);
  await db.query('UPDATE email_accounts SET ip_refresh_url=$1 WHERE id=$2',
    ['https://example.invalid/refresh', ids['manual-next']]);
  if (delayedBan) {
    const other=(await db.query("INSERT INTO email_imports(filename,country_code) VALUES('queue-other.txt','GB') RETURNING id")).rows[0].id;
    for (const label of ['manual-first','manual-next']) {
      await assert.rejects(db.query("INSERT INTO email_accounts(import_id,email,country_code) VALUES($1,$2,'GB')",
        [other,` ${label.toUpperCase()}@EXAMPLE.INVALID `]),{code:'23505',constraint:'email_accounts_country_email_unique'});
    }
  }
  await db.query(`INSERT INTO email_accounts(import_id,email,country_code,fields)
    SELECT $1,'registered-'||n||'@example.invalid','GB','{"shop_status":{"value":"已注册"}}'::jsonb
    FROM generate_series(1,18) n`,[batch]);
  await page.evaluate(pairs=>window.desktop.setNetworkPairs(pairs,'GB'),['a','b'].map((suffix,i)=>({refreshUrl:base+'/r/queue-fixture-'+suffix,socks5:'127.0.0.1:'+(28080+i),intervalMinutes:1})));
  const start=page.getByRole('button',{name:'比特启动',exact:true}), stop=page.getByRole('button',{name:'停止调度',exact:true});
  await page.getByRole('button', { name: '展开消息栏' }).click();
  await page.getByRole('tab', { name: /^刷新 IP/ }).click();
  const refreshRows = page.getByRole('tabpanel', { name: /^刷新 IP/ }).locator('article');
  const firstPair = refreshRows.and(page.locator('[data-pair-row="1"]'));
  await expect(refreshRows).toHaveCount(2);
  await expect(firstPair).toContainText('空闲');
  const mail=()=>page.getByLabel('邮箱账号',{exact:true}).click();
  const dashboard=()=>page.getByLabel('工作台',{exact:true}).click();
  await expect(stop).toBeDisabled();
  await mail();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  const add=page.getByRole('button',{name:'加入队列',exact:true});
  const check=label=>page.getByRole('checkbox',{name:'选择账号 '+ids[label],exact:true});
  const accountRow=label=>page.locator('.mail-accounts-table tbody tr').filter({has:check(label)});
  const firstRow=accountRow('manual-first');
  const all=page.getByRole('checkbox',{name:'选择当前页可入队账号'});
  await expect(add).toBeDisabled();
  await accountRow('already').locator('.mail-id').click();
  await expect(check('already')).not.toBeChecked();
  await expect(add).toBeDisabled();
  await firstRow.locator('.mail-id').click();
  await expect(check('manual-first')).toBeChecked();
  await expect(add).toBeEnabled();
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByRole('button',{name:'上一页',exact:true}).click();
  await expect(check('manual-first')).toBeChecked();
  await firstRow.locator('.shop-status-badge').click();
  await expect(check('manual-first')).not.toBeChecked();
  emit('Row cells toggle eligible accounts, preserve selection across pages, and ignore ineligible rows');

  await firstRow.locator('.mail-remark').click();
  await expect(check('manual-first')).not.toBeChecked();
  await page.locator('.remark-tooltip').click();
  await expect(check('manual-first')).not.toBeChecked();
  await firstRow.getByRole('button',{name:'manual-first@example.invalid',exact:true}).click();
  await expect(page.getByText('已复制',{exact:true})).toBeVisible();
  await expect(check('manual-first')).not.toBeChecked();
  await firstRow.getByRole('textbox',{name:'manual-first@example.invalid IP 刷新链接',exact:true}).click();
  await expect(check('manual-first')).not.toBeChecked();
  await accountRow('manual-next').getByRole('button',{name:/IP 刷新链接，点击复制/}).locator('svg').click();
  await expect(page.getByText('IP 刷新链接已复制',{exact:true})).toBeVisible();
  await expect(check('manual-next')).not.toBeChecked();
  await firstRow.locator('.mail-enabled-switch label').click();
  await expect(check('manual-first')).toBeDisabled();
  await firstRow.locator('.mail-enabled-switch label').click();
  await expect(check('manual-first')).toBeEnabled();
  await expect(check('manual-first')).not.toBeChecked();
  await expect(add).toBeDisabled();
  emit('Remark trigger, portaled tooltip, copy button, refresh link and input, and switch preserve row selection');

  await all.check();
  for(const label of ['manual-first','manual-next','automatic'])await expect(check(label)).toBeChecked();
  await expect(check('already')).toBeDisabled();
  await all.uncheck();
  await expect(add).toBeDisabled();
  await check('manual-next').check();
  await check('manual-first').check();
  const viewport=page.locator('.mail-accounts-table').locator('xpath=ancestor::div[contains(@class,"mantine-ScrollArea-viewport")]');
  const initial=await all.boundingBox();
  await viewport.evaluate(el=>{el.scrollLeft=320;el.scrollTop=160;});
  assert.ok(Math.abs((await all.boundingBox()).x-initial.x)<2);
  assert.ok(Math.abs((await all.boundingBox()).y-initial.y)<2);
  const screenshot=path.join(directory,'sticky-selection.png');
  await page.screenshot({path:screenshot});
  await add.click();
  const duplicate=await page.evaluate(id=>window.desktop.addToWorkbenchQueue([id],'GB'),ids['manual-first']);
  assert.equal(duplicate.added,0);
  await dashboard();
  const tasks=page.locator('.accounts-table tbody tr');
  await expect(tasks).toHaveCount(2);
  await expect(tasks.nth(0).locator('td').first()).toHaveText(ids['manual-first']);
  await expect(tasks.nth(1).locator('td').first()).toHaveText(ids['manual-next']);
  assert.equal(groups.length,0,'Enqueuing accounts must not create a window group');
  emit('Actual sticky checkbox, page selection, eligibility gate and manual enqueue order',{ids,screenshot});
  if (selectionOnly) {
    assert.equal(opened.length,0);
    await page.getByRole('button',{name:'清空队列',exact:true}).click();
    await expect(tasks).toHaveCount(1);
    await expect(tasks.first()).toContainText('从「比特启动」或邮箱账号启动任务');
    await expect(page.locator('.task-account-id')).toHaveCount(0);
    await expect(page.getByRole('button',{name:'清空队列',exact:true})).toBeDisabled();
    assert.deepEqual((await page.evaluate(()=>window.desktop.getCountryEvents('GB')))
      .find(event=>event.type==='workbench-queue').pending,[]);
    emit('Clearing the queue removed unstarted tasks from the backend and account task table without opening a window');
  } else if (delayedBan) {
    await page.getByRole('combobox',{name:'并发上限'}).click();
    await page.getByRole('option',{name:'2',exact:true}).click();
    await start.click();
    await expect.poll(()=>submissions.length,{timeout:45_000}).toBe(2);
    releaseSubmit();
    await expect.poll(async()=> (await db.query("SELECT count(*)::int n FROM desktop_auto_appeals WHERE state='done'")).rows[0].n,{timeout:160_000}).toBe(2);
    await expect.poll(()=>browsers.size,{timeout:20_000}).toBe(0);
    const readRuns=async()=> (await db.query("SELECT stage,status FROM country_workflow_runs ORDER BY id")).rows;
    await expect.poll(readRuns).toEqual([{stage:'launch',status:'completed'},{stage:'launch',status:'completed'}]);
    const runs=await readRuns();
    assert.deepEqual(runs,[{stage:'launch',status:'completed'},{stage:'launch',status:'completed'}]);
    for(const actions of [submissions,appealSubmissions]) assert.deepEqual(actions.sort(),['manual-first@example.invalid','manual-next@example.invalid']);
    assert.deepEqual(acceptedPrivacy,['manual-first@example.invalid']);
    assert.deepEqual(recordFailure,[]);
    const latest=(await db.query(`SELECT id, fields->'shop_status'->>'value' AS status, bitbrowser_window_id,
      fields->'shop_name'->>'value' IS NOT NULL AS username_saved FROM email_accounts WHERE id=ANY($1::bigint[]) ORDER BY id`,
    [[ids['manual-first'],ids['manual-next']]])).rows;
    assert.deepEqual(latest.map(row=>[row.status,!!row.bitbrowser_window_id,row.username_saved]),
      [['已申诉',true,true],['已申诉',true,true]]);
    await expect.poll(async()=> (await db.query('SELECT count(*)::int n FROM desktop_network_windows')).rows[0].n).toBe(0);
    emit('Late bans resumed appeals in the original Workers; the database rejected duplicate emails before dispatch',
      {ids,submissions,appealSubmissions,acceptedPrivacy,runs,fixtureDirectory:directory});
  } else {
  const heldToken=randomUUID();
  if (waitForConfig) {
    // Reserve both in order and release the first. The second represents an
    // unrelated open window while the first two queue entries are considered.
    const staging=randomUUID();
    await reserveNetworkPair(db,'GB',900,'fixture-staging',staging,true);
    await reserveNetworkPair(db,'GB',901,heldId,heldToken,true);
    await db.query("UPDATE desktop_network_windows SET owner_pid=0 WHERE run_token=$1",[heldToken]);
    await db.query('DELETE FROM desktop_network_windows WHERE run_token=$1',[staging]);
  }
  await page.getByRole('combobox',{name:'并发上限'}).click();
  await page.getByRole('option',{name:waitForConfig?'2':'1',exact:true}).click();
  await start.click();
  await expect.poll(()=>submissions.slice(),{timeout:35_000}).toEqual(['manual-first@example.invalid']);
  await expect(refreshRows).toHaveCount(2);
  await expect(firstPair).toContainText(`账号行 ${ids['manual-first']}`);
  await expect(firstPair.locator('.refresh-occupancy')).toHaveText('占用');
  await expect(firstPair).toContainText('刷新成功');
  await expect(refreshRows.first()).toHaveAttribute('data-pair-row', '1');
  assert.ok(windowActions.indexOf('refresh')>=0 && windowActions.indexOf('refresh')<windowActions.indexOf('profile-create'));
  assert.ok(windowActions.indexOf('group-add')>=0 && windowActions.indexOf('group-add')<windowActions.indexOf('profile-create'));
  assert.equal((await db.query("SELECT group_id FROM email_import_groups WHERE country_code='GB' AND filename=$1",[source])).rows[0]?.group_id,'fixture-group');
  emit('Network preparation preceded source group creation and window creation',{actions:windowActions.slice(0,3)});
  if (waitForConfig) {
    await expect.poll(()=>page.evaluate(async id=>(await window.desktop.getCountryEvents('GB'))
      .some(e=>e.type==='task-state'&&String(e.row)===id&&e.active),ids['manual-next'])).toBe(true);
    assert.equal((await db.query("SELECT count(*)::int n FROM desktop_network_windows WHERE account_id=$1",[ids['manual-next']])).rows[0].n,0);
  }
  await expect(start).toBeDisabled();
  await expect(stop).toBeEnabled();
  await assert.rejects(page.evaluate(()=>window.desktop.startWorkbenchQueue(1,'GB')),/已有/);
  await stop.click();
  await expect(stop).toBeDisabled();
  await expect(start).toBeDisabled();
  assert.equal(opened.length,1);
  const stopShot=path.join(directory,'stopping.png');
  await page.screenshot({path:stopShot});
  emit('Real buttons stopped future dispatch while the existing Worker was inside registration',{screenshot:stopShot,stoppedAt:'registration POST paused by the fixture',opened:opened.length,waitingForNetwork:waitForConfig});
  releaseSubmit();
  const read=async label=>(await db.query('SELECT fields FROM email_accounts WHERE id=$1',[ids[label]])).rows[0].fields;
  await expect.poll(async()=> (await read('manual-first')).shop_status.value,{timeout:30_000}).toBe('待验证手机号');
  await expect(start).toBeEnabled({timeout:100_000});
  await expect(firstPair).toContainText('空闲');
  await expect(firstPair).not.toContainText(`账号行 ${ids['manual-first']}`);
  assert.equal(browsers.size,0);
  assert.equal(opened.length,1);
  assert.equal((await read('manual-next')).shop_status.value,'未注册');
  assert.equal((await read('automatic')).shop_status.value,'未注册');
  emit('Existing real Worker completed registration and closed after stopping; downstream accounts were untouched',{submissions:submissions.length,pending:ids['manual-next']});
  if(existingFirst){
    const fields=await read('manual-first');
    assert.equal(fields.registration_confirmed.value,'true');assert.equal(fields.registration_rejected.value,'email-already-registered');
    assert.equal(fields.shop_name.value,'actual-existing-shop');assert.equal(fields.shop_password.value,'Fixture-existing-store-123!');
    emit('Already registered notice was saved; the existing store password logged in once and protected settings established the actual shop',{account:ids['manual-first']});
  } else if(retryFirst){
    const {rows}=await db.query("SELECT route AS registration_route,snapshot->'fields' AS snapshot FROM desktop_registration_tasks WHERE country_code=$1 AND account_id=$2", ['GB',ids['manual-first']]);
    assert.equal(rows.length,1);assert.equal(rows[0].registration_route,'bit');
    assert.equal(rows[0].snapshot.registration_submitted_at.value,'2026-12-29T16:47:50.801Z');
    assert.equal(rows[0].snapshot.registration_attempt.value,'prior-candidate');
    assert.equal((await db.query("SELECT status FROM desktop_retired_windows WHERE window_id='old-foreign-window'")).rows[0].status,'pending');
    assert.notEqual((await read('manual-first')).registration_submitted_at.value,rows[0].snapshot.registration_submitted_at.value);
    assert.equal((await read('manual-first')).registration_confirmed.value,'true');
    emit('Retry archived the refused attempt and recorded a new accepted submission',{account:ids['manual-first']});
  } else {
  holdSecondPair=false;
  await db.query('DELETE FROM desktop_network_windows WHERE run_token=$1',[heldToken]);
  await start.click();
  await expect(firstPair).toContainText(`账号行 ${ids['manual-next']}`, {timeout:30_000});
  await expect(firstPair.locator('.refresh-occupancy')).toHaveText('占用');
  await expect(refreshRows).toHaveCount(2);
  await expect.poll(async()=> (await read('manual-next')).shop_status.value,{timeout:40_000}).toBe('待验证手机号');
  await expect.poll(async()=> (await db.query("SELECT count(*)::int n FROM desktop_registration_tasks WHERE status='running'")).rows[0].n,{timeout:100_000}).toBe(0);
  await expect(start).toBeDisabled();
  assert.deepEqual(submissions,['manual-first@example.invalid','manual-next@example.invalid']);
  await assert.rejects(page.evaluate(()=>window.desktop.startWorkbenchQueue(1,'GB')),/请先选择/);
  assert.equal((await read('automatic')).shop_status.value,'未注册');
  await page.evaluate(id=>window.desktop.addToWorkbenchQueue([id],'GB'),ids['automatic']);
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(async()=> (await read('automatic')).shop_status.value,{timeout:40_000}).toBe('待验证手机号');
  await expect.poll(()=>browsers.size,{timeout:100_000}).toBe(0);
  await expect.poll(async()=> (await db.query('SELECT count(*)::int n FROM desktop_network_windows')).rows[0].n).toBe(0);
  await expect(refreshRows).toHaveCount(2);
  await expect(firstPair).toContainText('空闲');
  await firstPair.getByRole('button').click();
  await expect(firstPair).toContainText(`最近一次刷新 · 账号行 ${ids['automatic']}`);
  const refreshScreenshot = path.join(directory, 'refresh-pairs-after-release.png');
  await page.screenshot({path:refreshScreenshot});
  emit('Two saved rows remained fixed through three actual fixture browser lifecycles', {ids, screenshot:refreshScreenshot});
  await expect(stop).toBeDisabled();
  await expect(start).toBeDisabled();
  assert.deepEqual(submissions,['manual-first@example.invalid','manual-next@example.invalid','automatic@example.invalid']);
  assert.deepEqual(recordFailure,[]);
  assert.equal(groups.length,1,'All windows from the same file must reuse its group');
  for(const label of ['manual-first','manual-next','automatic']){
    const fields=await read(label);
    assert.equal(fields.registration_confirmed.value,'true');
    assert.ok(fields.shop_name.value && fields.shop_password.value);
    assert.equal(fields.payment_method.value,'VintedPay');
  }
  emit('Empty queue stays idle; explicitly selected remaining account uses the same Worker through registration, readback and cleanup',{ids,submitted:submissions.length,leases:0});
  }
  }
} catch (error) {
  if (db) {
    const accounts = await db.query("SELECT email, fields->'shop_status'->>'value' AS status, fields->'registration_remark'->>'value' AS remark FROM email_accounts WHERE email LIKE 'manual-%@example.invalid' ORDER BY id").catch(() => ({rows:[]}));
    const runs = await db.query('SELECT stage,status FROM country_workflow_runs ORDER BY id').catch(() => ({rows:[]}));
    const events = await testPage?.evaluate(() => window.desktop.getCountryEvents('GB')).catch(() => []);
    emit('Fixture failure diagnostics', {accounts:accounts.rows, runs:runs.rows, events, recordFailure, opened:opened.length});
  }
  throw error;
} finally {
  releaseSubmit();
  await app?.close().catch(()=>{});
  await Promise.allSettled([...browsers.values()].map(browser=>browser.close()));
  api.close();
  await db?.end();
  if(created)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
  await admin.end();
}
