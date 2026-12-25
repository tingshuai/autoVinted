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
const waitForConfig=process.env.VINTED_FIXTURE_WAITING_PAIR==='1';
const heldId='fixture-manually-held';
let holdSecondPair=waitForConfig;
let app, db, created=false, releaseSubmit;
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
    case '/browser/list': data={list:[{id:'baseline',name:'VintedDesktop-Profile-001'},...profiles.values()]};break;
    case '/browser/fingerprint/random': data={webGLManufacturer:'AMD',webGLRender:'AMD fixture'};break;
    case '/browser/update': {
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
      let email='';
      await context.route(/^https?:\/\//,route=>route.abort());
      await context.route('https://www.vinted.co.uk/**',async route=>{
        const url=new URL(route.request().url());
        let body='';
        if (route.request().method()==='POST'){
          assert.equal(url.pathname,'/submit');
          email=new URLSearchParams(route.request().postData()).get('email');
          submissions.push(email);
          if(email==='manual-first@example.invalid')await holdSubmit;
          body='<script>location.replace("/users/verification/phone")</script>';
        }else if (url.pathname==='/')body='<header><a href="/member/register/select_type">Sign up | Log in</a></header>';
        else if(url.pathname==='/member/register/select_type')body='<a data-testid="auth-select-type--register-email" href="/member/register/email">email</a>';
        else if(url.pathname==='/member/register/email')body='<form action="/submit" method="post"><input name="login"><input type="email" name="email"><input type="password" name="password" minlength="8"><label><input type="checkbox">I accept terms</label><button>Continue</button></form>';
        else if(url.pathname==='/users/verification/phone')body='<h1>Add a phone number to secure your account</h1>';
        else if(url.pathname==='/wallet/setup')body='<p>Your Vinted Balance is managed by VintedPay, a licensed payment service provider.</p>';
        else if(url.pathname==='/settings/account')body='<p>'+email+'</p><p>Add a phone number</p>';
        else if(url.pathname==='/inbox')body='<h1>Inbox</h1>';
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
    case '/r/queue-fixture-b': response.end(JSON.stringify({status:'ok'}));return;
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
  await app.evaluate((_,preload)=>{
    const req=process.getBuiltinModule('node:module').createRequire(process.execPath);
    const cp=req('node:child_process'), original=cp.fork;
    cp.fork=(file,args,options)=>original(file,args,{...options,execArgv:['--require',preload]});
    req('node:module').syncBuiltinESMExports();
  },boot);
  await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const source='queue-fixture.txt';
  const batch=(await db.query("INSERT INTO email_imports(filename,country_code) VALUES($1,'GB') RETURNING id",[source])).rows[0].id;
  await db.query("INSERT INTO email_import_groups(country_code,filename,group_id) VALUES('GB',$1,'fixture-group')",[source]);
  const ids={};
  for(const [label,eligible] of [['manual-first',true],['manual-next',true],['automatic',true],['already',false]]){
    const email=`${label}@example.invalid`;
    const fields={shop_email:{value:email},shop_status:{value:eligible?'未注册':'已注册'}};
    const row=(await db.query("INSERT INTO email_accounts(import_id,email,country_code,fields) VALUES($1,$2,'GB',$3) RETURNING id",[batch,email,fields])).rows[0];
    ids[label]=row.id;
  }
  await db.query(`INSERT INTO email_accounts(import_id,email,country_code,fields)
    SELECT $1,'registered-'||n||'@example.invalid','GB','{"shop_status":{"value":"已注册"}}'::jsonb
    FROM generate_series(1,18) n`,[batch]);
  await page.evaluate(pairs=>window.desktop.setNetworkPairs(pairs,'GB'),['a','b'].map((suffix,i)=>({refreshUrl:base+'/r/queue-fixture-'+suffix,socks5:'127.0.0.1:'+(28080+i),intervalMinutes:1})));
  const start=page.getByRole('button',{name:'启动队列',exact:true}), stop=page.getByRole('button',{name:'停止调度',exact:true});
  const mail=()=>page.getByLabel('邮箱账号',{exact:true}).click();
  const dashboard=()=>page.getByLabel('工作台',{exact:true}).click();
  await expect(stop).toBeDisabled();
  await mail();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  const add=page.getByRole('button',{name:'加入队列',exact:true});
  const check=label=>page.getByRole('checkbox',{name:'选择账号 '+ids[label],exact:true});
  const all=page.getByRole('checkbox',{name:'选择当前页可入队账号'});
  await expect(add).toBeDisabled();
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
  emit('Actual sticky checkbox, page selection, eligibility gate and manual enqueue order',{ids,screenshot});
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
  assert.equal(browsers.size,0);
  assert.equal(opened.length,1);
  assert.equal((await read('manual-next')).shop_status.value,'未注册');
  assert.equal((await read('automatic')).shop_status.value,'未注册');
  emit('Existing real Worker completed registration and closed after stopping; downstream accounts were untouched',{submissions:submissions.length,pending:ids['manual-next']});
  holdSecondPair=false;
  await db.query('DELETE FROM desktop_network_windows WHERE run_token=$1',[heldToken]);
  await start.click();
  await expect.poll(async()=> (await read('manual-next')).shop_status.value,{timeout:40_000}).toBe('待验证手机号');
  await expect(start).toBeEnabled({timeout:100_000});
  assert.deepEqual(submissions,['manual-first@example.invalid','manual-next@example.invalid']);
  await start.click();
  await expect.poll(async()=> (await read('automatic')).shop_status.value,{timeout:40_000}).toBe('待验证手机号');
  await expect.poll(()=>browsers.size,{timeout:100_000}).toBe(0);
  await expect.poll(async()=> (await db.query('SELECT count(*)::int n FROM desktop_network_windows')).rows[0].n).toBe(0);
  await expect(stop).toBeDisabled();
  await expect(start).toBeDisabled();
  assert.deepEqual(submissions,['manual-first@example.invalid','manual-next@example.invalid','automatic@example.invalid']);
  assert.deepEqual(recordFailure,[]);
  for(const label of ['manual-first','manual-next','automatic']){
    const fields=await read(label);
    assert.equal(fields.registration_confirmed.value,'true');
    assert.ok(fields.shop_name.value && fields.shop_password.value);
    assert.equal(fields.payment_method.value,'VintedPay');
  }
  emit('Empty queue discovered the remaining eligible account and ran the same real Worker through registration, readback and cleanup',{ids,submitted:submissions.length,leases:0});
} finally {
  releaseSubmit();
  await app?.close().catch(()=>{});
  await Promise.allSettled([...browsers.values()].map(browser=>browser.close()));
  api.close();
  await db?.end();
  if(created)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
  await admin.end();
}
