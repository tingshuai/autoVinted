import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import pg from 'pg';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

const evidenceDir = 'D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-goal';
await mkdir(evidenceDir, { recursive: true });
const filename = '订单号2026122311395881628182885381_个数100.txt';
const source = await readFile(`${evidenceDir}/${filename}`);

const profile = await mkdtemp('D:/CodexData/CodexDownloads/xinlan-goal-import-');
const dbName = 'autovinted_xinlan_goal_' + process.pid;
const admin = new pg.Client({
  host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329),
  user: 'autovinted', database: 'autovinted',
});
const groups = [];
const bit = createServer(async (req, res) => {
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
  res.end(JSON.stringify({ success: true, data }));
});
await admin.connect();
await admin.query('CREATE DATABASE ' + dbName);
let app;
try {
  bit.listen(0, '127.0.0.1');
  await once(bit, 'listening');
  app = await electron.launch({
    executablePath: electronPath,
    args: ['--user-data-dir=' + profile, '.'],
    env: {
      ...process.env,
      VINTED_DESKTOP_DATABASE: dbName,
      VITE_DEV_SERVER_URL: '',
      BITBROWSER_API_URL: 'http://127.0.0.1:' + bit.address().port,
    },
  });
  const page = await app.firstWindow();
  await page.getByLabel('邮箱账号', { exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: filename, mimeType: 'text/plain', buffer: source,
  });
  const notice = page.getByText(/^已存档 2 个邮箱/);
  await notice.waitFor({ timeout: 120000 });
  const message = await notice.innerText();
  const state = await page.evaluate(async () => {
    const { emails, imports } = await window.desktop.listEmailAccounts('GB');
    return {
      imports: imports.map(row => row.filename),
      rows: emails.map(row => ({
        email: row.email,
        xinlan_imported: row.xinlan_imported,
        filename: row.filename,
      })),
    };
  });
  const evidence = { message, state, groups };
  await writeFile(`${evidenceDir}/import-acceptance.json`, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
  assert.match(message, /已存档 2 个邮箱/);
  assert.equal(state.rows.length, 2);
  assert.ok(state.rows.every(row => row.filename === filename));
  const imported = state.rows.filter(row => row.xinlan_imported);
  assert.ok(imported.length >= 1, 'at least the first mailbox must show 已导入 after sync');
  assert.equal(imported.length, 2, 'both credentialed mailboxes should be verified in Xinlan');
  await page.getByText('已导入', { exact: true }).first().waitFor();
  console.log('PASS goal import: two credentialed mailboxes archived and verified in the Xinlan account inventory');
} finally {
  if (app) await app.close();
  bit.closeAllConnections();
  bit.close();
  await admin.query('DROP DATABASE ' + dbName + ' WITH (FORCE)');
  await admin.end();
}
