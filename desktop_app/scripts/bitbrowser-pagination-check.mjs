import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { BitBrowserApi, resolveBitBrowserWindowSource } from '../dist-electron/adapters.js';
import { desktopRoot, evidenceDir, fileHashes, receiptPath } from './desktop-restart-state.mjs';

if (process.argv.includes('--live')) {
  const api = new BitBrowserApi();
  const first = await api.post('/browser/list', { page: 0, pageSize: 100 });
  const profiles = await api.list();
  if (first.data.totalNum !== undefined) assert.equal(profiles.length, Number(first.data.totalNum));
  const source = await resolveBitBrowserWindowSource(api, 'unused-pagination-check', { name: 'unused', remark: 'unused' });
  assert.equal(source.kind, 'baseline');
  const baseline = await api.detail(source.id);
  assert.equal(baseline.id, source.id);
  assert.equal(baseline.name, 'VintedDesktop-Profile-001');
  assert.ok(baseline.browserFingerPrint);
  console.log('EVIDENCE ' + JSON.stringify({ status: 'passed', mode: 'live-read-only',
    profileCount: profiles.length, firstPageCount: first.data.list.length, baselineSequence: baseline.seq,
    baselineOnFirstPage: first.data.list.some(profile => profile.id === source.id), realRefreshes: 0, windowMutations: 0 }));
} else {
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  assert.equal(receipt.root, desktopRoot);
  assert.deepEqual(await fileHashes(path.join(desktopRoot, 'dist-electron')), receipt.hashes);
  process.kill(receipt.pid, 0);
  process.kill(receipt.workerPid, 0);
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9457');
  try {
    const page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('file:'));
    assert.ok(page, 'Missing restarted application window');
    const state = await page.evaluate(async () => ({ title: document.title,
      auth: await window.desktop.onlineStatus(), services: await window.desktop.serviceStatus(),
      scripts: [...document.scripts].map(script => script.src).filter(Boolean),
      loginVisible: [...document.querySelectorAll('button')].some(button => button.innerText === '登录') }));
    assert.ok(state.scripts.some(url => receipt.assets.includes(url)));
    assert.equal(state.services.worker.state, 'ready');
    assert.equal(state.services.recorder.state, 'ready');
    assert.ok(state.auth.authenticated || state.loginVisible);
    const evidence = { status: 'passed', mode: 'restarted-application', pid: receipt.pid, workerPid: receipt.workerPid,
      restartedAt: receipt.restartedAt, moduleHashes: { adapters: receipt.hashes['adapters.js'], worker: receipt.hashes['worker.js'] }, state };
    await writeFile(path.join(evidenceDir, 'bitbrowser-pagination-runtime.json'), JSON.stringify(evidence, null, 2));
    console.log('EVIDENCE ' + JSON.stringify(evidence));
  } finally { await browser.close(); }
}
