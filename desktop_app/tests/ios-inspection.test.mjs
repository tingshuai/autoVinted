import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { RecorderService } from '../dist-electron/recorder-service.js';
import { IosInspection } from '../dist-electron/ios-inspection.js';

test('USB inspection persists failures and distinguishes interrupted evidence from disconnection', async t => {
  const root = process.platform === 'win32' ? 'D:/CodexData/CodexDownloads' : tmpdir();
  const directory = await mkdtemp(path.join(root, 'usb-receipt-'));
  const database = path.join(directory, 'test.sqlite3');
  const python = process.env.AUTOVINTED_XINLAN_UI_PYTHON || (process.env.AUTOVINTED_PYTHON_RUNTIME &&
    path.join(process.env.AUTOVINTED_PYTHON_RUNTIME, 'python.exe')) || execFileSync(
      process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
  const recorder = new RecorderService({
    python,
    script: fileURLToPath(new URL('../../db/local_service.py', import.meta.url)),
    database,
  });
  t.after(async () => {
    await recorder.stop();
    await rm(database, { force: true });
    await rmdir(directory);
  });
  const udid = '00000000-0000000000000001';
  const other = { udid: '00000000-0000000000000002', name: 'Other fixture', osVersion: '16.6', productType: null };
  const snapshot = async () => ({ status: 'ok', devices: [other], checkedAt: new Date().toISOString() });
  const inspection = new IosInspection(recorder, snapshot);
  assert.equal(await inspection.last(), null);
  assert.throws(() => inspection.inspect('bad'), /设备编号/);
  const first = await inspection.inspect(udid);
  assert.equal(first.status, 'failed');
  assert.equal(first.udid, udid);
  assert.equal(first.osVersion, null);
  assert.match(first.detail, /没有所选设备/);
  assert.deepEqual(await new IosInspection(recorder, snapshot).last(), first);

  const noService = new IosInspection(recorder, async () => { throw new Error('disconnected'); });
  assert.match((await noService.inspect(udid)).detail, /读取异常/);
  const start = inspection.inspect(other.udid);
  assert.equal(inspection.inspect(other.udid), start);
  const passed = await start;
  assert.equal(passed.status, 'passed');
  assert.equal(passed.udid, other.udid);
  assert.equal(passed.osVersion, '16.6');

  const interrupted = new IosInspection({
    request(method, route, value) {
      if (method === 'POST' && route === '/steps') throw new Error('test recorder disconnected');
      return recorder.request(method, route, value);
    },
  }, snapshot);
  await assert.rejects(interrupted.inspect(other.udid), /Recorder 写入未获确认/);
  await assert.rejects(inspection.last(), /尚无完整的 Recorder 结果/);
});
