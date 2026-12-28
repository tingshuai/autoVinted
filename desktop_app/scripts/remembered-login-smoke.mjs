import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { expect } from 'playwright/test';
import { createServer } from 'vite';
import { onlineLoginStore } from '../dist-electron/online-login-store.js';

const mode = process.argv[2];
assert.ok(['source', 'packaged'].includes(mode));
const packaged = mode === 'packaged';
const evidence = process.env.AUTOVINTED_LOGIN_EVIDENCE;
const fixture = process.env.AUTOVINTED_LOGIN_FIXTURE;
if (fixture) assert.match(fixture, /^https:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
const password = fixture ? process.env.AUTOVINTED_LOGIN_FIXTURE_PASSWORD
  : (await readFile(process.env.AUTOVINTED_OPERATOR_PASSWORD_FILE, 'utf8')).trim();
assert.ok(evidence && password);
const endpoint = fixture ?? 'https://43.139.54.101/api/v1';
const username = 'operator';
const profile = await mkdtemp(path.join(evidence, mode + '-profile-'));
const vite = packaged ? null : await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let app;
async function openLogin() {
  if (app) await app.close();
  app = await electron.launch({
    executablePath: packaged ? process.env.AUTOVINTED_PACKAGED_EXE : undefined,
    args: [...(packaged ? [] : ['.']), '--user-data-dir=' + profile],
    env: { ...process.env, VINTED_DESKTOP_DATABASE: '', AUTOVINTED_ONLINE_API_URL: endpoint,
      AUTOVINTED_ACCEPTANCE_MODE: '1', VITE_DEV_SERVER_URL: vite?.resolvedUrls.local[0] ?? '' },
  });
  const page = await app.firstWindow();
  const checkbox = page.getByRole('checkbox', { name: '记住账号密码' });
  await expect(checkbox).toBeEnabled();
  const actualProfile = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.equal(path.resolve(actualProfile).toLowerCase(), profile.toLowerCase());
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), packaged);
  return { page, checkbox, account: page.getByRole('textbox', { name: '账号' }),
    secret: page.getByLabel(/^密码/), submit: page.getByRole('button', { name: '登录', exact: true }) };
}

async function checkNativeTitle(page) {
  const window = await app.browserWindow(page);
  const handle = await window.evaluate(win => win.getNativeWindowHandle().readBigUInt64LE().toString());
  const title = execFileSync('python.exe', ['-B', '-c', [
    'import ctypes as c, sys',
    's=c.create_unicode_buffer(256)',
    'assert c.windll.user32.GetWindowTextW(c.c_void_p(int(sys.argv[1])),s,len(s))',
    'print(s.value)',
  ].join('\n'), handle], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(title, packaged ? 'AutoVinted' : 'AutoVinted Local');
  await window.dispose();
  return title;
}

async function checkSaved(form) {
  await expect(form.checkbox).toBeChecked();
  await expect(form.account).toHaveValue(username);
  assert.ok(await form.secret.inputValue() === password, 'Saved password must match the authorized login');
  await expect(form.secret).toHaveAttribute('type', 'password');
}

try {
  await vite?.listen();
  let form = await openLogin();
  await expect(form.checkbox).toBeChecked();
  await expect(form.account).toHaveValue('');
  await expect(form.secret).toHaveValue('');
  const title = await checkNativeTitle(form.page);
  await form.page.reload();
  await expect(form.checkbox).toBeEnabled();
  await checkNativeTitle(form.page);
  console.log('PASS initial checked, blank fields, native Windows title before and after reload: ' + title);
  await form.account.fill(username);
  await form.secret.fill(password);
  await form.submit.click();
  await form.page.getByLabel('邮箱账号', { exact: true }).waitFor({ timeout: 40000 });
  console.log('PASS successful ' + (fixture ? 'fixture' : 'official') + ' HTTPS sign-in through login button');

  form = await openLogin();
  await checkSaved(form);
  await form.page.screenshot({ path: path.join(evidence, mode + '-remembered.png') });
  if (process.env.AUTOVINTED_PYTHON_RUNTIME) {
    const { handle, pid } = await app.evaluate(({ BrowserWindow }) => ({
      handle: BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE().toString(), pid: process.pid,
    }));
    execFileSync(path.join(process.env.AUTOVINTED_PYTHON_RUNTIME, 'python.exe'), ['-B', '-c', [
      'import ctypes, runpy, sys',
      'ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))',
      'capture=runpy.run_path(sys.argv[1])["print_surface"]',
      'capture(int(sys.argv[2]),int(sys.argv[3]))[0].save(sys.argv[4])',
    ].join('\n'), path.resolve('scripts/dismiss-password-prompt.py'), handle, String(pid),
    path.join(evidence, mode + '-window.png')], { windowsHide: true });
  }
  console.log('PASS process restart restored both fields, masked password, awaiting manual login');

  // Exercise failure with a unique nonexistent user to avoid locking the operator account.
  await form.account.fill('acceptance-' + randomUUID());
  await form.secret.fill(randomUUID());
  await form.submit.click();
  await expect(form.page.locator('form').getByText(/登录失败|账号或密码|用户名或密码|invalid|unauthorized|HTTP 401|401/i)).toBeVisible({ timeout: 40000 });
  form = await openLogin();
  await checkSaved(form);
  console.log('PASS rejected login preserved the last working credentials across restart');

  // Simulate just this process losing connectivity. The next launch has a fresh network stack.
  await app.evaluate(() => { globalThis.fetch = async () => { throw new Error('测试连接中断'); }; });
  await form.secret.fill(randomUUID());
  await form.submit.click();
  await expect(form.page.locator('form').getByText(/测试连接中断/)).toBeVisible();
  form = await openLogin();
  await checkSaved(form);
  console.log('PASS simulated network failure preserved both saved fields across restart');

  await form.checkbox.uncheck();
  await expect(form.checkbox).toBeEnabled();
  form = await openLogin();
  await expect(form.checkbox).not.toBeChecked();
  await expect(form.account).toHaveValue('');
  await expect(form.secret).toHaveValue('');
  await form.account.fill(username);
  await form.secret.fill(password);
  await form.submit.click();
  await form.page.getByLabel('邮箱账号', { exact: true }).waitFor({ timeout: 40000 });
  form = await openLogin();
  await expect(form.checkbox).not.toBeChecked();
  await expect(form.account).toHaveValue('');
  await expect(form.secret).toHaveValue('');
  console.log('PASS immediate forget, persisted opt-out, and successful unchecked login leaves fields empty after restart');
} finally {
  try { if (app) await app.close(); }
  finally {
    await vite?.close();
    const store = onlineLoginStore(profile, endpoint);
    await store.setRemember(false);
    await store.setRemember(true);
  }
}
