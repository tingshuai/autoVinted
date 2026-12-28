import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';

const {
  AUTOVINTED_PACKAGED_EXE: executablePath,
  AUTOVINTED_OPERATOR_PASSWORD_FILE: passwordFile,
  AUTOVINTED_OPERATOR_PASSWORD_STDIN: passwordFromStdin,
  AUTOVINTED_ONLINE_EVIDENCE_DIR: evidence,
  AUTOVINTED_ONLINE_IMPORT_FILE: fixture,
  AUTOVINTED_ONLINE_IMPORT_PROFILE: profile,
  AUTOVINTED_ONLINE_CONNECT_XINLAN: connectXinlan,
  AUTOVINTED_ONLINE_EXPECT_MS_HELPER_BEFORE: msHelperBefore,
  AUTOVINTED_ONLINE_SECOND_IMPORT_FILE: secondFixture,
} = process.env;
assert.ok(executablePath && (passwordFromStdin || passwordFile) && evidence && fixture && profile, 'Configure the packaged executable, operator password input, evidence directory, test mailbox file and isolated profile.');
let password;
if (passwordFromStdin) {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  password = input.trim();
} else {
  password = (await readFile(passwordFile, 'utf8')).trim();
}
assert.ok(password, 'The authorized operator password input is empty.');
const source = await readFile(fixture);
const filename = path.basename(fixture);
const addresses = source.toString('utf8').trim().split(/\r?\n/).map(line => line.split('----', 1)[0].trim().toLowerCase());
assert.equal(new Set(addresses).size, addresses.length, 'Use a fresh three-column TXT fixture with unique test addresses.');
await mkdir(evidence, { recursive: true });
const count = addresses.length;
assert.ok(!connectXinlan || secondFixture, 'Provide a second fresh TXT to verify saved Xinlan credentials after restart.');

async function launch() {
  const env = { ...process.env };
  for (const key of ['VITE_DEV_SERVER_URL', 'AUTOVINTED_ONLINE_API_URL', 'AUTOVINTED_XINLAN_UI_PYTHON',
    'AUTOVINTED_PYTHON_RUNTIME', 'AUTOVINTED_XINLAN_EXE', 'BITBROWSER_EXE', 'VINTED_XINLAN_UI_RECEIPT_DIR',
    'PSExecutionPolicyPreference']) delete env[key];
  if (connectXinlan) {
    for (const key of ['XINLAN_BHMAILER_UID', 'XINLAN_BHMAILER_SIGN', 'XINLAN_BHMAILER_BASE', 'XINLAN_BHMAILER_CREDENTIALS',
      'VINTED_BHMAILER_UID', 'VINTED_BHMAILER_SIGN', 'VINTED_BHMAILER_BASE_URL']) delete env[key];
  }
  env.AUTOVINTED_ACCEPTANCE_MODE = '1';
  const app = await electron.launch({ executablePath, env, args: ['--user-data-dir=' + profile] });
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: '连接线上数据' }).waitFor();
    await page.getByRole('textbox', { name: '账号' }).fill('operator');
    await page.getByLabel(/^密码/).fill(password);
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('邮箱账号', { exact: true }).click();
    return { app, page };
  } catch {
    await app.close();
    throw new Error('候选包未能登录线上数据并打开邮箱列表。');
  }
}

function readBack(page, names) {
  return page.evaluate(async ({ names, addresses }) => {
    const { emails, imports } = await window.desktop.listEmailAccounts('GB');
    return {
      imports: imports.filter(batch => names.includes(batch.filename)).map(({ id, filename, email_count }) => ({ id, filename, email_count })),
      accounts: emails.filter(row => addresses.includes(row.email.trim().toLowerCase()))
        .map(({ id, import_id, filename, xinlan_imported }) => ({ id, import_id, filename, xinlan_imported })).sort((a, b) => a.id - b.id),
    };
  }, { names, addresses });
}

async function upload(page, name, { data = source, firstConnection = false } = {}) {
  const button = page.getByRole('button', { name: '导入 TXT', exact: true });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await picker.setFiles({ name, mimeType: 'text/plain', buffer: data });
  await expect(page.locator('.message-filename').first()).toHaveText(name);
  const connection = page.getByRole('dialog', { name: '连接心蓝' });
  if (firstConnection) {
    await expect(connection).toBeVisible();
    await expect(connection).toContainText(name);
    await page.screenshot({ path: path.join(evidence, 'first-xinlan-connection.png') });
    await connection.getByRole('button', { name: '连接心蓝', exact: true }).click();
    await expect(connection).toBeHidden();
  }
  await Promise.race([
    expect(button).toBeEnabled({ timeout: 220_000 }),
    connection.waitFor({ state: 'visible', timeout: 225_000 }).then(async () => {
      const reason = await connection.getByRole('status').textContent().catch(() => null);
      throw new Error(reason || '导入等待重新连接心蓝。');
    }),
  ]);
  await expect(connection).toBeHidden();
  return page.locator('.message-summary').first();
}

let instance = await launch();
let imported;
let receiptNames;
async function disableFixtureAccounts(page, testAddresses) {
  return page.evaluate(async expected => {
    const { emails } = await window.desktop.listEmailAccounts('GB');
    const rows = emails.filter(row => expected.includes(row.email.trim().toLowerCase()));
    for (const row of rows) if (row.enabled) await window.desktop.setEmailEnabled(Number(row.id), false, 'GB');
    const result = await window.desktop.listEmailAccounts('GB');
    return rows.every(row => result.emails.some(account => account.id === row.id && account.enabled === false));
  }, testAddresses);
}
const renamed = filename.replace(/\.txt$/i, '-renamed.txt');
assert.notEqual(renamed, filename, 'The import fixture must have a .txt extension.');
try {
  const { page } = instance;
  assert.deepEqual(await readBack(page, [filename, renamed]), { imports: [], accounts: [] });
  const summary = await upload(page, filename, { firstConnection: Boolean(connectXinlan) });
  assert.ok(await disableFixtureAccounts(page, addresses), 'The test accounts must stay out of the registration queue.');
  await expect(summary).toContainText(`心蓝已核实 ${count} 个，分组已核实 ${count} 个。桌面分组已核对 ${count} 个。`);
  imported = await readBack(page, [filename, renamed]);
  assert.equal(imported.imports.length, 1);
  assert.equal(Number(imported.imports[0].email_count), count);
  assert.equal(imported.accounts.length, count);
  assert.ok(imported.accounts.every(account => account.xinlan_imported && account.import_id === imported.imports[0].id));
  receiptNames = (await readdir(path.join(profile, 'xinlan-settings-receipts'))).sort();
  assert.ok(receiptNames.length >= 2, 'Expected live settings and desktop group receipts.');
  if (connectXinlan) {
    const receipts = await Promise.all(receiptNames.map(name => readFile(path.join(profile, 'xinlan-settings-receipts', name), 'utf8').then(JSON.parse)));
    const [connection, ...additional] = receipts.filter(receipt => receipt.credentialCaptured === true);
    assert.ok(connection && !additional.length, 'The first import must collect authorization only once.');
    assert.equal(connection.msHelperEnable?.after, 1, 'The MS mailbox helper must be checked before import.');
    assert.equal(connection.msHelperEnable.changed, connection.msHelperEnable.before === 0);
    if (msHelperBefore !== undefined) assert.equal(connection.msHelperEnable.before, Number(msHelperBefore));
  }
  await page.screenshot({ path: path.join(evidence, 'complete-import.png') });
} catch (error) {
  await disableFixtureAccounts(instance.page, addresses).catch(() => {});
  await instance.page.screenshot({ path: path.join(evidence, 'import-failure.png') }).catch(() => {});
  throw error;
} finally {
  await instance.app.close();
}

instance = await launch();
try {
  assert.deepEqual(await readBack(instance.page, [filename, renamed]), imported);
  for (const name of [filename, renamed]) {
    const summary = await upload(instance.page, name);
    await expect(summary).toContainText(`新增 0 个邮箱，跳过 ${count} 条重复记录，续同步 0 个邮箱。`);
    await expect(summary).toContainText(`原批次 #${imported.imports[0].id} 已存在。`);
    assert.deepEqual(await readBack(instance.page, [filename, renamed]), imported);
    assert.deepEqual((await readdir(path.join(profile, 'xinlan-settings-receipts'))).sort(), receiptNames);
  }
  await instance.page.screenshot({ path: path.join(evidence, 'duplicate-import.png') });
  let secondImport;
  if (secondFixture) {
    const secondSource = await readFile(secondFixture);
    const secondName = path.basename(secondFixture);
    const secondAddresses = secondSource.toString('utf8').trim().split(/\r?\n/).map(line => line.split('----', 1)[0].trim().toLowerCase());
    assert.equal(secondAddresses.filter(address => addresses.includes(address)).length, 0);
    const summary = await upload(instance.page, secondName, { data: secondSource });
    assert.ok(await disableFixtureAccounts(instance.page, secondAddresses), 'The restart test accounts must stay out of the registration queue.');
    await expect(summary).toContainText(`心蓝已核实 ${secondAddresses.length} 个，分组已核实 ${secondAddresses.length} 个。桌面分组已核对 ${secondAddresses.length} 个。`);
    secondImport = await instance.page.evaluate(async ({ secondName, secondAddresses }) => {
      const { emails, imports } = await window.desktop.listEmailAccounts('GB');
      const batch = imports.find(row => row.filename === secondName);
      return { batch: batch?.id, ids: emails.filter(row => row.import_id === batch?.id && row.xinlan_imported && secondAddresses.includes(row.email.trim().toLowerCase())).map(row => row.id) };
    }, { secondName, secondAddresses });
    assert.ok(secondImport.batch);
    assert.equal(secondImport.ids.length, secondAddresses.length);
    await instance.page.screenshot({ path: path.join(evidence, 'verified-saved-connection.png') });
  }
  const result = { version: await instance.app.evaluate(({ app }) => app.getVersion()), ...imported, restartRetained: true,
    duplicatesSkipped: [filename, renamed], firstConnection: Boolean(connectXinlan), savedConnection: secondImport };
  await writeFile(path.join(evidence, 'online-import.json'), JSON.stringify(result, null, 2));
  console.log(`PASS online import: ${count} accounts, one batch, restart retained and both duplicate imports skipped.`);
} finally {
  await instance.app.close();
}
