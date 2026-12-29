import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RecorderService } from '../dist-electron/recorder-service.js';
import { getIosDevices } from '../dist-electron/ios-devices.js';
import { nativeUiPython } from '../dist-electron/windows-clients.js';
import runtimeFiles from './python-runtime.cjs';

const { runtime, receipt, digest } = runtimeFiles;
const python = nativeUiPython();
if (python !== path.join(runtime, 'python.exe')) throw new Error('Unexpected development Python path');
const before = await digest(runtime);
execFileSync(python, ['-B', '-c', 'import sys, pywinauto, win32ui, win32cred, comtypes.client; from PIL import ImageGrab; assert sys.flags.isolated and sys.version_info[:3] == (3,13,11)'], {stdio:'inherit'});
const scratch = await mkdtemp(path.resolve(runtime, '../verify-'));
const recorder = new RecorderService({ python, database: path.join(scratch, 'probe.sqlite3'),
  script: fileURLToPath(new URL('../../db/local_service.py', import.meta.url)) });
try {
  await recorder.checkWritable();
  const inventory = await getIosDevices();
  if (inventory.status !== 'ok') throw new Error(inventory.detail);
  if (await digest(runtime) !== before) throw new Error('Python runtime changed during verification');
  await writeFile(receipt, before + '\n');
  console.log(JSON.stringify({python, recorder: 'write/read OK', devices: inventory.devices.length, sha256: before}));
} finally {
  await recorder.stop();
  await rm(scratch, {recursive: true, force: true});
}
