import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer, request } from 'node:https';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createStatusHandler, verifyDatabase } from '../../refresh_status_service/server.mjs';

const require = createRequire(import.meta.url);
const serviceRoot = fileURLToPath(new URL('../../refresh_status_service/', import.meta.url));
const { Pool } = require(path.join(serviceRoot, 'node_modules', 'pg'));
const { _electron } = require(process.env.AUTOVINTED_TEST_PLAYWRIGHT || 'playwright');
const directory = process.env.AUTOVINTED_TEST_STATUS_ROOT;
const executable = process.env.AUTOVINTED_TEST_DESKTOP_EXE;
const openssl = process.env.AUTOVINTED_TEST_OPENSSL;
assert.ok(directory && path.isAbsolute(directory) && executable && openssl, 'Configure a test directory, packaged app and OpenSSL.');

const secret = () => randomBytes(30).toString('base64url');
const clients = ['probe-a', 'probe-b', 'iphone-one', 'iphone-two'].map(id => ({id,token:secret()}));
const profile = id => path.join(directory,id);
const schema = await fs.readFile(path.join(serviceRoot,'schema.sql'),'utf8');
const fixtureSelector = createHash('sha256').update('offline-test-selector').digest('hex');
const remoteId = createHash('sha256').update('offline-test-status').digest('hex');
const route = '/api/v1/ios-refresh-status';

async function waitFor(read, failure, timeout = 15000) {
  const deadline = Date.now()+timeout;
  do {
    try { if (await read()) return; }
    catch { /* Process startup may precede resource readiness. */ }
    await delay(400);
  } while (Date.now() < deadline);
  throw new Error(failure);
}

async function launch(id, certificate) {
  const electron = await _electron.launch({
    executablePath:executable, env:{...process.env,AUTOVINTED_IOS_DATA:profile(id),NODE_EXTRA_CA_CERTS:certificate},
    timeout:22000,
  });
  try {
    const page = await electron.firstWindow({timeout:15000});
    await page.getByAltText('VT ios').waitFor();
    await waitFor(() => page.evaluate(() => Boolean(window.desktop?.snapshot)), 'App workbench did not load.');
    await page.evaluate(() => window.desktop.snapshot('GB'));
    await page.getByRole('button',{name:'系统配置',exact:true}).click();
    return {electron,page};
  } catch (error) {
    await electron.close();
    throw error;
  }
}

async function connect(app, client, base) {
  await app.page.getByLabel('状态服务地址').fill(base);
  await app.page.getByLabel('此电脑的连接密钥').fill(client.token);
  await app.page.getByRole('button',{name:'连接状态服务',exact:true}).click();
  await app.page.getByRole('status').getByText('已连接独立 iOS 刷新状态服务。',{exact:true}).waitFor();
}

async function synchronize(app, message='已更新线上刷新状态。') {
  const notice=app.page.getByRole('status');
  if (await notice.isVisible()) await notice.getByRole('button',{name:'关闭',exact:true}).click();
  await app.page.getByRole('button',{name:'立即同步',exact:true}).click();
  await notice.getByText(message,{exact:true}).waitFor();
}

function addOfflineLink(id) {
  const db = new DatabaseSync(path.join(profile(id),'business.sqlite3'));
  db.exec('PRAGMA busy_timeout=5000');
  try {
    db.prepare('INSERT INTO refresh_links(id,country,label,selector,cooldown_seconds,result,assigned_device) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(),'GB','local-only fixture label',fixtureSelector,300,JSON.stringify({status:'pending'}),'a'.repeat(24));
  } finally { db.close(); }
}

await fs.mkdir(directory,{recursive:true});
const pem = path.join(directory,'test-ca.pem');
const keyFile = path.join(directory,'test-key.pem');
let container, pool, listener, first, second;
const postgresPass = secret();
let temporarilyUnavailable = false;
try {
  container = execFileSync('docker.exe',['run','--detach','--rm','--pull','never','--name','autovinted-status-fixture-'+randomUUID().slice(0,8),
    '--tmpfs','/var/lib/postgresql/data','--publish','127.0.0.1::5432',
    '-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=autovinted_ios_status','postgres:17-alpine'],
    {encoding:'utf8',env:{...process.env,POSTGRES_PASSWORD:postgresPass},windowsHide:true,timeout:20000}).trim();
  assert.match(container,/^[a-f0-9]{64}$/);
  const bound = execFileSync('docker.exe',['port',container,'5432/tcp'],{encoding:'utf8',windowsHide:true}).trim();
  const port = Number(/^127\.0\.0\.1:([0-9]+)$/.exec(bound)?.[1]);
  assert.ok(port);
  pool = new Pool({host:'127.0.0.1',port,user:'postgres',password:postgresPass,database:'autovinted_ios_status',connectionTimeoutMillis:1200});
  await waitFor(()=>pool.query('SELECT 1'),'Isolated PostgreSQL did not start.',25000);
  await pool.query(schema);
  await verifyDatabase(pool);
  const migrationCheck=await pool.connect();
  try {
    await migrationCheck.query('BEGIN');
    await migrationCheck.query('CREATE TABLE public.email_accounts (id integer)');
    await assert.rejects(()=>verifyDatabase(migrationCheck),/separate AutoVinted-iOS/);
  } finally {
    await migrationCheck.query('ROLLBACK');
    migrationCheck.release();
  }
  execFileSync(openssl,['req','-x509','-nodes','-newkey','rsa:2048','-keyout',keyFile,'-out',pem,'-days','1',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],{windowsHide:true,stdio:'pipe',timeout:15000});
  const ca=await fs.readFile(pem);
  const handler=createStatusHandler({pool,clients});
  listener=createServer({key:await fs.readFile(keyFile),cert:ca},(req,res)=>{
    if (temporarilyUnavailable) {res.writeHead(503);res.end();return;}
    void handler(req,res);
  });
  await new Promise((resolve,reject)=>{listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);});
  const base='https://127.0.0.1:'+listener.address().port;
  async function exchange(token, snapshot) {
    const content=snapshot && JSON.stringify(snapshot);
    return new Promise((resolve,reject)=>{
      const req=request(base+route,{ca,method:snapshot?'PUT':'GET',headers:{
        ...(token && {authorization:'Bearer '+token}),
        ...(content && {'content-type':'application/json','content-length':Buffer.byteLength(content)})
      }},res=>{
        const chunks=[];
        res.on('data',chunk=>chunks.push(chunk));
        res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks))}));
      });
      req.on('error',reject);
      req.end(content);
    });
  }
  assert.equal((await exchange(null)).status,401);
  const pending={id:remoteId,country:'GB',state:'pending',remainingSeconds:0};
  const lastCheck={status:'verified', at:Math.floor(Date.now()/1000)};
  assert.equal((await exchange(clients[0].token,{revision:2,links:[{...pending,rawUrl:'https://test.invalid/0'}]})).status,200);
  assert.equal((await exchange(clients[0].token,{revision:1,links:[]})).status,409);
  const available = createHash('sha256').update('offline-available').digest('hex');
  const busy = createHash('sha256').update('offline-busy').digest('hex');
  assert.equal((await exchange(clients[1].token,{revision:1,links:[
    {...pending,state:'cooldown',remainingSeconds:20,lastCheck:{...lastCheck, rawUrl:'https://test.invalid/1'}},
    {...pending,id:available,state:'available'},
    {...pending,id:busy,state:'busy'},
  ]})).status,200);
  const fresh=(await exchange(clients[0].token)).body.links;
  assert.deepEqual(fresh.map(row=>row.state),['pending','cooldown','available','busy']);
  assert.equal(fresh[0].lastCheck,undefined);
  assert.deepEqual(fresh[1].lastCheck,lastCheck);
  assert.equal((await exchange(clients[1].token,{revision:2,links:[{...pending,state:'remote-command'}]})).status,400);
  assert.equal((await exchange(clients[1].token,{revision:2,links:[{...pending,lastCheck:{status:'verified',at:-1}}]})).status,400);
  await pool.query("UPDATE public.ios_refresh_status SET observed_at=clock_timestamp()-interval '46 seconds'");
  const observed=(await exchange(clients[1].token)).body.links;
  assert.deepEqual(observed.map(row=>[row.state,row.stale]),[['pending',true],['unknown',true],['unknown',true],['unknown',true]]);
  assert.deepEqual(observed[1].lastCheck,lastCheck);
  assert.ok(!(await pool.query('SELECT links FROM public.ios_refresh_status')).rows.some(row=>row.links[0].rawUrl));
  assert.deepEqual((await pool.query("SELECT links FROM public.ios_refresh_status WHERE publisher='probe-b'")).rows[0].links[0].lastCheck,lastCheck);
  await pool.query("DELETE FROM public.ios_refresh_status WHERE publisher LIKE 'probe-%'");
  console.log('PostgreSQL verified authorization, stale revisions, publisher isolation, expiry, and minimal mirrored data.');

  first=await launch(clients[2].id,pem);
  second=await launch(clients[3].id,pem);
  addOfflineLink(clients[2].id);
  await connect(first,clients[2],base);
  await connect(second,clients[3],base);
  const shared=second.page.getByRole('row').filter({hasText:'iphone-one'});
  await shared.getByText('待核实',{exact:true}).waitFor();
  assert.equal((await second.page.evaluate(() => window.desktop.snapshot('GB'))).links.length,0);
  await first.electron.close();
  first=null;
  const db=new DatabaseSync(path.join(profile(clients[2].id),'business.sqlite3'));
  try {
    db.prepare('UPDATE refresh_links SET result=?,ready_after=?').run(JSON.stringify({...lastCheck,job:'local-fixture'}),
      Math.floor(Date.now()/1000)+300);
  } finally { db.close(); }
  first=await launch(clients[2].id,pem);
  await first.page.getByText('已连接 · iphone-one',{exact:true}).waitFor();
  await first.page.locator('.link-list').getByText(/^刷新已确认/).waitFor();
  await synchronize(first);
  temporarilyUnavailable=true;
  await synchronize(second,'刷新状态服务返回 HTTP 503');
  await second.page.getByText('同步待核实',{exact:true}).waitFor();
  temporarilyUnavailable=false;
  await synchronize(second);
  await shared.getByText(/^冷却中/).waitFor();
  await shared.getByText(/^刷新已确认/).waitFor();
  const delivered=(await second.page.evaluate(() => window.desktop.snapshot('GB'))).sharedRefresh.links
    .find(link=>link.publisher==='iphone-one');
  assert.deepEqual(delivered.lastCheck,lastCheck);
  assert.equal((await second.page.evaluate(() => window.desktop.snapshot('GB'))).links.length,0);
  assert.ok(!(await fs.readFile(path.join(profile(clients[2].id),'refresh-status.dat'))).includes(Buffer.from(clients[2].token)));
  await second.page.locator('.shared-refresh').screenshot({path:path.join(directory,'shared-refresh-readback.png')});
  const beforeEdit=(await first.page.evaluate(() => window.desktop.snapshot('GB'))).links[0];
  await first.page.getByRole('button',{name:'编辑 local-only fixture label',exact:true}).click();
  const editor=first.page.getByRole('dialog',{name:'编辑刷新绑定'});
  await editor.getByLabel('显示名称').fill('更新后的测试绑定');
  await editor.getByLabel('冷却时间（秒）').fill('90');
  await editor.getByRole('button',{name:'保存绑定'}).click();
  await editor.waitFor({state:'detached'});
  const afterEdit=(await first.page.evaluate(() => window.desktop.snapshot('GB'))).links[0];
  assert.equal(afterEdit.label,'更新后的测试绑定');
  assert.equal(afterEdit.cooldown_seconds,90);
  assert.equal(afterEdit.ready_after,beforeEdit.ready_after);
  assert.deepEqual(afterEdit.lastCheck,beforeEdit.lastCheck);
  const remove=first.page.getByRole('button',{name:'移除 更新后的测试绑定',exact:true});
  assert.ok(await remove.isDisabled());
  const expired=new DatabaseSync(path.join(profile(clients[2].id),'business.sqlite3'));
  try {
    expired.exec('PRAGMA busy_timeout=5000');
    const result=expired.prepare('SELECT selector FROM refresh_links WHERE id=?').get(afterEdit.id);
    assert.equal(result.selector,fixtureSelector);
    expired.prepare('UPDATE refresh_links SET ready_after=0 WHERE id=?').run(afterEdit.id);
  } finally {expired.close();}
  await first.electron.evaluate(({dialog}) => { dialog.showMessageBox=async()=>({response:1}); });
  await remove.click();
  await first.page.getByRole('status').getByText('已移除刷新链接绑定。',{exact:true}).waitFor();
  await synchronize(first);
  await synchronize(second);
  await shared.waitFor({state:'detached'});
  console.log('Editing preserved active cooldown and link identity; confirmed removal was reflected by the peer.');
  await second.page.getByRole('button',{name:'停用同步',exact:true}).click();
  await second.page.getByRole('status').getByText('已停用本机状态同步。',{exact:true}).waitFor();
  await second.page.getByRole('button',{name:'连接状态服务',exact:true}).waitFor();
  await assert.rejects(()=>fs.stat(path.join(profile(clients[3].id),'refresh-status.dat')),{code:'ENOENT'});
  await synchronize(first);
  console.log('Two packaged Windows profiles shared only status and recovered after restart and a service outage.');
} finally {
  await Promise.allSettled([first?.electron.close(),second?.electron.close()]);
  if (listener) {
    listener.closeAllConnections();
    await new Promise(resolve=>listener.close(resolve));
  }
  if (pool) await pool.end();
  if (container) execFileSync('docker.exe',['stop','-t','4',container],{encoding:'utf8',windowsHide:true,timeout:16000});
  await fs.rm(keyFile,{force:true});
}
