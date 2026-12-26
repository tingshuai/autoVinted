import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { deviceIdForUserData } from '../dist-electron/device-identity.js';

const testRoot = 'D:/CodexData/CodexDownloads';

test('device identity is stable for one installation and distinct for another', async () => {
  const first = await mkdtemp(path.join(testRoot, 'autovinted-device-test-'));
  const second = await mkdtemp(path.join(testRoot, 'autovinted-device-test-'));
  try {
    const [a, concurrent] = await Promise.all([deviceIdForUserData(first), deviceIdForUserData(first)]);
    assert.equal(a, concurrent);
    assert.equal(await deviceIdForUserData(first), a);
    assert.notEqual(await deviceIdForUserData(second), a);
    assert.equal((await readFile(path.join(first, 'device-id'), 'utf8')).trim(), a);
  } finally {
    await Promise.all([rm(first, { recursive: true, force: true }), rm(second, { recursive: true, force: true })]);
  }
});

test('invalid existing identity fails closed instead of replacing it', async () => {
  const directory = await mkdtemp(path.join(testRoot, 'autovinted-device-test-'));
  try {
    await writeFile(path.join(directory, 'device-id'), `invalid-${randomUUID()}`);
    await assert.rejects(deviceIdForUserData(directory), /设备标识无效/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
