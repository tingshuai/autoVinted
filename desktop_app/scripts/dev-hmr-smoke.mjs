import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
const sourcePath = new URL('../src/App.tsx', import.meta.url);
const original = await readFile(sourcePath, 'utf8');
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1'], { cwd: process.cwd(), windowsHide: true, stdio: 'ignore' });
let app;
try {
  let ready = false;
  for (let i = 0; i < 60; i++) { try { ready = (await fetch('http://127.0.0.1:5173/@vite/client')).ok; } catch {} if (ready) break; await new Promise(resolve => setTimeout(resolve, 250)); }
  assert.ok(ready, 'Vite dev server did not become available');
  app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd(), env: { ...process.env, VITE_DEV_SERVER_URL: 'http://127.0.0.1:5173' }, timeout: 30000 });
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: 'AutoVinted' }).waitFor();
  assert.match(page.url(), /^http:\/\/127\.0\.0\.1:5173/);
  assert.ok(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/@vite/client'))));
  await writeFile(sourcePath, original.replace('<h1>AutoVinted</h1>', '<h1>AutoVinted HMR 验收</h1>'));
  await page.getByRole('heading', { name: 'AutoVinted HMR 验收' }).waitFor({ timeout: 20000 });
  await writeFile(sourcePath, original);
  await page.getByRole('heading', { name: 'AutoVinted' }).waitFor({ timeout: 20000 });
  console.log('Vite dev client loaded; React renderer updated and reverted through HMR without restarting Electron.');
} finally {
  await writeFile(sourcePath, original);
  if (app) await app.close().catch(() => {});
  vite.kill();
}
