import test from 'node:test';
import assert from 'node:assert/strict';
import { BitBrowserApi, resolveBitBrowserWindowSource } from '../dist-electron/adapters.js';

const binding = { name: 'account-profile', remark: 'account-binding' };
const profiles = Array.from({ length: 102 }, (_, index) => ({ id: 'profile-' + index }));
profiles[101] = { id: 'baseline', name: 'VintedDesktop-Profile-001' };

function paginated(respond) {
  const api = new BitBrowserApi('http://127.0.0.1:1');
  const calls = [];
  api.post = async (route, payload) => {
    assert.equal(route, '/browser/list');
    calls.push(payload);
    return { data: await respond(payload) };
  };
  return { api, calls };
}

test('reads all 102 profiles and finds the baseline on page two', async () => {
  const { api, calls } = paginated(({ page, pageSize }) => ({
    totalNum: '102', list: profiles.slice(page * pageSize, (page + 1) * pageSize),
  }));
  assert.deepEqual(await resolveBitBrowserWindowSource(api, 'group', binding), { kind: 'baseline', id: 'baseline' });
  assert.deepEqual(calls, [{ page: 0, pageSize: 100 }, { page: 1, pageSize: 100 }]);
});

test('without a total, continues a full page and accepts the final short page', async () => {
  const { api, calls } = paginated(({ page, pageSize }) => ({ list: profiles.slice(page * pageSize, (page + 1) * pageSize) }));
  assert.equal((await api.list()).length, 102);
  assert.equal(calls.length, 2);
});

test('an exact full page without a total reads the empty final page', async () => {
  const { api, calls } = paginated(({ page }) => page === 0 ? profiles.slice(0, 100) : []);
  assert.equal((await api.list()).length, 100);
  assert.equal(calls.length, 2);
});

test('honors the reported total when the provider caps each page below 100', async () => {
  const { api, calls } = paginated(({ page }) => ({ totalNum: 102, list: profiles.slice(page * 50, (page + 1) * 50) }));
  assert.equal((await api.list()).length, 102);
  assert.equal(calls.length, 3);
});

test('does not return a partial list when the second page fails', async () => {
  const { api } = paginated(({ page }) => {
    if (page) throw new Error('second page unavailable');
    return { totalNum: 102, list: profiles.slice(0, 100) };
  });
  await assert.rejects(api.list(), /second page unavailable/);
});

test('rejects repeated pages and premature empty pages instead of hanging or claiming absence', async () => {
  const repeated = paginated(() => ({ totalNum: 102, list: profiles.slice(0, 100) }));
  await assert.rejects(repeated.api.list(), /分页未推进/);
  assert.equal(repeated.calls.length, 2);
  const empty = paginated(({ page }) => ({ totalNum: 102, list: page ? [] : profiles.slice(0, 100) }));
  await assert.rejects(empty.api.list(), /分页未推进/);
  const omittedTotal = paginated(({ page }) => page ? { list: [] } : { totalNum: 102, list: profiles.slice(0, 100) });
  await assert.rejects(omittedTotal.api.list(), /分页未推进/);
});

test('rejects malformed inventory and totals instead of treating them as an empty list', async () => {
  for (const data of [undefined, {}, { list: null }, { list: [{}] }, { list: [], totalNum: -1 }, { list: [], totalNum: 'bad' }]) {
    const { api } = paginated(() => data);
    await assert.rejects(api.list(), /窗口列表/);
  }
  assert.deepEqual(await paginated(() => ({ list: [], totalNum: 0 })).api.list(), []);
});

test('a truly missing baseline gives a clear error before any window mutation', async () => {
  const { api } = paginated(() => ({ totalNum: 1, list: [{ id: 'unrelated' }] }));
  await assert.rejects(resolveBitBrowserWindowSource(api, 'group', binding), /缺少比特浏览器基准配置.*尚未刷新 IP/);
});

test('an unbound account reuses its profile on page two even without a baseline', async () => {
  const rows = [...profiles.slice(0, 100), { id: 'existing', groupId: 'group', ...binding }];
  const { api } = paginated(({ page, pageSize }) => ({ totalNum: rows.length, list: rows.slice(page * pageSize, (page + 1) * pageSize) }));
  assert.deepEqual(await resolveBitBrowserWindowSource(api, 'group', binding), { kind: 'existing', id: 'existing' });
});

test('a profile in another source group cannot replace the required baseline', async () => {
  const { api } = paginated(() => ({ list: [{ id: 'other', groupId: 'other-group', ...binding }] }));
  await assert.rejects(resolveBitBrowserWindowSource(api, 'group', binding), /缺少比特浏览器基准配置/);
});

test('a bound account does not need a baseline and keeps its own window ID', async () => {
  const { api, calls } = paginated(() => { throw new Error('inventory must not be needed'); });
  assert.deepEqual(await resolveBitBrowserWindowSource(api, 'group', binding, 'bound'), { kind: 'existing', id: 'bound' });
  assert.equal(calls.length, 0);
});
