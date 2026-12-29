import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const recorderBase = process.env.VINTED_TEST_DB_URL;
assert.ok(recorderBase, 'Run this fixture through bitbrowser-pagination-acceptance.py');
const recorderHeaders = { 'Content-Type': 'application/json', 'X-AutoVinted-Recorder': process.env.AUTOVINTED_RECORDER_KEY };
const workflow = { country: 'GB', version: 1, runId: 'pagination-fixture', browserProfile: {
  platformType: 'custom', platformUrl: 'https://www.vinted.co.uk/', allowMultipleOpen: false,
} };

for (const hasBaseline of [false, true]) {
  const events = [], requests = [], writes = [], failures = [];
  const profiles = Array.from({ length: 102 }, (_, index) => ({ id: 'fixture-' + index }));
  if (hasBaseline) profiles[101] = { id: 'baseline-on-page-two', name: 'VintedDesktop-Profile-001' };
  const server = createServer(async (request, response) => {
    try {
      let body = '';
      for await (const chunk of request) body += chunk;
      const payload = JSON.parse(body);
      requests.push({ route: request.url, ...payload });
      assert.equal(request.url, '/browser/list', 'Precheck fixture must never create, open or mutate a window');
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ success: true, data: { totalNum: profiles.length,
        list: profiles.slice(payload.page * payload.pageSize, (payload.page + 1) * payload.pageSize) } }));
    } catch (error) {
      failures.push(error.message);
      response.statusCode = 500;
      response.end('{}');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const child = fork(fileURLToPath(new URL('../dist-electron/worker.js', import.meta.url)), [], {
    env: { ...process.env, BITBROWSER_API_URL: 'http://127.0.0.1:' + server.address().port },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const finished = new Promise((resolve, reject) => {
    const watchdog = setTimeout(() => reject(new Error('Worker fixture timed out: ' + output)), 30_000);
    child.once('error', reject);
    child.once('exit', code => { if (code) reject(new Error('Worker exited: ' + code + ' ' + output)); });
    child.on('message', message => {
      events.push(message);
      if (message.type === 'recorder-write') {
        writes.push(message);
        void (async () => {
          try {
            const result = await fetch(recorderBase + message.route, { method: message.method,
              headers: recorderHeaders, body: JSON.stringify(message.payload) });
            assert.ok(result.ok, 'Recorder write failed: ' + result.status);
            child.send({ type: 'recorder-result', requestId: message.requestId });
          } catch (error) {
            failures.push(error.message);
            child.send({ type: 'recorder-result', requestId: message.requestId, error: error.message });
          }
        })();
      }
      if (message.type === 'window-group-request') child.send({ type: 'window-group-result', requestId: message.requestId, groupId: 'fixture-group' });
      if (message.type === 'ip-refresh-request') child.send({ type: 'ip-refresh-result', requestId: message.requestId,
        error: 'Fixture stopped at refresh boundary; no real IP refresh performed' });
      if (message.type === 'queue' && message.status === 'completed') { clearTimeout(watchdog); resolve(); }
    });
  });
  try {
    child.send({ type: 'start', accounts: [{ row: hasBaseline ? 2 : 1, fields: { shop_email: 'pagination@example.invalid' } }],
      concurrency: 1, launchAccount: false, systemConfig: { refreshUrl: 'https://example.invalid/unused', socks5: '127.0.0.1:9' }, workflow });
    await finished;
    assert.deepEqual(failures, []);
    const refreshes = events.filter(event => event.type === 'ip-refresh-request');
    assert.equal(refreshes.length, hasBaseline ? 1 : 0);
    const failed = events.find(event => event.type === 'account' && event.account.status === '失败');
    assert.match(failed.account.detail, hasBaseline ? /Fixture stopped at refresh boundary/ : /缺少比特浏览器基准配置.*尚未刷新 IP/);
    const precheck = writes.find(write => write.route === '/steps' && write.payload.action === '刷新 IP 前核实账号窗口或比特浏览器基准配置');
    assert.ok(precheck, 'Worker must record its precheck');
    const patch = writes.find(write => write.route === '/steps/' + precheck.payload.id);
    assert.equal(patch.payload.status, hasBaseline ? 'passed' : 'failed');
    if (hasBaseline) assert.ok(events.indexOf(patch) < events.indexOf(refreshes[0]), 'The successful precheck must precede the refresh request');
    assert.ok(requests.some(request => request.page === 1));
    const readback = await fetch(recorderBase + '/steps?run_id=' + precheck.payload.run_id, { headers: recorderHeaders });
    const steps = await readback.json();
    assert.ok(steps.some(step => step.id === precheck.payload.id && step.status === (hasBaseline ? 'passed' : 'failed')));
    console.log('EVIDENCE ' + JSON.stringify({ scenario: hasBaseline ? 'second-page-baseline-before-refresh' : 'missing-baseline-blocks-refresh',
      fixture: true, status: 'passed', workerRunId: precheck.payload.run_id, refreshRequests: refreshes.length,
      realRefreshes: 0, windowMutations: 0, precheckStatus: patch.payload.status, pages: requests.map(request => request.page) }));
  } finally {
    child.kill();
    await new Promise(resolve => server.close(resolve));
  }
}
