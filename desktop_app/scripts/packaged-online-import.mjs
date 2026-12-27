import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';

const {
  AUTOVINTED_PACKAGED_EXE: executablePath,
  AUTOVINTED_OPERATOR_PASSWORD_FILE: passwordFile,
  AUTOVINTED_ONLINE_EVIDENCE_DIR: evidence,
  AUTOVINTED_ONLINE_IMPORT_FILE: fixture,
  AUTOVINTED_ONLINE_IMPORT_PROFILE: profile,
} = process.env;
assert.ok(executablePath && passwordFile && evidence && fixture && profile, 'Configure the packaged executable, operator password file, evidence directory, test mailbox file and isolated profile.');
const password = (await readFile(passwordFile, 'utf8')).trim();
const source = await readFile(fixture);
const filename = path.basename(fixture);
const addresses = source.toString('utf8').trim().split(/\r?\n/).map(line => line.split('----', 1)[0].trim().toLowerCase());
assert.equal(new Set(addresses).size, addresses.length, 'Use a fresh three-column TXT fixture with unique test addresses.');
await mkdir(evidence, { recursive: true });
const count = addresses.length;

async function launch() {
  const env = { ...process.env };
  for (const key of ['VITE_DEV_SERVER_URL', 'AUTOVINTED_ONLINE_API_URL', 'AUTOVINTED_XINLAN_UI_PYTHON',
    'AUTOVINTED_PYTHON_RUNTIME', 'AUTOVINTED_XINLAN_EXE', 'BITBROWSER_EXE', 'VINTED_XINLAN_UI_RECEIPT_DIR',
    'PSExecutionPolicyPreference']) delete env[key];
  env.AUTOVINTED_ACCEPTANCE_MODE = '1';
  const app = await electron.launch({ executablePath, env, args: ['--user-data-dir=' + profile] });
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: '连接线上数据' }).waitFor();
    await page.getByRole('textbox', { name: '账号' }).fill('operator');
    await page.getByLabel('密码').fill(password);
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('邮箱账号', { exact: true }).click();
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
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

async function upload(page, name) {
  const button = page.getByRole('button', { name: '导入 TXT', exact: true });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await picker.setFiles({ name, mimeType: 'text/plain', buffer: source });
  await expect(page.locator('.message-filename')).toHaveText(name);
  await expect(button).toBeEnabled({ timeout: 220_000 });
  return page.locator('.message-summary');
}

let instance = await launch();
let imported;
let receiptNames;
const renamed = filename.replace(/\.txt$/i, '-renamed.txt');
assert.notEqual(renamed, filename, 'The import fixture must have a .txt extension.');
try {
  const { page } = instance;
  assert.deepEqual(await readBack(page, [filename, renamed]), { imports: [], accounts: [] });
  const summary = await upload(page, filename);
  await expect(summary).toContainText(`心蓝已核实 ${count} 个，分组已核实 ${count} 个。桌面分组已核对 ${count} 个。`);
  imported = await readBack(page, [filename, renamed]);
  assert.equal(imported.imports.length, 1);
  assert.equal(Number(imported.imports[0].email_count), count);
  assert.equal(imported.accounts.length, count);
  assert.ok(imported.accounts.every(account => account.xinlan_imported && account.import_id === imported.imports[0].id));
  receiptNames = (await readdir(path.join(profile, 'xinlan-settings-receipts'))).sort();
  assert.ok(receiptNames.length >= 2, 'Expected live settings and desktop group receipts.');
  await page.screenshot({ path: path.join(evidence, 'complete-import.png') });
} catch (error) {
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
  const disabled = await instance.page.evaluate(async ids => {
    for (const id of ids) await window.desktop.setEmailEnabled(Number(id), false, 'GB');
    const { emails } = await window.desktop.listEmailAccounts('GB');
    return ids.every(id => emails.some(row => row.id === id && row.enabled === false));
  }, imported.accounts.map(account => account.id));
  assert.ok(disabled, 'The test accounts must stay out of the registration queue.');
  const result = { version: await instance.app.evaluate(({ app }) => app.getVersion()), ...imported, restartRetained: true, duplicatesSkipped: [filename, renamed] };
  await writeFile(path.join(evidence, 'online-import.json'), JSON.stringify(result, null, 2));
  console.log(`PASS online import: ${count} accounts, one batch, restart retained and both duplicate imports skipped.`);
} finally {
  await instance.app.close();
}
