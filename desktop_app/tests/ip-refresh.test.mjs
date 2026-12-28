import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('IP refresh retries after service cooldown and bounds excessive waits', async () => {
  const source = await readFile(new URL('../dist-electron/ip-refresh.js', import.meta.url), 'utf8');
  const state = { loads: 0, waits: [], excessive: false, destroyed: false, json: false };
  class Window {
    constructor() {
      this.webContents = {
        setWindowOpenHandler() {}, on() {},
        executeJavaScript: async () => state.json
          ? state.loads === 1 ? '{"message":"cannot change IP under 5 minute limit"}'
            : '{"message":"IP changed","old_public_ip":"1.2.3.4","new_public_ip":"5.6.7.8"}'
          : state.excessive ? '链接有效 20分0秒后可再次更换'
          : state.loads === 1 ? '链接有效 2秒后可再次更换'
            : '链接有效 IP 已更换 1.2.3.4 5.6.7.8 用时 2 秒',
      };
    }
    async loadURL() { state.loads++; }
    isDestroyed() { return state.destroyed; }
    destroy() { state.destroyed = true; }
  }
  globalThis.__refreshTest = {
    BrowserWindow: Window,
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {}, webRequest: { onBeforeRequest() {} } }) },
    delay: async milliseconds => state.waits.push(milliseconds),
  };
  try {
    const mocked = source.replace(/import \{ BrowserWindow, session \} from 'electron';/, 'const { BrowserWindow, session } = globalThis.__refreshTest;')
      .replace(/import \{ setTimeout as delay \} from 'node:timers\/promises';/, 'const { delay } = globalThis.__refreshTest;');
    const { IpRefresh, readRefreshStatus } = await import('data:text/javascript;base64,' + Buffer.from(mocked).toString('base64'));
    assert.deepEqual(readRefreshStatus('链接有效\nIP 已更换\nIPv6\n2001:db8::10\n2001:db8::20\n用时 15 秒。现在可以再次更换。', 0), {
      phase: 'changed', valid: true, before: '2001:db8::10', after: '2001:db8::20', elapsed: 15, readyAt: undefined,
    });
    assert.deepEqual(readRefreshStatus('{"message":"cannot change IP under 5 minute limit"}', 1000), {
      phase:'cooldown',valid:true,readyAt:301000,
    });
    assert.deepEqual(readRefreshStatus('{"result":"success","message":"IP changed","duration_seconds":12,"old_public_ip":"1.2.3.4","new_public_ip":"5.6.7.8","attempts":1}', 1000), {
      phase:'changed',valid:true,before:'1.2.3.4',after:'5.6.7.8',elapsed:12,readyAt:301000,
    });
    assert.deepEqual(readRefreshStatus('{"message":"IP changed","old_public_ip":"1.2.3.4","new_public_ip":"1.2.3.4"}', 1000), {
      phase:'failed',valid:true,detail:'刷新服务没有证实不同的前后 IP',
    });
    assert.equal(readRefreshStatus('链接有效 IP 已更换 1.2.3.4 1.2.3.4',1000).phase,'failed');
    const statuses = [];
    await new IpRefresh(status => statuses.push(status)).run('https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=fictional-test');
    assert.equal(state.loads, 2);
    assert.ok(state.waits.some(wait => wait >= 2900 && wait <= 3000));
    assert.ok(statuses.some(status => status.phase === 'cooldown'));
    assert.equal(statuses.at(-1).phase, 'changed');
    assert.equal(state.destroyed, true);
    state.loads = 0;
    state.destroyed = false;
    state.json = true;
    const jsonStatuses = [];
    await new IpRefresh(status => jsonStatuses.push(status)).run('https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=fictional-test');
    assert.equal(state.loads, 2);
    assert.deepEqual(jsonStatuses.map(status=>status.phase), ['running','cooldown','changed']);
    assert.equal(jsonStatuses.at(-1).before,'1.2.3.4');
    assert.ok(state.waits.some(wait => wait >= 300900 && wait <= 301100));
    state.json = false;
    state.excessive = true;
    state.destroyed = false;
    await assert.rejects(new IpRefresh(() => {}).run('https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=fictional-test'));
    assert.equal(state.destroyed, true);
    const originalFetch = globalThis.fetch;
    try {
      let calls = 0;
      const routeStates = [];
      globalThis.fetch = async (_url, options) => {
        assert.equal(options.redirect, 'error');
        return ++calls === 1
          ? new Response('{"status":"cooldown","message":"Please try again in about 5 minutes."}', {status:429,headers:{'Retry-After':'7'}})
          : new Response('{"status":"ok"}');
      };
      await new IpRefresh(status => routeStates.push(status.phase)).run('http://example.invalid/r/fixture');
      assert.deepEqual(routeStates, ['running','cooldown','running','changed']);
      assert.equal(calls,2);
      assert.ok(state.waits.at(-1) >= 6900 && state.waits.at(-1) <= 7000);
      calls = 0;
      routeStates.length = 0;
      const waitsBefore = state.waits.length;
      globalThis.fetch = async () => ++calls === 1
        ? Response.json({
          status: 'cooldown',
          message: 'Less than 5 minutes have passed since the last IP change. Please try again in about 5 minutes.',
        })
        : Response.json({ status: 'ok' });
      await new IpRefresh(status => routeStates.push(status.phase)).run('http://example.invalid/r/fixture');
      assert.deepEqual(routeStates, ['running','cooldown','running','changed']);
      assert.equal(calls, 2);
      assert.ok(state.waits[waitsBefore] >= 299_900 && state.waits[waitsBefore] <= 300_000);
      for (const message of ['Please try again later.', 'Please try again in about 20 minutes.']) {
        calls = 0;
        globalThis.fetch = async () => {
          calls++;
          return Response.json({ status: 'cooldown', message });
        };
        await assert.rejects(new IpRefresh(()=>{}).run('http://example.invalid/r/fixture'), /未确认 IP/);
        assert.equal(calls, 1);
      }
      globalThis.fetch = async () => new Response('{"status":"error"}');
      await assert.rejects(new IpRefresh(()=>{}).run('http://example.invalid/r/fixture'), /未确认 IP/);
    } finally { globalThis.fetch = originalFetch; }
  } finally { delete globalThis.__refreshTest; }
});
