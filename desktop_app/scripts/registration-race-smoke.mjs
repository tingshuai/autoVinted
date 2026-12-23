import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { registerEmail } from '../dist-electron/registration.js';
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
  await app.firstWindow();
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => { const fixture = new BrowserWindow({ show: false }); void fixture.loadURL('about:blank'); });
  const page = await opened;
  let submissions = 0;
  await page.route('https://www.vinted.co.uk/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') submissions++;
    const html = url.pathname === '/member/register/select_type'
      ? `<span role="button" tabindex="0" data-testid="auth-select-type--register-email" onclick="location.href='/member/register/email'">email</span>
        <script>document.querySelector('span').addEventListener('pointermove', () => setTimeout(() => {
          const overlay = document.createElement('div'); overlay.style='position:fixed;inset:0;background:white;z-index:9999';
          overlay.innerHTML='<button id="onetrust-accept-btn-handler" onclick="this.parentElement.remove()">Accept all</button>';
          document.body.append(overlay);
        }, 0), {once:true});</script>`
      : url.pathname === '/member/register/email'
        ? '<h1>Email registration form</h1>'
        : url.pathname === '/users/verification/email' ? '<h1>Email verification</h1><input name="code">'
          : url.pathname === '/users/verification/phone' ? '<h1>Add a phone number to secure your account</h1><a href="/users/verification/phone/new">Add phone number</a>'
          : '<h1>Your account is blocked</h1>';
    await route.fulfill({ contentType: 'text/html', body: `<html lang="en"><body>${html}</body></html>` });
  });
  await page.goto('https://www.vinted.co.uk/member/register/select_type');
  const steps = [];
  const result = await registerEmail(page, { country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@example.invalid', password: 'Fixture-only-123!' }, async (name, operation) => {
    steps.push(name);
    if (name === '填写邮箱注册表单') throw new Error('Navigation fixture ends before form filling');
    try { return await operation(); }
    catch (error) { if (!String(error).includes('Navigation fixture ends')) console.error(String(error)); throw error; }
  }, async () => {});
  assert.equal(new URL(page.url()).pathname, '/member/register/email');
  assert.ok(steps.includes('填写邮箱注册表单'), 'Email navigation must complete before stopping fixture');
  assert.equal(submissions, 0);
  assert.ok(steps.includes('接受隐私弹窗'));
  await page.goto('https://www.vinted.co.uk/users/verification/email');
  const verification = await registerEmail(page, { country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@example.invalid', password: 'Fixture-only-123!', attemptedUsername: 'fixture' }, async (_name, operation) => operation(), async () => {});
  assert.equal(verification.status, '注册失败');
  assert.equal(verification.remark, '提交后进入邮箱验证页面');
  await page.goto('https://www.vinted.co.uk/users/verification/phone');
  const phone = await registerEmail(page, { country: 'GB', platformUrl: 'https://www.vinted.co.uk/', email: 'fixture@example.invalid', password: 'Fixture-only-123!', attemptedUsername: 'fixture' }, async (_name, operation) => operation(), async () => {});
  assert.equal(phone.status, '待验证手机号');
  assert.match(phone.remark, /等待手机验证/);
  assert.equal(submissions, 0, 'Resuming a submitted registration must not submit again');
  console.log('PASS delayed consent during navigation, no registration submitted');
  console.log('PASS verification path classification and no resubmission');
} finally { await app.close(); }
