import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import { hashPassword } from '../../online_service/src/security.mjs';

// Real certificate-verified HTTPS to an isolated service/cluster, with synthetic
// mailboxes. Only the unique temporary Nginx prefix is added and removed.
const appPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(appPath);
const directory = await mkdtemp('D:/CodexData/CodexDownloads/shared-import-https-acceptance-');
const screenshots = path.join(directory, 'fixture-screenshots');
await mkdir(screenshots);
const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
const databaseName = 'shared_import_https_' + suffix;
const template = process.env.AUTOVINTED_IMPORT_QA_TEMPLATE ?? 'shared_import_fixture_ae2e96c98ced';
const authRole = 'qa_import_auth_' + suffix;
const businessRole = 'qa_import_business_' + suffix;
const port = Number(process.env.AUTOVINTED_IMPORT_QA_SERVICE_PORT ?? 17890);
const connection = { host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 45679), user: 'autovinted' };
const admin = new pg.Pool({ ...connection, database: 'postgres' });
const verifier = new pg.Pool({ ...connection, database: databaseName });
const remoteRoot = '/var/tmp/autovinted-shared-import-qa-20261229/https-' + suffix;
const unit = 'autovinted-import-qa-' + suffix;
const prefix = '/qa-import-' + suffix + '/';
const endpoint = 'https://43.139.54.101' + prefix;
const password = randomBytes(32).toString('base64url');
const username = 'qa-import-' + suffix;
const auth = hashPassword(password);
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const shQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const remote = (command, input) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'company-vps', command],
  { input, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 });
const remotePython = script => remote('python3 -c ' + shQuote(script));
const config = '/etc/nginx/conf.d/autovinted.conf';
const marker = '# TEMPORARY ISOLATED IMPORT ACCEPTANCE ' + suffix;
const location = `    ${marker}\n    location ^~ ${prefix} {\n        client_max_body_size 16m;\n        proxy_pass http://127.0.0.1:${port}/api/v1/;\n        proxy_http_version 1.1;\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-Proto https;\n        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header Connection "";\n        proxy_read_timeout 90s;\n        add_header Cache-Control "no-store" always;\n    }\n    # END ${marker}\n`;
let routeInstalled = false;
let serviceInstalled = false;
let app;
let page;
let originalConfigHash;
const events = [];
const waitForHttpStatus = async (url, expected) => {
  let status;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(url, { headers: { connection: 'close' }, cache: 'no-store' });
    status = response.status;
    await response.text();
    if (status === expected) return status;
    await delay(250);
  }
  throw new Error(`Expected HTTP ${expected} after Nginx reload; received ${status}`);
};
const evidence = async (action, data, screenshot = false) => {
  const image = screenshot && page ? path.join(screenshots, `${String(events.length + 1).padStart(2, '0')}.png`) : undefined;
  if (image) await page.screenshot({ path: image, fullPage: true });
  const event = { action, ...data, screenshot: image, evidenceKind: 'real HTTPS transport; synthetic accounts in isolated database',
    endpoint, database: databaseName, sourceRevision: revision + ' + working tree' };
  events.push(event);
  console.log('EVIDENCE ' + JSON.stringify(event));
};
const originalHealth = await fetch('https://43.139.54.101/api/v1/health');
assert.equal(originalHealth.status, 200);
let success = false;
try {
  assert.match(template, /^shared_import_fixture_[a-f0-9]+$/);
  assert.match(databaseName, /^shared_import_https_[a-f0-9]+$/);
  await admin.query('CREATE DATABASE ' + databaseName + ' TEMPLATE ' + template);
  await verifier.query(await readFile(path.join(root, 'online_service/schema.sql'), 'utf8'));
  await admin.query('CREATE ROLE ' + authRole + ' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
  await admin.query('CREATE ROLE ' + businessRole + ' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
  await verifier.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await verifier.query(`GRANT CONNECT ON DATABASE ${databaseName} TO ${authRole},${businessRole}`);
  await verifier.query(`GRANT USAGE ON SCHEMA public TO ${authRole},${businessRole}`);
  const tables = (await verifier.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows;
  for (const { tablename } of tables) {
    assert.match(tablename, /^[a-z0-9_]+$/);
    const isAuth = tablename.startsWith('online_auth_');
    await verifier.query(`REVOKE ALL ON TABLE public.${tablename} FROM PUBLIC,${isAuth ? businessRole : authRole}`);
    await verifier.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.${tablename} TO ${isAuth ? authRole : businessRole}`);
  }
  for (const { sequencename } of (await verifier.query("SELECT sequencename FROM pg_sequences WHERE schemaname='public'")).rows) {
    assert.match(sequencename, /^[a-z0-9_]+$/);
    await verifier.query(`GRANT USAGE,SELECT ON SEQUENCE public.${sequencename} TO ${businessRole}`);
  }
  await verifier.query('INSERT INTO online_auth_users(id,username,password_salt,password_hash) VALUES($1,$2,$3,$4)',
    [randomUUID(), username, auth.salt, auth.hash]);
  await evidence('Isolated database and restricted roles prepared', { template, authRole, businessRole, sharedXinlanKeyConfigured: false });

  remote('install -d -m 700 ' + shQuote(remoteRoot));
  const archive = path.join(directory, 'service-source.tar');
  execFileSync('tar', ['-cf', archive, '-C', path.join(root, 'online_service'), 'src']);
  execFileSync('scp', ['-q', archive, 'company-vps:' + remoteRoot + '/service-source.tar'], { timeout: 30_000 });
  remote(`tar -xf ${shQuote(remoteRoot + '/service-source.tar')} -C ${shQuote(remoteRoot)}`);
  remote(`ln -s /opt/autovinted-online/node_modules ${shQuote(remoteRoot + '/node_modules')}`);
  remote(`systemd-run --quiet --unit=${unit} --property=WorkingDirectory=${remoteRoot} /usr/bin/env ` +
    `ONLINE_AUTH_DATABASE_URL=postgresql://${authRole}@127.0.0.1:17889/${databaseName} ` +
    `ONLINE_BUSINESS_DATABASE_URL=postgresql://${businessRole}@127.0.0.1:17889/${databaseName} ` +
    `ONLINE_SERVICE_PORT=${port} /usr/bin/node ${remoteRoot}/src/index.mjs`);
  serviceInstalled = true;
  const loopback = JSON.parse(remote(`curl --fail --silent --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:${port}/api/v1/health`));
  assert.equal(loopback.status, 'ok');
  originalConfigHash = remotePython(`from pathlib import Path\nimport hashlib\np=Path(${JSON.stringify(config)})\ns=p.read_text()\nassert s.count('    location ^~ /api/v1/ {')==1\nassert ${JSON.stringify(marker)} not in s\nPath(${JSON.stringify(remoteRoot + '/nginx-before.conf')}).write_text(s)\nprint(hashlib.sha256(s.encode()).hexdigest())`).trim();
  remotePython(`from pathlib import Path\np=Path(${JSON.stringify(config)})\ns=p.read_text()\nanchor='    location ^~ /api/v1/ {'\nassert s.count(anchor)==1\np.write_text(s.replace(anchor,${JSON.stringify(location)}+anchor,1))`);
  routeInstalled = true;
  remote('nginx -t');
  remote('systemctl reload nginx');
  await waitForHttpStatus(endpoint + 'health', 200);
  const tlsHealth = await fetch(endpoint + 'health', { headers: { connection: 'close' } });
  assert.equal(tlsHealth.status, 200);
  assert.deepEqual(await tlsHealth.json(), { status: 'ok' });
  await evidence('Real TLS route reaches only the isolated service', { tlsCertificateVerified: true, port: 443,
    loopbackServicePort: port, originalApiStatus: (await fetch('https://43.139.54.101/api/v1/health')).status });

  const nativeCalls = path.join(directory, 'xinlan-native.jsonl');
  const networkCalls = path.join(directory, 'xinlan-network.jsonl');
  const transportCalls = path.join(directory, 'transport.jsonl');
  const entry = path.join(directory, 'entry.cjs');
  await writeFile(entry, `
    const fs=require('node:fs'),cp=require('node:child_process');
    const fetchReal=global.fetch;
    global.fetch=async (...args)=>{
      const url=new URL(typeof args[0]==='string'?args[0]:args[0].url);
      if (url.hostname.endsWith('bhdata.com') || url.pathname.includes('/xinlan/')) {
        fs.appendFileSync(${JSON.stringify(networkCalls)},JSON.stringify({host:url.hostname,path:url.pathname})+'\\n');
        throw new Error('BHMailer is intentionally unavailable during isolated import acceptance');
      }
      const response=await fetchReal(...args);
      if (url.href.startsWith(${JSON.stringify(endpoint)})) fs.appendFileSync(${JSON.stringify(transportCalls)},JSON.stringify({path:url.pathname,method:args[1]?.method??'GET',status:response.status})+'\\n');
      return response;
    };
    const observe=(args,options)=>{
      const command=JSON.parse(options?.env?.AUTOVINTED_NATIVE_COMMAND??'{}');
      if (/xinlan/i.test(command.script??'') || /xinlan_credentials\\.py/i.test((args??[]).join(' '))) fs.appendFileSync(${JSON.stringify(nativeCalls)},'{"unexpected":true}\\n');
    };
    const execReal=cp.execFile,execSyncReal=cp.execFileSync,custom=require('node:util').promisify.custom;
    cp.execFile=function(file,args,options,...rest){observe(args,options);return execReal.call(this,file,args,options,...rest)};
    cp.execFile[custom]=async function(file,args,options,...rest){observe(args,options);return execReal[custom].call(this,file,args,options,...rest)};
    cp.execFileSync=function(file,args,options,...rest){observe(args,options);return execSyncReal.call(this,file,args,options,...rest)};
    require('node:module').syncBuiltinESMExports();
    require('electron').app.setAppPath(${JSON.stringify(appPath)});
    import(${JSON.stringify(pathToFileURL(path.join(appPath, 'dist-electron/main.js')).href)});
  `);
  const readLines = async file => {
    try { return (await readFile(file, 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
  const launch = async () => {
    const env = { ...process.env, AUTOVINTED_ONLINE_API_URL: endpoint.replace(/\/$/, ''), AUTOVINTED_ACCEPTANCE_MODE: '1',
      VITE_DEV_SERVER_URL: '', XINLAN_BHMAILER_UID: '', XINLAN_BHMAILER_SIGN: '', VINTED_BHMAILER_UID: '',
      VINTED_BHMAILER_SIGN: '', XINLAN_BHMAILER_CREDENTIALS: path.join(directory, 'absent-credentials.json') };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.VINTED_DESKTOP_DATABASE;
    delete env.VINTED_DESKTOP_DB_PORT;
    app = await electron.launch({ executablePath: electronPath,
      args: ['--user-data-dir=' + path.join(directory, 'profile'), entry], env, cwd: appPath, timeout: 30_000 });
    page = await app.firstWindow();
    await page.getByRole('heading', { name: '连接线上数据' }).waitFor();
    await expect(page.getByRole('textbox', { name: '账号', exact: true })).toBeEnabled();
    if (await page.getByRole('checkbox', { name: '记住账号密码', exact: true }).isChecked()) await page.getByRole('checkbox', { name: '记住账号密码', exact: true }).uncheck();
    await page.getByRole('textbox', { name: '账号', exact: true }).fill(username);
    await page.getByRole('textbox', { name: '密码', exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByLabel('邮箱账号', { exact: true }).waitFor({ timeout: 30_000 });
    await page.getByLabel('邮箱账号', { exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.desktop.onlineStatus()), { required: true, authenticated: true });
  };
  await launch();
  await evidence('Electron authenticated exclusively through HTTPS', { localDatabaseSelected: false, rememberedPassword: false }, true);
  const filename = 'https-' + suffix + '.txt';
  const mailbox = 'https-' + suffix + '@example.invalid';
  const input = mailbox + '----fixture-password----fixture-key\r\n' + mailbox.toUpperCase() + '----fixture-password----fixture-key\r\n';
  const before = Number((await verifier.query("SELECT count(*) AS n FROM email_accounts WHERE country_code='GB'")).rows[0].n);
  const upload = async name => {
    const selector = page.getByRole('button', { name: '导入 TXT', exact: true });
    await expect(selector).toBeEnabled();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), selector.click()]);
    await picker.setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(input) });
    await expect(page.locator('.message-summary').first()).toContainText('跳过', { timeout: 30_000 });
    await expect(selector).toBeEnabled();
  };
  await upload(filename);
  await expect(page.locator('.message-summary').first()).toContainText('线上保存并读回完成');
  await expect(page.getByRole('cell', { name: mailbox, exact: true })).toBeVisible();
  const stored = (await verifier.query(`SELECT i.id,i.email_count,i.source_contents,a.email,a.fields
    FROM email_imports i JOIN email_accounts a ON (a.country_code,a.import_id)=(i.country_code,i.id)
    WHERE i.country_code='GB' AND i.filename=$1`, [filename])).rows;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].email_count, 1);
  assert.ok(stored[0].source_contents.equals(Buffer.from(input)));
  assert.equal(stored[0].email, mailbox);
  assert.equal(stored[0].fields.shop_email.value, mailbox);
  const sourceHash = createHash('sha256').update(stored[0].source_contents).digest('hex');
  await evidence('File picker saved and read back BYTEA over HTTPS', { country: 'GB', imported: 1, skipped: 1,
    sourceByteLength: Buffer.byteLength(input), sourceSha256: sourceHash, mailbox, importId: stored[0].id }, true);
  await upload('renamed-' + filename);
  await expect(page.locator('.message-summary').first()).toContainText('原批次 #' + stored[0].id + ' 已存在');
  assert.equal(Number((await verifier.query("SELECT count(*) AS n FROM email_accounts WHERE country_code='GB'")).rows[0].n), before + 1);
  await evidence('Renamed HTTPS import reused the same stored bytes', { country: 'GB', importId: stored[0].id, additionalAccounts: 0 }, true);

  await app.close();
  app = undefined;
  await launch();
  await expect(page.getByRole('cell', { name: mailbox, exact: true })).toBeVisible();
  const restarted = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
  assert.equal(restarted.emails.filter(item => item.email === mailbox).length, 1);
  assert.ok((await verifier.query('SELECT source_contents FROM email_imports WHERE id=$1', [stored[0].id])).rows[0].source_contents.equals(Buffer.from(input)));
  const traffic = await readLines(transportCalls);
  assert.ok(traffic.filter(item => item.path === prefix + 'sessions' && item.status === 200).length >= 2);
  assert.ok(traffic.some(item => item.path === prefix + 'sql/query' && item.status === 200));
  assert.equal((await readLines(networkCalls)).length, 0);
  assert.equal((await readLines(nativeCalls)).length, 0);
  await evidence('Restart and fresh HTTPS login retained the account and original file', { mailbox, loginCount: traffic.filter(item => item.path === prefix + 'sessions').length,
    successfulSqlCalls: traffic.filter(item => item.path === prefix + 'sql/query' && item.status === 200).length,
    xinlanHttpAttempts: 0, xinlanNativeOperations: 0 }, true);
  success = true;
} catch (error) {
  await evidence('HTTPS import acceptance failed', { error: String(error) }, Boolean(page)).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  const cleanup = {};
  const cleanupErrors = [];
  if (routeInstalled) {
    try {
      cleanup.nginxConfigSha256 = remotePython(`from pathlib import Path\nimport hashlib\np=Path(${JSON.stringify(config)})\ns=p.read_text()\nblock=${JSON.stringify(location)}\nassert s.count(block)==1\ns=s.replace(block,'',1)\np.write_text(s)\nprint(hashlib.sha256(s.encode()).hexdigest())`).trim();
      remote('nginx -t');
      remote('systemctl reload nginx');
      cleanup.originalConfigRestored = cleanup.nginxConfigSha256 === originalConfigHash;
      assert.ok(cleanup.originalConfigRestored);
      cleanup.temporaryRouteStatus = await waitForHttpStatus(endpoint + 'health', 404);
    } catch (error) { cleanupErrors.push(String(error)); }
  }
  if (serviceInstalled) {
    try {
      remote('systemctl stop ' + unit);
      cleanup.serviceInactive = remote('systemctl is-active ' + unit + ' || true').trim();
    } catch (error) { cleanupErrors.push(String(error)); }
  }
  cleanup.originalApiStatus = (await fetch('https://43.139.54.101/api/v1/health')).status;
  if (cleanup.originalApiStatus !== 200) cleanupErrors.push('Original API health is not 200');
  await verifier.query('UPDATE online_auth_users SET disabled=true WHERE username=$1', [username]).catch(() => {});
  await evidence('Temporary route removed and original HTTPS API verified', cleanup);
  await writeFile(path.join(directory, 'result.json'), JSON.stringify({ status: success && !cleanupErrors.length ? 'passed' : 'failed', database: databaseName,
    endpoint, directory, events, cleanup }, null, 2));
  await verifier.end();
  await admin.end();
  assert.deepEqual(cleanupErrors, []);
}
console.log('PASS ' + JSON.stringify({ directory, database: databaseName, scenarios: events.length }));
