import test from 'node:test';
import assert from 'node:assert/strict';
import { browserBinding, parseTxt, runQueue, toStructuredAccount } from '../dist-electron/shared.js';
import { BitBrowserApi, fillBoundVerificationCode, parseRefreshCountdown, parseSocks5Config, refreshIp, XinlanMailbox } from '../dist-electron/adapters.js';

test('system config parses SOCKS5 host, port and optional credentials from supported formats', () => {
  assert.deepEqual(parseSocks5Config('socks5://user:pass@proxy.example.test:1080'), {proxyMethod:2,proxyType:'socks5',host:'proxy.example.test',port:1080,proxyUserName:'user',proxyPassword:'pass'});
  assert.deepEqual(parseSocks5Config('proxy.example.test:1080:user:pass'), {proxyMethod:2,proxyType:'socks5',host:'proxy.example.test',port:1080,proxyUserName:'user',proxyPassword:'pass'});
  assert.equal(parseSocks5Config('proxy.example.test:1080').proxyPassword, '');
  assert.throws(() => parseSocks5Config('proxy.example.test:70000'));
});
test('refresh countdown parser reads JSON and localized response text', () => {
  assert.equal(parseRefreshCountdown('{"success":true,"data":{"remainingSeconds":23}}'), 23);
  assert.equal(parseRefreshCountdown('刷新成功，请在 17 秒后重试'), 17);
  assert.equal(parseRefreshCountdown('{"success":true}'), 0);
});

test('stage 1: three-column TXT preserves order, trims edges and maps all 16 JSON fields including 2FA', () => {
  const parsed = parseTxt(' one@example.test ---- Pass A ---- TOTP-X \r\n\r\ntwo@example.test ---- pass-B ---- TOTP-Y');
  assert.equal(parsed.totalLines, 2); assert.equal(parsed.rows.length, 2); assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map(row => row.fields.shop_email), ['one@example.test', 'two@example.test']);
  assert.equal(parsed.rows[0].fields.shop_email_password, 'Pass A'); assert.equal(parsed.rows[0].fields.two_factor_auth, 'TOTP-X');
  assert.equal(parsed.rows[1].fields.two_factor_auth, 'TOTP-Y'); assert.equal(Object.keys(parsed.rows[0].fields).length, 16);
  for (const key of ['shop_type','ad_phone_number','country','shop_name','registration_date','shop_password','recovery_email','login_credentials','shop_verification_phone','email_verification_phone','ip_address','ip_expires_at','shop_status']) assert.equal(parsed.rows[0].fields[key], null);
});
test('stage 1: third TXT column is classified as recovery email, 2FA or full login credential payload', () => {
  const parsed = parseTxt([
    'one@example.test----mailpass----recovery@example.test',
    'two@example.test----mailpass----g______v7x',
    'three@example.test----mailpass----M.C532_SN1.0.UMsaArtifacts.----opaque-login-payload----9e5f94bc-e8a4-4e73-b8be-63364c29d753',
  ].join('\n'));
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.rows[0].fields.recovery_email, 'recovery@example.test');
  assert.equal(parsed.rows[1].fields.two_factor_auth, 'g______v7x');
  assert.equal(parsed.rows[2].fields.login_credentials, 'M.C532_SN1.0.UMsaArtifacts.----opaque-login-payload----9e5f94bc-e8a4-4e73-b8be-63364c29d753');
});
test('stage 1: malformed and empty columns point to the physical source line', () => {
  const parsed = parseTxt('\nvalid@example.test ---- pass ---- totp\nbad@example.test ---- pass\n---- pass ---- totp\nextra ---- pass ---- totp ---- fourth');
  assert.deepEqual(parsed.errors.map(e => e.row), [3,4,5]); assert.equal(parsed.rows[0].row, 2);
});
test('structured account data uses stable keys with labels and values', () => {
  const row = parseTxt('one@example.test ---- MailPass ---- TOTP-X').rows[0];
  const account = toStructuredAccount(row.fields);
  assert.equal(Object.keys(account).length, 16);
  assert.deepEqual(account.shop_email, { label: '店铺邮箱', value: 'one@example.test' });
  assert.deepEqual(account.shop_email_password, { label: '店铺邮箱密码', value: 'MailPass' });
  assert.deepEqual(account.two_factor_auth, { label: '2FA', value: 'TOTP-X' });
  assert.deepEqual(account.shop_name, { label: '店铺名', value: null });
  assert.deepEqual(account.shop_status, { label: '店铺状态', value: '未注册' });
});
test('email account produces a unique deterministic BitBrowser profile binding before AD number assignment', () => {
  const account = { row: 3, fields: { shop_email: 'test@example.test', ad_phone_number: 'AD-1042' } };
  const binding = browserBinding(account);
  assert.match(binding.name, /^Vinted-[a-f0-9]{8}$/);
  assert.match(binding.remark, /vinted-account:[a-f0-9]{8}/);
  assert.equal(browserBinding({ row: 8, fields: { shop_email: 'test@example.test', ad_phone_number: null } }).name, binding.name);
});
test('stage 2: refresh links are independent per account and do not change TXT field mapping', () => {
  const rows = parseTxt('one@example.test ---- p1 ---- t1\ntwo@example.test ---- p2 ---- t2').rows;
  rows[0].refreshUrl = 'https://refresh.example.test/a'; rows[1].refreshUrl = 'https://refresh.example.test/b';
  assert.notEqual(rows[0].refreshUrl, rows[1].refreshUrl); assert.equal(rows[0].fields.two_factor_auth, 't1'); assert.equal(rows[1].fields.two_factor_auth, 't2');
});
test('stage 3 mock: IP refresher validates success, HTTP errors and rejects non-HTTPS remote links', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response('success'); await refreshIp('https://refresh.example.test/account');
  globalThis.fetch = async () => new Response('nope'); await assert.rejects(() => refreshIp('https://refresh.example.test/account'), /成功标记/);
  globalThis.fetch = async () => new Response('', { status: 503 }); await assert.rejects(() => refreshIp('https://refresh.example.test/account'), /503/);
  await assert.rejects(() => refreshIp('http://refresh.example.test/account'), /HTTPS/);
});
test('stage 4 mock: BitBrowser API methods bind requests to the specified window id', async t => {
  const original = globalThis.fetch, calls = []; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => { calls.push([String(url), JSON.parse(init.body)]); const body = JSON.parse(init.body); return Response.json({ success: true, data: String(url).endsWith('/browser/detail') ? { id: body.id } : String(url).endsWith('/browser/pids/alive') ? { 'window-17': 321 } : [{ id: 'window-17' }] }); };
  const api = new BitBrowserApi('http://127.0.0.1:54345');
  assert.equal((await api.detail('window-17')).id, 'window-17'); await api.open('window-17'); await api.pids('window-17'); await api.close('window-17');
  assert.equal(calls.length, 4); assert.ok(calls.every(([, body]) => body.ids?.[0] === 'window-17' || body.id === 'window-17'));
  globalThis.fetch = async () => new Response('', { status: 500 }); await assert.rejects(() => api.list(), /HTTP 500/);
});
test('stage 6 mock: mailbox result is strictly bound to the requesting account and one code', async t => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (_url, init) => { assert.equal(JSON.parse(init.body).email, 'one@example.test'); return Response.json({ email: 'one@example.test', code: '481205' }); };
  const mailbox = new XinlanMailbox('https://mailbox.example.test/api', 'mock-key');
  assert.equal(await mailbox.codeFor('one@example.test'), '481205');
  globalThis.fetch = async () => Response.json({ email: 'two@example.test', code: '481205' }); await assert.rejects(() => mailbox.codeFor('one@example.test'), /不匹配/);
  globalThis.fetch = async () => Response.json({ email: 'one@example.test', body: 'none' }); await assert.rejects(() => mailbox.codeFor('one@example.test'), /唯一验证码/);
  globalThis.fetch = async () => Response.json({ email: 'one@example.test', body: 'codes 123456 and 654321' }); await assert.rejects(() => mailbox.codeFor('one@example.test'), /唯一验证码/);
  let filled = null;
  const page = { locator: () => ({ count: async () => 1, isVisible: async () => true, fill: async code => { filled = code; } }) };
  globalThis.fetch = async (_url, init) => Response.json({ email: JSON.parse(init.body).email, code: '314159' });
  assert.deepEqual(await fillBoundVerificationCode(page, mailbox, 'one@example.test'), { filled: true }); assert.equal(filled, '314159');
  const ambiguous = { locator: () => ({ count: async () => 2, isVisible: async () => true, fill: async () => assert.fail('ambiguous input must not be filled') }) };
  assert.deepEqual(await fillBoundVerificationCode(ambiguous, mailbox, 'one@example.test'), { filled: false });
});
test('stage 7 mock: queue concurrency is bounded and stop leaves unstarted items untouched', async () => {
  let active = 0, max = 0, stopped = false; const done = [];
  await runQueue([0,1,2,3,4,5], 2, async item => { active++; max = Math.max(max, active); if (active === 2) stopped = true; await new Promise(resolve => setTimeout(resolve, 8)); done.push(item); active--; }, () => stopped);
  assert.equal(max, 2); assert.equal(done.length, 2); assert.ok(done.every(item => item < 2));
});
