import { _electron as electron } from 'playwright';
import { readFile } from 'node:fs/promises';

const executablePath = process.env.AUTOVINTED_PACKAGED_EXE;
const passwordFile = process.env.AUTOVINTED_OPERATOR_PASSWORD_FILE;
if (!executablePath || !passwordFile) throw new Error('Set AUTOVINTED_PACKAGED_EXE and AUTOVINTED_OPERATOR_PASSWORD_FILE');
const password = (await readFile(passwordFile, 'utf8')).trim();
const app = await electron.launch({ executablePath, env: {
  ...process.env,
  VITE_DEV_SERVER_URL: '',
  AUTOVINTED_ACCEPTANCE_MODE: '1',
  AUTOVINTED_ONLINE_API_URL: 'https://127.0.0.1:1/api/v1',
} });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '连接线上数据' }).waitFor();
  await page.getByRole('textbox', { name: '账号' }).fill('operator');
  await page.getByLabel(/^密码/).fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await page.getByText(/fetch failed|连接超时|登录失败|ECONNREFUSED/).waitFor({ timeout: 15000 });
  if (await page.getByLabel('邮箱账号', { exact: true }).count()) throw new Error('Offline login entered the business workspace');
  process.stdout.write('offline login failed visibly; no local fallback\n');
} finally { await app.close(); }
