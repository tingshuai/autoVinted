import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import pg from 'pg';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

const email = process.env.AUTOVINTED_XINLAN_TEST_MAILBOX;
assert.ok(email && process.env.AUTOVINTED_XINLAN_EXE, 'Select the authorized test mailbox and dedicated BHMailer client');
const absent = 'absent-inventory@example.invalid';
const a = '心蓝导入验收-A.txt';
const b = '心蓝导入验收-B.csv';
const profile = await mkdtemp('D:/CodexData/CodexDownloads/xinlan-inventory-test-');
const dbName = 'autovinted_xinlan_acceptance_' + process.pid;
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329),
  user: 'autovinted', database: 'autovinted' });
const groups = [];
const bit = createServer(async (req,res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  let data = { totalNum: groups.length, list: groups };
  if (req.url === '/group/add') {
    data = { id: String(groups.length + 1), groupName: JSON.parse(body).groupName };
    groups.push(data);
  } else if (req.url !== '/group/list') {
    res.writeHead(404).end();
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ success:true, data }));
});
await db.connect();
await db.query('CREATE DATABASE ' + dbName);
let app;
try {
  bit.listen(0, '127.0.0.1');
  await once(bit, 'listening');
  app = await electron.launch({ executablePath:electronPath, args:['--user-data-dir='+profile,'.'],
    env:{...process.env,VINTED_DESKTOP_DATABASE:dbName,VITE_DEV_SERVER_URL:'',BITBROWSER_API_URL:'http://127.0.0.1:'+bit.address().port} });
  const page = await app.firstWindow();
  await page.getByLabel('邮箱账号',{exact:true}).click();
  const source = Buffer.from([email, email.toUpperCase(), absent].join('\r\n'));
  for (const [index,filename] of [a,a,b].entries()) {
    await page.locator('input[type=file]').setInputFiles({name:filename,mimeType:'text/plain',buffer:source});
    const expected = index + 1;
    const notice = page.getByText(/^已存档 2 个邮箱/);
    await notice.waitFor({timeout:90000});
    const message = await notice.innerText();
    assert.ok(message.includes('心蓝目标组核实 1 个'),message);
    const state = await page.evaluate(async () => {
      const {emails,imports}=await window.desktop.listEmailAccounts('GB');
      return {imports:imports.map(i=>i.filename),verified:emails.filter(r=>r.xinlan_imported).map(r=>r.filename),
        falsePositives:emails.filter(r=>r.email.endsWith('@example.invalid') && r.xinlan_imported).length,rows:emails.length};
    });
    assert.equal(state.rows,expected*2);
    assert.equal(state.falsePositives,0);
    assert.deepEqual(state.verified.sort(),[a,a,b].slice(0,expected).sort());
    await page.getByText('已导入',{exact:true}).first().waitFor();
    await notice.waitFor({state:'hidden',timeout:10000});
  }
  assert.equal(await page.evaluate(()=>typeof window.desktop.recordXinlanImport),'undefined');
  console.log('PASS three real file uploads; same file twice, same mailbox across two groups, absent mailbox stayed unverified');
} finally {
  if (app) await app.close();
  bit.closeAllConnections();
  bit.close();
  await db.query('DROP DATABASE '+dbName+' WITH (FORCE)');
  await db.end();
}
