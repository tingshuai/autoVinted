import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

// Exercise the emitted production module with only its OS boundaries replaced.
const source = await readFile(new URL('../dist-electron/ios-devices.js', import.meta.url), 'utf8');
const fixture = [{ udid:'apple-devices-fixture', name:'iPhone 12', osVersion:'16.6', productType:'iPhone13,2' }];

async function probe(state, output, failure) {
  const calls = [];
  const execute = async (...args) => { calls.push(args); if (failure) throw failure; return { stdout: output }; };
  const host = { appleService:state, tunnelTask:'missing' };
  // Imports carry no logic; replace them to run the production Windows branch on any OS.
  const body = source.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const create = new Function('process', 'path', 'execFile', 'promisify', 'nativeScripts', 'nativeUiPython',
    'existsSync', 'checkIosHost', 'iosTunnelReady', 'legacyIosTool', body + '\nreturn getIosDevices;');
  const get = create({platform:'win32'}, path, null, ()=>execute, 'fixture-scripts', ()=> 'fixture-python',
    ()=>true, async()=>host, async()=>false, ()=> 'fixture-ios');
  return { inventory:await get(), calls };
}

test('real USB enumeration wins over absent, stopped or failed legacy service diagnostics', async () => {
  for (const state of ['missing', 'stopped', 'unknown', 'running']) {
    const { inventory, calls } = await probe(state, JSON.stringify(fixture));
    assert.equal(calls.length, 1);
    assert.equal(inventory.status, 'ok');
    assert.equal(inventory.devices[0].udid, fixture[0].udid);
    assert.equal(inventory.devices[0].connection.state, 'ready');
    assert.equal(inventory.host.appleService, 'running');
    assert.equal(inventory.host.appleUsb, 'ready');
  }
});

test('empty USB response is a working host without a connected phone', async () => {
  const { inventory } = await probe('missing', '[]');
  assert.equal(inventory.status, 'ok');
  assert.deepEqual(inventory.devices, []);
  assert.equal(inventory.host.appleUsb, 'ready');
});

test('failed or malformed USB queries never become a connected phone', async () => {
  for (const output of ['invalid', '{}', '[{"udid":"a"}]']) {
    assert.equal((await probe('running', output)).inventory.status, 'unavailable');
  }
  for (const state of ['missing', 'stopped', 'unknown']) {
    const { inventory } = await probe(state, '', { code:1, stderr:'' });
    assert.equal(inventory.status, 'unavailable');
    assert.equal(inventory.host.appleService, state);
    assert.deepEqual(inventory.devices, []);
    if (state === 'unknown') assert.match(inventory.detail, /Apple USB/);
  }
});
