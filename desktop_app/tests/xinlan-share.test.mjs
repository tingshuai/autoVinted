import test from 'node:test';
import assert from 'node:assert/strict';
import { registerXinlanShareHandlers } from '../dist-electron/xinlan-share.js';

const profile = { id: 'shared-1', name: '共享账号', enabled: true, health: 'available', region: 'mainland', clientTimezone: 'Asia/Shanghai', lastCheckedAt: null, failureReason: null, used: 119, limit: 300 };
function setup(overrides = {}) {
  const handlers = new Map();
  const calls = [];
  let captures = 0;
  registerXinlanShareHandlers({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    service: () => ({ xinlanRequest: async (...input) => { calls.push(input); return input[0] === '/xinlan/profiles' && !input[1] ? { profiles: [profile] } : { profile }; } }),
    assertAllowed: () => {},
    track: (_label, operation) => operation(),
    capture: async () => { captures++; return { uid: '12345', sign: 'test-only-not-a-real-key' }; },
    ...overrides,
  });
  return { calls, captures: () => captures, invoke: (channel, ...args) => handlers.get(`xinlan-shared:${channel}`)({}, ...args) };
}

test('list and availability check use shared service without a local client or local credentials', async () => {
  const app = setup({ capture: async () => { throw new Error('local client should never be used'); } });
  assert.deepEqual(await app.invoke('list'), { profiles: [profile] });
  await app.invoke('check', profile.id);
  assert.deepEqual(app.calls, [['/xinlan/profiles'], ['/xinlan/profiles/shared-1/check', 'POST', {}]]);
});

test('connect reads local authorization once and posts it without returning credentials to renderer', async () => {
  const app = setup();
  const result = await app.invoke('connect', { name: '测试共享' });
  assert.equal(app.captures(), 1);
  assert.deepEqual(result, { profile });
  assert.equal(JSON.stringify(result).includes('test-only-not-a-real-key'), false);
  assert.equal(app.calls[0][0], '/xinlan/profiles');
  assert.equal(app.calls[0][1], 'POST');
  assert.equal(app.calls[0][2].name, '测试共享');
  assert.ok(app.calls[0][2].clientTimezone);
});

test('reconnect updates the selected configuration instead of creating another one', async () => {
  const app = setup();
  await app.invoke('connect', { profileId: profile.id });
  assert.equal(app.calls[0][0], '/xinlan/profiles/shared-1');
  assert.equal(app.calls[0][1], 'PATCH');
  assert.equal('enabled' in app.calls[0][2], false);
});

test('toggle forwards only user setting fields and rejects invalid identifiers or values', async () => {
  const app = setup();
  await app.invoke('update', profile.id, { enabled: false, sign: 'should-not-forward', uid: '9' });
  assert.deepEqual(app.calls[0], ['/xinlan/profiles/shared-1', 'PATCH', { enabled: false }]);
  assert.throws(() => app.invoke('update', '../unrelated', { enabled: true }), /配置无效/);
  assert.throws(() => app.invoke('update', profile.id, { enabled: 'true' }), /状态无效/);
  assert.throws(() => app.invoke('update', profile.id, { name: ' ' }), /名称/);
});

test('concurrent capture is blocked and a failed capture can be retried', async () => {
  let finish;
  let attempts = 0;
  const app = setup({ capture: async () => { attempts++; if (attempts === 1) return new Promise((_resolve, reject) => { finish = reject; }); return { uid: '12345', sign: 'test-only-not-a-real-key' }; } });
  const first = app.invoke('connect');
  await assert.rejects(app.invoke('connect'), /正在读取/);
  finish(new Error('client unavailable'));
  await assert.rejects(first, /client unavailable/);
  await app.invoke('connect');
  assert.equal(app.calls.length, 1);
});

test('trust guard rejects access before reading shared service or local credentials', async () => {
  const app = setup({ assertAllowed: () => { throw new Error('untrusted sender'); } });
  assert.throws(() => app.invoke('list'), /untrusted/);
  await assert.rejects(app.invoke('connect'), /untrusted/);
  assert.equal(app.calls.length, 0);
  assert.equal(app.captures(), 0);
});
