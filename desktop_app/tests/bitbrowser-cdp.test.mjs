import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { existsSync } from 'node:fs';
import { BitBrowserTimeoutError } from '../dist-electron/adapters.js';
import { openCdpEndpoint } from '../dist-electron/bitbrowser-cdp.js';

test('recovers a slow BitBrowser open through its exact live CDP endpoint without opening twice', async t => {
  const downloads = 'D:/CodexData/CodexDownloads';
  const cache = await mkdtemp(path.join(process.platform === 'win32' && existsSync(downloads)
    ? downloads : os.tmpdir(), 'autovinted-cdp-'));
  const id = 'fixture-window', socket = '/devtools/browser/fixture-uuid';
  let calls = 0;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}${socket}` }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(cache, { recursive:true, force:true }); });
  const api = { open: async () => {
    calls++;
    setTimeout(async () => {
      await mkdir(path.join(cache,id));
      await writeFile(path.join(cache,id,'DevToolsActivePort'), `${server.address().port}\n${socket}\n`);
    }, 30);
    throw new BitBrowserTimeoutError('timed out');
  } };
  assert.equal(await openCdpEndpoint(api,id,cache,5000,10), `ws://127.0.0.1:${server.address().port}${socket}`);
  assert.equal(calls,1);
  assert.equal(await openCdpEndpoint(api,id,cache,5000,10), `ws://127.0.0.1:${server.address().port}${socket}`);
  assert.equal(calls,1);
});
