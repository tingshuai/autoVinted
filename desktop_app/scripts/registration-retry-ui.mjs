import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import pg from 'pg';
import {_electron as electron} from 'playwright';
import {expect} from 'playwright/test';
import electronPath from 'electron';
import {LEGACY_DEVICE_ID} from '../dist-electron/network-config.js';

const config={host:'127.0.0.1',port:Number(process.env.AUTOVINTED_TEST_DB_PORT||54329),user:'autovinted'};
const database='retry_ui_'+randomUUID().replaceAll('-','');
const admin=new pg.Client({...config,database:'postgres'});
const directory=await mkdtemp('D:/CodexData/CodexDownloads/registration-retry-ui-');
let db,app,created=false;
const requests=[];let loggedIn=false;
const api=createServer((request,response)=>{requests.push(request.url);response.setHeader('content-type','application/json');response.end(JSON.stringify(loggedIn ? request.url==='/group/add' ? {success:false,msg:'Fixture group creation deliberately unavailable'} : {success:true,data:{list:[],totalNum:0}} : {success:false,msg:'Please log in'}));});
await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
const submitted='2026-12-29T16:47:50.801Z';
const pack=o=>Object.fromEntries(Object.entries(o).map(([key,value])=>[key,{value}]));
try {
  await admin.connect();await admin.query('CREATE DATABASE '+database);created=true;
  db=new pg.Pool({...config,database});
  app=await electron.launch({executablePath:electronPath,args:['--user-data-dir='+path.join(directory,'desktop'),'.'],
    env:{...process.env,VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:database,AUTOVINTED_ACCEPTANCE_MODE:'1',
      BITBROWSER_API_URL:'http://127.0.0.1:'+api.address().port}});
  const page=await app.firstWindow();
  await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
  const batch=(await db.query("INSERT INTO email_imports(filename,country_code) VALUES('retry-fixture.txt','GB') RETURNING id")).rows[0].id;
  const examples={
    blocked:{route:'bit',fields:{shop_status:'未注册',registration_submitted_at:submitted,registration_attempt:'prior',
      registration_unregistered_confirmed:'true',registration_rejected:'session-blocked-http-403',registration_response_status:'403',
      registration_response_path:'/web/api/auth/email-register',registration_cleanup_submission_at:submitted,registration_cleanup_state:'deleted'}},
    foreign:{route:'bit',fields:{shop_status:'注册失败',registration_failure_kind:'pre-submission'}},
    ios:{route:'ios',fields:{shop_status:'注册失败',registration_failure_kind:'pre-submission'}},
    knownpass:{route:'review',fields:{shop_status:'未注册',shop_password:'fixture-store-password'}},
    unknown:{route:'bit',fields:{shop_status:'注册失败',registration_submitted_at:submitted}},
    registered:{route:'bit',fields:{shop_status:'未注册',registration_confirmed:'true'}},
  };
  const ids={};
  for(const [key,entry] of Object.entries(examples)) {
    const email=`${key}@example.invalid`;
    ids[key]=(await db.query(`INSERT INTO email_accounts(import_id,email,country_code,registration_route,fields)
      VALUES($1,$2,'GB',$3,$4) RETURNING id`,[batch,email,entry.route,JSON.stringify(pack({shop_email:email,...entry.fields}))])).rows[0].id;
  }
  await db.query("UPDATE email_accounts SET bitbrowser_window_id='foreign-old',bitbrowser_device_id='other-desktop' WHERE id=$1",[ids.foreign]);
  await db.query("UPDATE email_accounts SET bitbrowser_window_id='fixture-owned',bitbrowser_device_id=$2 WHERE id=$1",[ids.registered,LEGACY_DEVICE_ID]);
  await page.evaluate(()=>window.desktop.setNetworkPairs([{refreshUrl:'https://fixture.invalid/refresh',socks5:'127.0.0.1:1080',intervalMinutes:1}],'GB'));
  await assert.rejects(page.evaluate(()=>window.desktop.startWorkbenchQueue(1,'GB')),/请先选择/);
  await assert.rejects(page.evaluate(()=>window.desktop.startIosQueue('GB',1)),/请先选择/);
  await page.getByLabel('邮箱账号',{exact:true}).click();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  const checkbox=key=>page.getByRole('checkbox',{name:'选择账号 '+ids[key],exact:true});
  await expect(checkbox('blocked')).toBeEnabled();await expect(checkbox('ios')).toBeEnabled();await expect(checkbox('knownpass')).toBeEnabled();
  await expect(checkbox('unknown')).toBeDisabled();await expect(checkbox('registered')).toBeDisabled();
  const row=key=>page.locator('.mail-accounts-table tbody tr').filter({has:checkbox(key)});
  await expect(row('registered').getByRole('button',{name:'打开',exact:true})).toBeEnabled();
  requests.length=0;
  await row('registered').getByRole('button',{name:'打开',exact:true}).click();
  const toast=page.locator('.copy-toast');
  await expect(toast).toContainText('请先在比特浏览器客户端登录');
  await expect(toast).not.toContainText('Error invoking remote method');
  assert.ok(requests.includes('/browser/list')&&!requests.includes('/browser/open'),
    'Logged-out preflight must check login without opening the account window');
  assert.equal((await db.query('SELECT count(*)::int n FROM desktop_network_windows')).rows[0].n,0);
  for(const key of ['blocked','ios','knownpass','foreign']) {
    await row(key).getByRole('button',{name:'启动',exact:true}).click();
    await expect(page.getByRole('menuitem',{name:'比特启动'})).toBeVisible();
    await expect(page.getByRole('menuitem',{name:'iOS 启动'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem',{name:'比特启动'})).toHaveCount(0);
  }
  await checkbox('blocked').check();await checkbox('ios').check();await checkbox('knownpass').check();await checkbox('foreign').check();
  await page.getByRole('button',{name:'加入队列',exact:true}).click();
  const events=await page.evaluate(()=>window.desktop.getCountryEvents('GB'));
  const pending=events.find(event=>event.type==='workbench-queue')?.pending;
  assert.deepEqual(pending.map(String).sort(),[String(ids.blocked),String(ids.ios),String(ids.knownpass),String(ids.foreign)].sort());
  await page.screenshot({path:path.join(directory,'retry-selection.png')});
  await expect(page.getByRole('button',{name:'邮箱注册',exact:true})).toHaveCount(0);
  await page.evaluate(()=>window.desktop.clearWorkbenchQueue('GB'));
  loggedIn=true;
  await row('foreign').getByRole('button',{name:'启动',exact:true}).click();
  await page.getByRole('menuitem',{name:'比特启动',exact:true}).click();
  await expect.poll(async()=>(await db.query('SELECT status FROM desktop_registration_tasks WHERE account_id=$1',[ids.foreign])).rows[0]?.status,{timeout:20000}).toBe('finished');
  const task=(await db.query('SELECT route,outcome,snapshot FROM desktop_registration_tasks WHERE account_id=$1',[ids.foreign])).rows[0];
  assert.equal(task.route,'bit');assert.equal(task.snapshot.bitbrowser_window_id,'foreign-old');
  assert.equal((await db.query('SELECT status FROM desktop_retired_windows WHERE window_id=$1',['foreign-old'])).rows[0].status,'pending');
  assert.ok(!requests.includes('/browser/open'),'Expected pre-submission fixture failure must not open a live browser');
  await page.screenshot({path:path.join(directory,'single-start-terminal-fixture.png')});
  console.log('EVIDENCE '+JSON.stringify({action:'Actual row menu starts the unified task and finishes a controlled pre-submit failure without waiting for the foreign old window',route:task.route,outcome:task.outcome}));

  console.log('PASS desktop retry selection, route choices and logged-out open preflight with a readable login prompt');
} catch(error) {
  if(app)await (await app.firstWindow()).screenshot({path:path.join(directory,'failure-fixture.png')}).catch(()=>{});
  throw error;
} finally {
  if(app)await app.close();api.close();if(db)await db.end();
  try{if(created)await admin.query('DROP DATABASE '+database+' WITH (FORCE)');}finally{await admin.end();}
}
