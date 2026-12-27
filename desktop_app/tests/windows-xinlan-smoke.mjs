import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const playwright = require(process.env.AUTOVINTED_TEST_PLAYWRIGHT || 'playwright');
const data = process.env.AUTOVINTED_TEST_XINLAN_PROFILE;
const executable = process.env.AUTOVINTED_TEST_DESKTOP_EXE;
const installedClient = process.env.AUTOVINTED_TEST_XINLAN_LOCAL_EXE;
assert.ok(data && path.isAbsolute(data) && executable, 'Use an isolated profile and the packaged AutoVinted-iOS executable.');
await fs.mkdir(data, { recursive: true });
const first = 'existing@example.invalid';
const second = 'missing@example.invalid';
const filename = 'xinlan-source.txt';
const original = path.join(data, filename);
const renamed = path.join(data, 'renamed-xinlan-source.txt');
const contents = `${first}----fixture-only----backup@example.invalid\n${second}----fixture-only----backup@example.invalid\n`;
await fs.writeFile(original, contents);
await fs.writeFile(renamed, contents);
const group = '[iOS][GB] ' + filename;
const uid = 'fixture-mailbox-scope-A';
const key = 'fixture-mailbox-key-only';
const oldGroup = '[GB] original-source.txt';
let remote = {
  rows: { [first]: {email:first, username:'Original mailbox', proofEmail:'old-recovery@example.invalid', groups:[2]} },
  groupOpen: false, allowAdd: false, requests: [],
};

async function dropFile(page, name, text) {
  await page.locator('dialog.import-format').waitFor({state:'detached'});
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button =>
    button.textContent.trim() === '导入账号' && !button.disabled));
  return page.locator('main').evaluate((target, file) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([file.text], file.name));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, { name, text });
}

async function launch(fixturePath) {
  const instance = await playwright._electron.launch({
    executablePath: executable, env: {...process.env, AUTOVINTED_IOS_DATA:data}, timeout: 20000,
  });
  try {
    const page = await instance.firstWindow({timeout:15000});
    await page.getByAltText('VT ios').waitFor();
    await instance.evaluate(({dialog}, params) => {
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[params.fixturePath]});
      globalThis.mailFixture = params.remote;
      const actualFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname !== 'bsh.bhdata.com' && url.hostname !== 'authhk.bhdata.com') return actualFetch(input, init);
        const cache = globalThis.mailFixture;
        const action = url.pathname.split('/').at(-1);
        if (url.hostname !== 'bsh.bhdata.com' || url.searchParams.get('uid') !== params.uid ||
            url.searchParams.get('sign') !== params.key) throw new Error('Unexpected fixture authorization');
        const email = url.searchParams.get('email');
        cache.requests.push({ action, email, hasPassword: url.searchParams.has('pass'), groups: url.searchParams.get('groups') });
        function response(value, code=0) { return Response.json({code,data:value}); }
        const groupRows = [{id:2,parentId:0,name:params.oldGroup,readOnly:false}];
        if (cache.groupOpen) groupRows.push({id:7,parentId:0,name:params.group,readOnly:false});
        if (action === 'getApiInfo') return response({uid:cache.returnedUid ?? params.uid});
        if (action === 'accountList') {
          const value = Object.values(cache.rows);
          return response({value,total:value.length});
        }
        if (action === 'groupList') return cache.offline ? response({},4) : response({value:groupRows,total:groupRows.length});
        if (action !== 'accountSet') throw new Error('Unrecognized simulated heart-mail API operation');
        const groups = url.searchParams.get('groups');
        if (!groups) {
          if (!cache.allowAdd) return response({},7);
          if (cache.rows[email]) throw new Error('Unexpected duplicate mailbox write');
          cache.rows[email] = {email,username:'New fixture mailbox',groups:[]};
          return response({});
        }
        if (!cache.rows[email] || url.searchParams.has('pass')) throw new Error('Unexpected group update');
        const ids = groups.split('|').map(name => groupRows.find(row => row.name === name)?.id);
        if (ids.some(id => id == null)) throw new Error('Unrecognized test group');
        cache.rows[email].groups = ids;
        return response({});
      };
    }, {fixturePath,remote,uid,key,oldGroup,group});
    return {instance,page};
  } catch (error) {
    await instance.close();
    throw error;
  }
}

let app;
try {
  app = await launch(original);
  const connection = () => app.page.evaluate(({uid,key}) => window.desktop.connectXinlan('mainland',uid,key), {uid,key});
  await app.instance.evaluate(() => { globalThis.mailFixture.returnedUid = 'other-fixture-identity'; });
  await assert.rejects(connection,/心蓝授权 ID 核验失败/);
  await app.instance.evaluate(() => {
    delete globalThis.mailFixture.returnedUid;
    globalThis.mailFixture.offline = true;
  });
  await assert.rejects(connection,/心蓝客户端未在线/);
  await assert.rejects(()=>fs.stat(path.join(data,'xinlan.dat')),{code:'ENOENT'});
  await app.instance.evaluate(() => { globalThis.mailFixture.offline = false; });
  if (installedClient) {
    await app.instance.evaluate(({shell,dialog}, paths) => {
      globalThis.selectedFixturePath = paths.client;
      shell.openPath = async file => { globalThis.xinlanFixtureLaunched = file; return ''; };
      dialog.showOpenDialog = async (_window, options) => ({canceled:false,filePaths:[
        options.filters[0].extensions[0] === 'exe' ? globalThis.selectedFixturePath : paths.source,
      ]});
    }, {client:installedClient, source:original});
    await app.page.getByRole('button',{name:'系统配置',exact:true}).click();
    await app.page.getByRole('button',{name:'查找客户端',exact:true}).click();
    await app.page.getByRole('status').getByText('已核验本机心蓝客户端。',{exact:true}).waitFor();
    const found = await app.page.evaluate(()=>window.desktop.findXinlanClient());
    assert.equal(found.path.toLowerCase(),installedClient.toLowerCase());
    assert.ok(found.version);
    await app.page.getByRole('button',{name:'选择程序',exact:true}).click();
    await app.page.getByRole('status').getByText('已保存本机心蓝客户端位置。',{exact:true}).waitFor();
    const unsigned = path.join(data,'BHMailer.exe');
    await fs.writeFile(unsigned,'synthetic unsigned client');
    await app.instance.evaluate(file => { globalThis.selectedFixturePath = file; }, unsigned);
    await app.page.getByRole('button',{name:'选择程序',exact:true}).click();
    await app.page.getByRole('status').getByText('请选择带有心蓝数据有效签名的 BHMailer.exe',{exact:true}).waitFor();
    assert.equal((await fs.readFile(path.join(data,'xinlan-client.txt'),'utf8')).toLowerCase(),installedClient.toLowerCase());
    if (found.running === false) {
      await app.page.getByRole('button',{name:'打开心蓝',exact:true}).click();
      await app.page.getByRole('status').getByText('已启动心蓝邮箱助手，请在客户端核对登录状态。',{exact:true}).waitFor();
      assert.equal((await app.instance.evaluate(()=>globalThis.xinlanFixtureLaunched)).toLowerCase(),installedClient.toLowerCase());
    }
    console.log('Authenticated the installed Xinlan executable, saved its path, and blocked a different file.');
  }
  await connection();
  await app.page.getByRole('button',{name:'邮箱账号',exact:true}).click();
  const beforeInvalidFile = await app.instance.evaluate(() => globalThis.mailFixture.requests.length);
  await dropFile(app.page, 'malformed.txt', contents + 'bad row\n');
  const format = app.page.getByRole('dialog', {name:'导入格式示例'});
  await format.getByText(/第 3 行/).waitFor();
  assert.equal(await app.instance.evaluate(() => globalThis.mailFixture.requests.length),beforeInvalidFile);
  await format.getByRole('button', {name:'知道了'}).click();
  await app.page.locator('dialog.import-format').waitFor({state:'detached'});
  await app.page.getByRole('button',{name:'导入账号',exact:true}).click();
  await app.page.getByRole('status').filter({hasText:'心蓝读回 1/2 个账号'}).waitFor({timeout:15000});
  await app.page.getByRole('row').filter({hasText:first}).getByText('待归组',{exact:true}).waitFor();
  await app.page.getByRole('row').filter({hasText:second}).getByText('待同步',{exact:true}).waitFor();
  remote = await app.instance.evaluate(() => globalThis.mailFixture);
  assert.equal(remote.requests.filter(row=>row.action==='accountSet').length,1);
  assert.ok(!(await fs.readFile(path.join(data,'xinlan.dat'))).includes(Buffer.from(key)));
  await app.instance.close();
  app = undefined;

  remote.groupOpen = true;
  remote.allowAdd = true;
  app = await launch(renamed);
  if (installedClient) {
    const savedClient = await app.page.evaluate(()=>window.desktop.findXinlanClient());
    assert.equal(savedClient.path.toLowerCase(),installedClient.toLowerCase());
  }
  await app.page.getByRole('button',{name:'导入记录',exact:true}).click();
  const batch = app.page.getByRole('row').filter({hasText:filename});
  await batch.getByRole('cell').filter({hasText:'已核对 0/2'}).waitFor();
  const id = (await app.page.evaluate(async()=> (await window.desktop.snapshot('GB')).imports))[0].id;
  const beforeWrongCountry = await app.instance.evaluate(()=>globalThis.mailFixture.requests.length);
  assert.match(await app.page.evaluate(importId => window.desktop.resumeXinlanBatch('FR',importId),id),/没有需要继续同步/);
  assert.equal(await app.instance.evaluate(()=>globalThis.mailFixture.requests.length),beforeWrongCountry);
  await batch.getByRole('button',{name:'继续同步',exact:true}).click();
  await app.page.getByRole('status').filter({hasText:'心蓝读回 2/2 个账号，分组核对 2/2 个'}).waitFor({timeout:15000});
  await batch.getByText('已核对 2/2',{exact:true}).waitFor();
  assert.equal(await batch.getByRole('button',{name:'继续同步',exact:true}).count(),0);
  await app.page.screenshot({path:path.join(data,'xinlan-batch-readback.png')});
  await app.page.getByRole('button',{name:'邮箱账号',exact:true}).click();
  for (const email of [first,second]) {
    const row = app.page.getByRole('row').filter({hasText:email});
    await row.getByText('已核对',{exact:true}).waitFor();
    await row.getByText(filename,{exact:true}).waitFor();
  }
  remote = await app.instance.evaluate(() => globalThis.mailFixture);
  assert.deepEqual(remote.rows[first].groups,[2,7]);
  assert.deepEqual(remote.rows[second].groups,[7]);
  assert.deepEqual(remote.requests.filter(r=>r.action==='accountSet' && r.hasPassword).map(r=>r.email),[second,second]);
  const before = remote.requests.length;
  await app.page.getByRole('button',{name:'导入账号',exact:true}).click();
  await app.page.getByRole('status').getByText('新增 0 个账号，跳过 2 条重复记录。',{exact:true}).waitFor();
  assert.equal(await app.instance.evaluate(() => globalThis.mailFixture.requests.length),before);

  const db = new DatabaseSync(path.join(data,'business.sqlite3'),{readOnly:true});
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM imports').get().n,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM accounts').get().n,2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM xinlan_receipts WHERE inventory_confirmed=1 AND group_name=?').get(group).n,2);
  } finally { db.close(); }
  await app.page.screenshot({path:path.join(data,'xinlan-readback.png')});
  console.log('Verified authorization, inactive client detection, partial inventory, archived-batch resume after restart, country isolation, original groups and a no-op duplicate import.');
} catch (error) {
  if (app?.page && !app.page.isClosed()) {
    await app.page.screenshot({path:path.join(data,'xinlan-failure.png')}).catch(()=>{});
    console.error('Isolated fixture feedback:', await app.page.getByRole('status').allTextContents());
  }
  throw error;
} finally {
  await app?.instance.close();
}
