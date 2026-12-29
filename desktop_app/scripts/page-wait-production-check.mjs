import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fileHashes, receiptPath, desktopRoot, evidenceDir } from './desktop-restart-state.mjs';
import path from 'node:path';

const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
assert.equal(receipt.root, desktopRoot);
assert.deepEqual(await fileHashes(path.join(desktopRoot, 'dist-electron')), receipt.hashes);
process.kill(receipt.pid, 0);
process.kill(receipt.workerPid, 0);
const browser = await chromium.connectOverCDP('http://127.0.0.1:9457');
try {
  const page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('file:'));
  assert.ok(page, 'Missing production renderer');
  const state = await page.evaluate(() => ({
    title: document.title,
    buttons: [...document.querySelectorAll('button')].map(element => element.innerText).filter(Boolean),
    passwordMasked: [...document.querySelectorAll('input[type="password"]')].every(element => element.type === 'password'),
    scripts: [...document.scripts].map(element => element.src).filter(Boolean),
  }));
  assert.ok(state.scripts.some(url => receipt.assets.includes(url)), 'Renderer does not match restart receipt');
  assert.ok(state.buttons.includes('登录'), 'Expected preserved login screen after restart');
  assert.equal(state.passwordMasked, true);
  const evidence = { pid: receipt.pid, workerPid: receipt.workerPid, observedAt: new Date().toISOString(), state,
    restartedAt: receipt.restartedAt, moduleHashes: receipt.hashes };
  await writeFile(path.join(evidenceDir, 'page-wait-runtime-check.json'), JSON.stringify(evidence, null, 2));
  console.log('EVIDENCE ' + JSON.stringify(evidence));
} finally { await browser.close(); }
