import { _electron as electron } from 'playwright';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const executablePath = process.env.AUTOVINTED_PACKAGED_EXE;
const passwordFile = process.env.AUTOVINTED_OPERATOR_PASSWORD_FILE;
const evidenceDirectory = process.env.AUTOVINTED_ONLINE_EVIDENCE_DIR;
const expectedRefreshCount = process.env.AUTOVINTED_ONLINE_EXPECTED_REFRESH_COUNT;
const expectedAccounts = Number(process.env.AUTOVINTED_ONLINE_EXPECTED_ACCOUNTS ?? 88);
const expectedImports = Number(process.env.AUTOVINTED_ONLINE_EXPECTED_IMPORTS ?? 15);
const expectedRegisteredIds = (process.env.AUTOVINTED_ONLINE_EXPECTED_REGISTERED_IDS ?? '').split(',').filter(Boolean);
if (!executablePath || !passwordFile) throw new Error('Set AUTOVINTED_PACKAGED_EXE and AUTOVINTED_OPERATOR_PASSWORD_FILE');
const password = (await readFile(passwordFile, 'utf8')).trim();
let expectedPairs;

async function launchAndRead(save) {
  const app = await electron.launch({ executablePath, env: { ...process.env, VITE_DEV_SERVER_URL: '', AUTOVINTED_ACCEPTANCE_MODE: '1' } });
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: '连接线上数据' }).waitFor({ timeout: 20000 });
    await page.getByRole('textbox', { name: '账号' }).fill('operator');
    await page.getByLabel(/^密码/).fill(password);
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('邮箱账号', { exact: true }).waitFor({ timeout: 20000 });
    const accounts = await page.evaluate(() => window.desktop.listEmailAccounts('GB'));
    if (accounts.emails.length !== expectedAccounts || accounts.imports.length !== expectedImports) {
      throw new Error(`Online account read-back mismatch: ${accounts.emails.length}/${accounts.imports.length}`);
    }
    for (const id of expectedRegisteredIds) {
      const row = accounts.emails.find(account => String(account.id) === id);
      if (row?.fields?.shop_status?.value !== '已申诉' || row?.fields?.registration_confirmed?.value !== 'true') {
        throw new Error(`Online registration read-back mismatch for account ${id}`);
      }
    }
    const pairs = await page.evaluate(() => window.desktop.getNetworkPairs('GB'));
    if (expectedRefreshCount !== undefined) {
      const availability = await page.evaluate(() => window.desktop.getNetworkAvailability('GB'));
      const refreshCount = availability.refreshPairs.filter(pair => pair.refresh?.finishedAt).length;
      if (availability.refreshResultsUnavailable || refreshCount !== Number(expectedRefreshCount)) {
        throw new Error(`Online refresh history read-back mismatch: ${refreshCount}/${expectedRefreshCount}`);
      }
    }
    if (save) {
      await page.evaluate(value => window.desktop.setNetworkPairs(value, 'GB'), pairs);
      expectedPairs = pairs;
      if (evidenceDirectory) {
        await mkdir(evidenceDirectory, { recursive: true });
        await page.getByLabel('邮箱账号', { exact: true }).click();
        await page.screenshot({ path: path.join(evidenceDirectory, 'packaged-online-account-list.png') });
      }
    } else if (JSON.stringify(pairs) !== JSON.stringify(expectedPairs)) {
      throw new Error('Online configuration was not retained after client restart');
    }
    return { accounts: accounts.emails.length, imports: accounts.imports.length, pairs: pairs.length };
  } finally { await app.close(); }
}

const first = await launchAndRead(true);
const second = await launchAndRead(false);
process.stdout.write(`packaged online login/read/write/restart passed: accounts=${second.accounts} imports=${second.imports} network_pairs=${second.pairs}\n`);
