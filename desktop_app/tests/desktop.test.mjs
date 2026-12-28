import test from 'node:test';
import assert from 'node:assert/strict';
import { accountForRegistration, browserBinding, parseTxt, runQueue, toStructuredAccount } from '../dist-electron/shared.js';
import { validateEmailImport } from '../dist-electron/email-import-format.js';
import { BitBrowserApi, createBitBrowserWindow, fillBoundVerificationCode, parseRefreshCountdown, parseSocks5Config, reconcileWindowOsVersion, refreshIp, resolveBitBrowserBase, XinlanMailbox } from '../dist-electron/adapters.js';
import { BitBrowserLoginRequired, requireBitBrowserLogin } from '../dist-electron/bitbrowser-service.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { prepareEmailRegistration } from '../dist-electron/registration.js';
import { BhMailerApi } from '../dist-electron/bhmailer-api.js';

const gbPolicy = { platformType: 'custom', platformUrl: 'https://www.vinted.co.uk/', allowMultipleOpen: false };

test('official mailbox protocol keeps the original async job id and account update alias parameters', async t => {
  const originalFetch = globalThis.fetch;
  const originalTimer = globalThis.setTimeout;
  t.after(() => { globalThis.fetch = originalFetch; globalThis.setTimeout = originalTimer; });
  globalThis.setTimeout = (callback, delay, ...args) => originalTimer(callback, delay === 3000 ? 0 : delay, ...args);
  const calls = [];
  let polls = 0;
  globalThis.fetch = async (url, init) => {
    const request = new URL(url);calls.push(request);
    assert.equal(init.method, 'GET');
    assert.equal(request.searchParams.get('uid'), 'fixture-uid');
    assert.equal(request.searchParams.get('sign'), 'fixture-sign');
    if (request.pathname.endsWith('/accountSet')) return Response.json({ code: 1 });
    if (request.pathname.endsWith('/setAccount')) return Response.json({ code: 0, msg: 'updated' });
    if (request.pathname.endsWith('/checkMail')) return Response.json({ code: 5, msg: 'original-job' });
    assert.ok(request.pathname.endsWith('/getResult'));
    assert.equal(request.searchParams.get('id'), 'original-job');
    return Response.json(++polls === 1 ? { code: 5, msg: 'still processing' } : { code: 0, data: { result: '123456', time: Date.now() } });
  };
  const api = new BhMailerApi({ base: 'https://mailbox.example.test/bhmailer', uid: 'fixture-uid', sign: 'fixture-sign' });
  assert.equal((await api.setAccount({ email: 'one@example.test', pass: 'fake+&value', tfakey: 'fake-twofa', groups: 'A.txt|B.csv' })).code, 0);
  assert.equal(calls[1].searchParams.get('pass'), 'fake+&value');
  assert.equal(calls[1].searchParams.get('groups'), 'A.txt|B.csv');
  assert.equal((await api.checkMail('one@example.test')).code, 0);
  assert.equal(polls, 2);
});

test('BitBrowser discovers a changed loopback port and rejects unsafe discovery addresses', async t => {
  const parent = path.resolve('D:/CodexData/CodexDownloads');
  const folder = await mkdtemp(path.join(parent, 'bitbrowser-endpoint-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(folder)), parent);
    assert.ok(path.basename(folder).startsWith('bitbrowser-endpoint-test-'));
    await rm(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, 'config.json');
  await writeFile(file, JSON.stringify({ localServerAddress: 'http://127.0.0.1:45445' }));
  assert.equal(resolveBitBrowserBase('', file), 'http://127.0.0.1:45445');
  assert.equal(resolveBitBrowserBase('http://127.0.0.1:41000/', file), 'http://127.0.0.1:41000');
  for (const address of ['http://outside.example.test:45445', 'http://user:pass@127.0.0.1:45445', 'http://127.0.0.1:45445/private', 'http://127.0.0.1:45445/?secret=x']) {
    await writeFile(file, JSON.stringify({ localServerAddress: address }));
    assert.equal(resolveBitBrowserBase('', file), 'http://127.0.0.1:54345');
  }
  assert.equal(resolveBitBrowserBase('', path.join(folder, 'missing.json')), 'http://127.0.0.1:54345');
});

test('a new BitBrowser window delegates UA generation and rejects a wrong OS without a second write', async () => {
  const calls = [];
  const api = {
    async post(route, request) {
      calls.push(route);
      if (route === '/browser/fingerprint/random') {
        return { data: { webGLManufacturer: 'AMD', webGLRender: 'AMD Radeon' } };
      }
      assert.equal(route, '/browser/update');
      assert.equal(request.platform, gbPolicy.platformUrl);
      assert.equal(request.platformIcon, 'other');
      assert.equal(request.isSynOpen, 0);
      assert.equal(request.url, '');
      assert.equal(request.browserFingerPrint.userAgent, '');
      assert.equal(request.browserFingerPrint.osVersion, '10');
      return { data: { id: 'new-profile' } };
    },
    async detail(id) {
      calls.push('detail');
      return { id, groupId: 'group', browserFingerPrint: { ostype: 'PC', os: 'Win32', osVersion: '11' } };
    },
  };
  await assert.rejects(
    createBitBrowserWindow(api, 'baseline', 'group', { name: 'test', remark: 'test' }, parseSocks5Config('127.0.0.1:65534'), gbPolicy),
    /osVersion/,
  );
  assert.deepEqual(calls, ['/browser/fingerprint/random', '/browser/update', 'detail']);
});

test('BitBrowser repairs a different saved OS version without rewriting other fingerprint fields', async () => {
  const calls = [];
  const saved = { id: 'profile', browserFingerPrint: { osVersion: '11', coreVersion: '156' } };
  const updated = { ...saved, browserFingerPrint: { ...saved.browserFingerPrint, osVersion: '10' } };
  const api = {
    async post(route, data) { calls.push([route, data]); },
    async detail(id) { calls.push(['detail', id]); return updated; },
  };
  assert.equal(await reconcileWindowOsVersion(api, saved.id, saved), updated);
  assert.equal(await reconcileWindowOsVersion(api, updated.id, updated), updated);
  assert.deepEqual(calls, [
    ['/browser/update/partial', { ids: [saved.id], browserFingerPrint: { osVersion: '10' } }],
    ['detail', saved.id],
  ]);
});

test('system config parses SOCKS5 host, port and optional credentials from supported formats', () => {
  assert.deepEqual(parseSocks5Config('socks5://user:pass@proxy.example.test:1080'), {proxyMethod:2,proxyType:'socks5',host:'proxy.example.test',port:1080,proxyUserName:'user',proxyPassword:'pass'});
  assert.deepEqual(parseSocks5Config('proxy.example.test:1080:user:pass'), {proxyMethod:2,proxyType:'socks5',host:'proxy.example.test',port:1080,proxyUserName:'user',proxyPassword:'pass'});
  assert.deepEqual(parseSocks5Config('socks5:proxy.example.test:8112:user:pass'), {proxyMethod:2,proxyType:'socks5',host:'proxy.example.test',port:8112,proxyUserName:'user',proxyPassword:'pass'});
  assert.equal(parseSocks5Config('proxy.example.test:1080').proxyPassword, '');
  assert.throws(() => parseSocks5Config('proxy.example.test:70000'));
});
test('refresh countdown parser reads JSON and localized response text', () => {
  assert.equal(parseRefreshCountdown('{"success":true,"data":{"remainingSeconds":23}}'), 23);
  assert.equal(parseRefreshCountdown('刷新成功，请在 17 秒后重试'), 17);
  assert.equal(parseRefreshCountdown('{"success":true}'), 0);
});

test('stage 1: three-column TXT preserves order, trims edges and maps all 20 JSON fields', () => {
  const parsed = parseTxt(' one@example.test ---- Pass A ---- TOTP-X \r\n\r\ntwo@example.test ---- pass-B ---- TOTP-Y');
  assert.equal(parsed.totalLines, 2); assert.equal(parsed.rows.length, 2); assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map(row => row.fields.shop_email), ['one@example.test', 'two@example.test']);
  assert.equal(parsed.rows[0].fields.shop_email_password, 'Pass A'); assert.equal(parsed.rows[0].fields.two_factor_auth, 'TOTP-X');
  assert.equal(parsed.rows[1].fields.two_factor_auth, 'TOTP-Y'); assert.equal(Object.keys(parsed.rows[0].fields).length, 20);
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
test('email import checks file type, encoding and every physical line before accepting the file', () => {
  const good = 'demo@example.com----ExamplePass123----EXAMPLE2FA';
  assert.deepEqual(validateEmailImport('ACCOUNTS.TXT', new TextEncoder().encode('\uFEFF' + good)).map(row => row.fields.shop_email), ['demo@example.com']);
  assert.equal(validateEmailImport('accounts.log', good).length, 1);
  assert.equal(validateEmailImport('legacy.csv', good).length, 1);
  assert.throws(() => validateEmailImport('accounts.xlsx', good), /文件类型不支持/);
  assert.throws(() => validateEmailImport('accounts.txt', Uint8Array.of(0xc0, 0x80).buffer), /UTF-8/);
  assert.throws(() => validateEmailImport('accounts.txt', 'PK\x03\x04'), /非文本字符/);
  assert.throws(() => validateEmailImport('accounts.txt', '  \r\n'), /文件为空/);
  assert.throws(() => validateEmailImport('accounts.txt', good + '\r\n\r\nsecond@example.com----pass\ninvalid----pass----2fa'),
    /第 3 行.*共 2 行/);
  assert.throws(() => validateEmailImport('accounts.txt', 'invalid----pass----2fa'), /第一列的邮箱地址格式不正确/);
  assert.throws(() => validateEmailImport('accounts.txt', 'only-email@example.com'), /第 1 行/);
});
test('CSV imports quoted commas and double quotes without accepting malformed or missing columns', () => {
  const [account] = validateEmailImport('accounts.csv', 'demo@example.com,"Example,""Pass""",backup@example.com');
  assert.equal(account.fields.shop_email_password, 'Example,"Pass"');
  assert.equal(account.fields.recovery_email, 'backup@example.com');
  for (const line of ['demo@example.com,"unclosed,TOTP', 'demo@example.com,pass,TOTP,extra', 'demo@example.com,,TOTP']) {
    assert.throws(() => validateEmailImport('accounts.csv', line), /英文逗号/);
  }
});
test('structured account data uses stable keys with labels and values', () => {
  const row = parseTxt('one@example.test ---- MailPass ---- TOTP-X').rows[0];
  const account = toStructuredAccount(row.fields);
  assert.equal(Object.keys(account).length, 20);
  assert.deepEqual(account.shop_email, { label: '店铺邮箱', value: 'one@example.test' });
  assert.deepEqual(account.shop_email_password, { label: '店铺邮箱密码', value: 'MailPass' });
  assert.deepEqual(account.two_factor_auth, { label: '2FA', value: 'TOTP-X' });
  assert.deepEqual(account.shop_name, { label: '店铺名', value: null });
  assert.deepEqual(account.shop_status, { label: '店铺状态', value: '未注册' });
  assert.deepEqual(account.public_review_result, { label: '复查时间/结果', value: null });
});
test('email account produces a unique deterministic BitBrowser profile binding before AD number assignment', () => {
  const account = { row: 3, fields: { shop_email: 'test@example.test', ad_phone_number: 'AD-1042' } };
  const binding = browserBinding(account);
  assert.match(binding.name, /^Vinted-[a-f0-9]{8}$/);
  assert.match(binding.remark, /vinted-account:[a-f0-9]{8}/);
  assert.equal(browserBinding({ row: 8, fields: { shop_email: 'test@example.test', ad_phone_number: null } }).name, binding.name);
});
test('stage 2: registration request must use the database-bound window and an unregistered account', () => {
  const saved = { id: 39, fields: { shop_email: { value: 'first@example.test' }, shop_status: { value: '未注册' } }, ip_refresh_url: '', bitbrowser_window_id: 'window-39', bitbrowser_window_seq: '1894' };
  const account = accountForRegistration({ row: 39, windowId: 'window-39', fields: { shop_email: 'wrong@example.test' } }, saved);
  assert.equal(account.fields.shop_email, 'first@example.test');
  assert.equal(account.windowId, 'window-39');
  assert.equal(account.windowSeq, 1894);
  assert.throws(() => accountForRegistration({ row: 39, windowId: 'window-other' }, saved), /绑定不一致/);
  assert.throws(() => accountForRegistration({ row: 39, windowId: 'window-39' }, { ...saved, fields: { shop_status: { value: '已注册' } } }), /已注册/);
});
test('stage 2: refresh links are independent per account and do not change TXT field mapping', () => {
  const rows = parseTxt('one@example.test ---- p1 ---- t1\ntwo@example.test ---- p2 ---- t2').rows;
  rows[0].refreshUrl = 'https://refresh.example.test/a'; rows[1].refreshUrl = 'https://refresh.example.test/b';
  assert.notEqual(rows[0].refreshUrl, rows[1].refreshUrl); assert.equal(rows[0].fields.two_factor_auth, 't1'); assert.equal(rows[1].fields.two_factor_auth, 't2');
});
test('stage 2: email registration preparation fills only the bound email and reports required user fields', async () => {
  let email = '';
  const page = {
    url: () => 'https://www.vinted.co.uk/member/register/email',
    locator: selector => selector === 'input[name="email"]'
      ? { count: async () => 1, isVisible: async () => true, click: async () => {}, fill: async value => { email = value; }, pressSequentially: async value => { email += value; }, inputValue: async () => email }
      : { evaluateAll: async () => ['realName', 'login', 'password', 'zipCode'] },
  };
  const result = await prepareEmailRegistration(page, 'first@example.test', gbPolicy.platformUrl);
  assert.equal(email, 'first@example.test');
  assert.deepEqual(result, { stage: 'waiting-user-input', emailEntered: true, missingFields: ['realName', 'login', 'password', 'zipCode'] });
});
test('stage 2: registration preparation records separate field entry and missing-field inspection steps', async () => {
  let email = '';
  const names = [];
  const page = {
    url: () => 'https://www.vinted.co.uk/member/register/email',
    locator: selector => selector === 'input[name="email"]'
      ? { count: async () => 1, isVisible: async () => true, click: async () => {}, fill: async value => { email = value; }, pressSequentially: async value => { email += value; }, inputValue: async () => email }
      : { evaluateAll: async () => ['realName', 'password', 'zipCode'] },
  };
  const runStep = async (name, operation) => { names.push(name); return operation(); };
  const result = await prepareEmailRegistration(page, 'first@example.test', gbPolicy.platformUrl, runStep);
  assert.deepEqual(names, ['Fill and verify the first mailbox email', 'Inspect remaining required registration fields']);
  assert.deepEqual(result.missingFields, ['realName', 'password', 'zipCode']);
});
test('stage 2: registration preparation rejects a non-Vinted window without typing', async () => {
  const page = { url: () => 'https://example.test/member/register/email' };
  await assert.rejects(() => prepareEmailRegistration(page, 'first@example.test', gbPolicy.platformUrl), /所属国家的 Vinted 页面/);
});
test('stage 3 mock: IP refresher validates success, HTTP errors and rejects non-HTTPS remote links', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response('success'); await refreshIp('https://refresh.example.test/account');
  globalThis.fetch = async () => new Response('nope'); await assert.rejects(() => refreshIp('https://refresh.example.test/account'), /成功标记/);
  globalThis.fetch = async () => new Response('', { status: 503 }); await assert.rejects(() => refreshIp('https://refresh.example.test/account'), /503/);
  await assert.rejects(() => refreshIp('http://refresh.example.test/account'), /HTTPS/);
});
test('account startup confirms the BitBrowser session through an authenticated window read', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const api = new BitBrowserApi('http://127.0.0.1:54345');
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push([String(url), JSON.parse(init.body)]);
    return Response.json({ success: true, data: { list: [], totalNum: 0 } });
  };
  await requireBitBrowserLogin(api);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(([url]) => url.endsWith('/browser/list')));
  assert.equal(requests.at(-1)[1].pageSize, 1);

  globalThis.fetch = async () => Response.json({ success: false, msg: '请登录' });
  await assert.rejects(() => requireBitBrowserLogin(api), error =>
    error instanceof BitBrowserLoginRequired && /请先在比特浏览器客户端登录/.test(error.message));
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
  const ok = (code, time = Date.now()) => Response.json({ code: 0, data: { result: `one@example.test||no-reply@vinted.co.uk||one@example.test||unused||Verify your email||Use this code to verify your email address on Vinted:${code}This one-time use code will expire in 30 minutes.`, id: 'mail-1', time } });
  globalThis.fetch = async (url) => {
    assert.match(String(url), /[?&]email=one%40example\.test/);
    assert.doesNotMatch(String(url), /[?&]title=/, 'BHMailer title is a literal filter, not an OR expression');
    return ok('481205');
  };
  const mailbox = new XinlanMailbox('https://mailbox.example.test/bhmailer', 'mock-key');
  assert.equal(await mailbox.codeFor('one@example.test'), '481205');
  await assert.rejects(() => mailbox.codeFor('bad'), /不匹配/);
  globalThis.fetch = async () => Response.json({ code: 7, msg: 'no mail' });
  await assert.rejects(() => mailbox.codeFor('one@example.test'), /业务码 7/);
  globalThis.fetch = async () => ok('codes 123456 and 654321');
  await assert.rejects(() => mailbox.codeFor('one@example.test'), /唯一.*验证码/);
  let filled = null;
  const page = { locator: () => ({ count: async () => 1, isVisible: async () => true, fill: async code => { filled = code; } }) };
  globalThis.fetch = async () => ok('314159');
  assert.deepEqual(await fillBoundVerificationCode(page, mailbox, 'one@example.test'), { filled: true }); assert.equal(filled, '314159');
  const ambiguous = { locator: () => ({ count: async () => 2, isVisible: async () => true, fill: async () => assert.fail('ambiguous input must not be filled') }) };
  assert.deepEqual(await fillBoundVerificationCode(ambiguous, mailbox, 'one@example.test'), { filled: false });
});
test('stage 7 mock: queue concurrency is bounded and stop leaves unstarted items untouched', async () => {
  let active = 0, max = 0, stopped = false; const done = [];
  await runQueue([0,1,2,3,4,5], 2, async item => { active++; max = Math.max(max, active); if (active === 2) stopped = true; await new Promise(resolve => setTimeout(resolve, 8)); done.push(item); active--; }, () => stopped);
  assert.equal(max, 2); assert.equal(done.length, 2); assert.ok(done.every(item => item < 2));
});

test('single-account launch continues in order and appeals only a confirmed ban', async () => {
  const { launchAccount } = await import('../dist-electron/account-launch.js');
  for (const [prepared, result, expected] of [
    [false, undefined, ['prepare']],
    [true, '正常', ['prepare', 'register']],
    [true, '已封禁', ['prepare', 'register', 'appeal']],
    [true, '未知', ['prepare', 'register', '未知']],
    [true, '注册失败', ['prepare', 'register', '注册失败']],
    [true, undefined, ['prepare', 'register']],
  ]) {
    const calls = [];
    await launchAccount({
      prepare: async () => { calls.push('prepare'); return prepared; },
      register: async () => { calls.push('register'); return result; },
      appeal: async () => { calls.push('appeal'); },
      registrationFailed: status => calls.push(status),
    });
    assert.deepEqual(calls, expected);
  }
});

test('mailbox inventory reads every page and rejects incomplete or repeated pages', async t => {
  let pages;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.pathname, '/accountList');
    const page = Number(url.searchParams.get('page'));
    return Response.json({ code: 0, data: { total: 2, value: pages[page - 1] } });
  });
  const api = new BhMailerApi({ base: 'https://inventory.invalid', uid: 'test', sign: 'fixture' });
  pages = [[{ email: 'ONE@example.test' }], [{ email: 'two@example.test' }]];
  assert.deepEqual([...await api.accountEmails()], ['one@example.test', 'two@example.test']);
  pages[1] = [];
  await assert.rejects(api.accountEmails(), /不完整/);
  pages[1] = [{ email: 'one@example.test' }];
  await assert.rejects(api.accountEmails(), /无法核实/);
});
