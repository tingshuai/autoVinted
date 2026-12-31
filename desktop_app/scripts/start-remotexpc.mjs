// The elevated host owns the registry. Each phone owns a separate tunnel process.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const script = fileURLToPath(import.meta.url);
const root = path.dirname(script);
const installationRoot = path.basename(root) === 'ios-tools' ? path.dirname(root) : root;
const installationId = createHash('sha256').update(installationRoot.toLowerCase()).digest('hex').slice(0, 12);
const statePath = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'AutoVinted', 'ios-connection', installationId + '.state.json') : null;
const driver = path.join(root, 'appium-home', 'node_modules', 'appium-xcuitest-driver');
const deviceWorker = process.argv[2] === '--device-worker';
const shutdown = new AbortController();
let stopping = false;
let stop;
const stopped = new Promise(resolve => {
  stop = () => { stopping = true; shutdown.abort(); resolve(); };
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
if (deviceWorker) {
  process.once('disconnect', stop);
  process.on('message', message => { if (message?.type === 'stop') stop(); });
}

const { TunnelCreator } = await import(pathToFileURL(path.join(driver, 'scripts', 'autovinted-tunnel-api.mjs')));
// The pinned RemoteXPC package exports an ESM import entry only. require.resolve
// selects CommonJS conditions and fails before the connection host can start.
const { createUsbmux, discoverServices, servicesToCatalog } = await import(pathToFileURL(path.join(driver, 'node_modules', 'appium-ios-remotexpc', 'build', 'src', 'index.js')));
const { getOSVersion, getDeviceInfo } = await import(pathToFileURL(path.join(driver, 'node_modules', 'appium-ios-device', 'build', 'lib', 'utilities.js')));

if (process.argv.includes('--check-tools')) {
  if (![TunnelCreator, createUsbmux, getOSVersion, getDeviceInfo, discoverServices, servicesToCatalog].every(value => typeof value === 'function')) {
    throw new Error('Bundled iOS connection exports are incomplete');
  }
  console.log('PASS bundled RemoteXPC connection imports');
  process.exit(0);
}

async function listUsbDevices() {
  const mux = await createUsbmux();
  try { return await mux.listDevices(); }
  finally { await mux.close(); }
}

async function inventoryWhileRunning() {
  let interrupted;
  const cancelled = new Promise(resolve => {
    interrupted = () => resolve(null);
    shutdown.signal.addEventListener('abort', interrupted, { once: true });
    if (shutdown.signal.aborted) interrupted();
  });
  try { return await Promise.race([listUsbDevices(), cancelled]); }
  finally { shutdown.signal.removeEventListener('abort', interrupted); }
}

async function send(value) {
  if (!process.connected || stopping) throw new Error('Tunnel registry owner disconnected');
  await new Promise((resolve, reject) => process.send(value, error => error ? reject(error) : resolve()));
}

async function runDeviceWorker(udid) {
  if (!udid || !process.connected) throw new Error('A tunnel worker requires its owning registry and assigned UDID');
  const creator = new TunnelCreator();
  try {
    const devices = (await listUsbDevices()).filter(device =>
      device.Properties.ConnectionType === 'USB' && device.Properties.SerialNumber === udid);
    if (stopping) return;
    if (devices.length !== 1) throw new Error('Assigned USB phone is not uniquely connected');
    const [version, info] = await Promise.all([getOSVersion(udid), getDeviceInfo(udid)]);
    if (stopping) return;
    if (!['18.1.1', '18.5'].includes(version) || info.ProductType !== 'iPhone12,1') {
      await send({ type: 'unsupported', udid });
      return;
    }
    const device = devices[0];
    const result = await creator.createUsbTunnelForDevice(device);
    if (stopping) return;
    result.registerOnDead(reason => {
      void send({ type: 'dead', udid, reason: String(reason) }).catch(() => {}).finally(stop);
    });
    const services = await discoverServices(udid, result.tunnel.Address, result.tunnel.RsdPort);
    if (stopping) return;
    const now = Date.now();
    await send({ type: 'ready', udid, entry: {
      udid, deviceId: device.DeviceID, address: result.tunnel.Address, rsdPort: result.tunnel.RsdPort,
      services: servicesToCatalog(services), connectionType: device.Properties.ConnectionType,
      productId: device.Properties.ProductID, createdAt: now, lastUpdated: now, catalogUpdatedAt: now,
    } });
    await stopped;
  } finally {
    // TunnelManager is process-local: cleanup cannot close another phone's tunnel.
    await creator.cleanup();
  }
}

if (deviceWorker) {
  try { await runDeviceWorker(process.argv[3]); }
  catch (error) { console.error('iOS tunnel worker failed:', error.message); process.exitCode = 1; }
  process.exit(process.exitCode ?? 0);
}

const creator = new TunnelCreator();
creator.tunnelRegistryPort = 43000;
try { await creator.startRegistryServer(); }
catch (error) {
  console.error('iOS connection registry failed:', error.message);
  process.exit(error.code === 'EADDRINUSE' ? 98 : 1);
}

const workers = new Map();
const retries = new Map();
const unsupported = new Set();
const deviceStates = new Map();
let stateWrite = Promise.resolve();
function recordDeviceState(udid, phase, code = null) {
  if (!statePath) return;
  deviceStates.set(udid.toLowerCase(), { phase, code, updatedAt: Date.now() });
  stateWrite = stateWrite.catch(() => {}).then(async () => {
    await mkdir(path.dirname(statePath), { recursive: true });
    const temporary = statePath + '.' + process.pid + '.tmp';
    await writeFile(temporary, JSON.stringify({ hostPid: process.pid, devices: Object.fromEntries(deviceStates) }));
    await rename(temporary, statePath);
  }).catch(error => console.error('iOS connection status could not be saved:', error.message));
}
if (statePath) {
  stateWrite = mkdir(path.dirname(statePath), { recursive: true })
    .then(() => writeFile(statePath, JSON.stringify({ hostPid: process.pid, devices: {} })))
    .catch(error => console.error('iOS connection status could not be initialized:', error.message));
}

function stopWorker(worker) {
  if (worker.stopping) return;
  worker.stopping = true;
  clearTimeout(worker.timer);
  creator.registryServer.removeTunnelEntry(worker.udid);
  if (worker.child.connected) worker.child.send({ type: 'stop' }, () => {});
  // Keep the UDID reserved until close confirms that the old handshake exited.
  worker.killTimer = setTimeout(() => worker.child.kill(), 2000);
}

function startWorker(device) {
  const udid = device.Properties.SerialNumber;
  recordDeviceState(udid, 'connecting');
  const child = spawn(process.execPath, [script, '--device-worker', udid], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const worker = { udid, child, stopping: false, ready: false, tail: '', timer: undefined, killTimer: undefined };
  workers.set(udid, worker);
  creator.registryServer.markTunnelPending(udid);
  worker.closed = new Promise(resolve => child.once('close', (code, signal) => {
    clearTimeout(worker.timer);
    clearTimeout(worker.killTimer);
    if (workers.get(udid) === worker) {
      creator.registryServer.removeTunnelEntry(udid);
      workers.delete(udid);
    }
    if (!stopping && !unsupported.has(udid)) {
      const failures = (retries.get(udid)?.failures ?? 0) + 1;
      retries.set(udid, { failures, at: Date.now() + Math.min(300000, 5000 * 2 ** Math.min(failures - 1, 6)) });
      const codeMatch = worker.tail.match(/\b(EACCES|ENETUNREACH|ETIMEDOUT|ECONNRESET)\b/i);
      recordDeviceState(udid, 'failed', codeMatch?.[1]?.toUpperCase() ?? null);
      if (code !== 0 || signal) console.error(`iOS tunnel worker exited for ${udid}: ${signal ?? code}; ${worker.tail}`);
    }
    resolve();
  }));
  child.stderr.on('data', data => { worker.tail = (worker.tail + data.toString('utf8')).slice(-4096); });
  child.once('error', error => {
    console.error(`iOS tunnel worker could not start for ${udid}:`, error.message);
    stopWorker(worker);
  });
  child.on('message', message => {
    if (stopping || worker.stopping || workers.get(udid) !== worker || message?.udid !== udid) return;
    if (message.type === 'unsupported') {
      unsupported.add(udid);
      recordDeviceState(udid, 'unsupported');
      stopWorker(worker);
    } else if (message.type === 'dead') {
      console.error(`iOS tunnel disconnected for ${udid}:`, message.reason);
      stopWorker(worker);
    } else if (message.type === 'ready' && !worker.ready) {
      const entry = message.entry;
      if (entry?.udid !== udid || typeof entry.address !== 'string' || !entry.address ||
          !Number.isInteger(entry.rsdPort) || entry.rsdPort < 1 || entry.rsdPort > 65535 ||
          !entry.services || typeof entry.services !== 'object' || Array.isArray(entry.services)) {
        console.error(`iOS tunnel worker returned invalid device data for ${udid}`);
        stopWorker(worker);
        return;
      }
      worker.ready = true;
      clearTimeout(worker.timer);
      retries.delete(udid);
      recordDeviceState(udid, 'ready');
      creator.registryServer.upsertReadyEntry(udid, entry);
    }
  });
  worker.timer = setTimeout(() => {
    console.error(`iOS tunnel preparation timed out after 60 seconds for ${udid}`);
    stopWorker(worker);
  }, 60000);
}

try {
  while (!stopping) {
    try {
      const devices = await inventoryWhileRunning();
      if (!devices || stopping) break;
      const connected = new Map(devices.filter(device => device.Properties.ConnectionType === 'USB')
        .map(device => [device.Properties.SerialNumber, device]));
      for (const worker of workers.values()) if (!connected.has(worker.udid)) stopWorker(worker);
      for (const udid of unsupported) if (!connected.has(udid)) unsupported.delete(udid);
      for (const udid of retries.keys()) if (!connected.has(udid)) retries.delete(udid);
      for (const [udid, device] of connected) {
        if (workers.has(udid) || unsupported.has(udid) || (retries.get(udid)?.at ?? 0) > Date.now()) continue;
        startWorker(device);
      }
    } catch (error) { console.error('iOS USB scan failed:', error.message); }
    try { await delay(5000, undefined, { signal: shutdown.signal }); }
    catch (error) { if (!stopping) throw error; }
  }
} finally {
  stopping = true;
  const active = [...workers.values()];
  for (const worker of active) stopWorker(worker);
  await Promise.allSettled(active.map(worker => worker.closed));
  await stateWrite;
  await creator.cleanup();
}
