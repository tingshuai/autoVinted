import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const appiumHome = process.env.APPIUM_HOME;
if (!appiumHome) throw new Error('APPIUM_HOME is required');
const driverRoot = path.join(appiumHome, 'node_modules', 'appium-xcuitest-driver');
const importDriverModule = (relativePath) => import(pathToFileURL(path.join(driverRoot, relativePath)));
const [{ RemoteXPCFacade }, { connectPort, getConnectedDevices, getOSVersion }] = await Promise.all([
  importDriverModule('build/lib/device/remote-xpc/facade.js'),
  importDriverModule('node_modules/appium-ios-device/build/lib/utilities.js'),
]);

const [udid, expectedVersion, ...options] = process.argv.slice(2);
if (!udid || !expectedVersion) throw new Error('Device ID and expected iOS version are required');
const devices = await getConnectedDevices();
const matches = devices.filter(device => device.toLowerCase() === udid.toLowerCase());
if (matches.length !== 1 || (!options.includes('--explicit-device') && devices.length !== 1)) {
  throw new Error('The selected USB iPhone is no longer the unique paired device');
}
const version = await getOSVersion(udid);
const maintenance = options.includes('--maintenance') && options.includes('--explicit-device');
const legacyUsb = (maintenance ? version.startsWith('16.') : version === '16.6') && options.includes('--explicit-device');
const supportsRemoteXPC = maintenance ? version.startsWith('18.') : ['18.1.1', '18.5'].includes(version);
if (version !== expectedVersion || (!supportsRemoteXPC && !legacyUsb)) {
  throw new Error('The iOS version changed or does not match the verified baseline');
}

const managed = options.includes('--runner-bundle');
const runnerBundleId = managed ? options[options.indexOf('--runner-bundle') + 1] :
  'com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner.xctrunner';
if (!/^(?:[A-Za-z0-9-]+\.)+WebDriverAgentRunner\.xctrunner$/.test(runnerBundleId)) {
  throw new Error('Invalid WDA runner bundle identifier');
}
const productBundleId = runnerBundleId.slice(0, -'.xctrunner'.length);
const targetBundleId = managed ? 'com.apple.Preferences' : 'com.vinted.qa.FG3WQSHC46.TrustCheck';
const logger = { debug() {}, info() {}, warn() {}, error() {} };

function legacyForwarder(port) {
  const connections = new Set();
  const server = net.createServer(socket => {
    connections.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => connections.delete(socket));
    void connectPort(udid, port).then(peer => {
      if (socket.destroyed) { peer.destroy(); return; }
      socket.once('close', () => peer.destroy());
      peer.on('error', () => socket.destroy());
      peer.once('close', () => socket.destroy());
      socket.pipe(peer).pipe(socket);
    }).catch(() => socket.destroy());
  });
  return {
    server,
    start: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    }),
    stop: () => new Promise(resolve => {
      for (const socket of connections) socket.destroy();
      server.close(resolve);
    }),
  };
}

function legacyRunner() {
  const tool = process.env.VINTED_GO_IOS_EXECUTABLE;
  if (!tool || !path.isAbsolute(tool)) throw new Error('The legacy USB XCTest tool is not configured');
  let child;
  let finished;
  let diagnostic = '';
  return {
    run() {
      child = spawn(tool, ['runwda', `--udid=${udid}`, `--bundleid=${runnerBundleId}`,
        `--testrunnerbundleid=${runnerBundleId}`, '--xctestconfig=WebDriverAgentRunner.xctest',
        '--env=USE_PORT=8100', `--env=WDA_PRODUCT_BUNDLE_IDENTIFIER=${productBundleId}`],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      // Keep a bounded startup tail so exit code 1 is diagnosable. The command
      // only starts the already installed runner; no account credentials enter it.
      const remember = data => { diagnostic = (diagnostic + data.toString('utf8')).slice(-6000); };
      child.stdout.on('data', remember);
      child.stderr.on('data', remember);
      finished = new Promise((resolve, reject) => {
        child.once('close', (status, signal) => resolve({ status: status ?? signal, detail: diagnostic }));
        child.once('error', reject);
      });
      return finished;
    },
    async close() {
      if (child && child.exitCode === null && child.signalCode === null) child.kill();
      await finished?.catch(() => {});
    },
  };
}

const facade = legacyUsb ? null : new RemoteXPCFacade(udid, version, logger, true);
const openForwarder = async port => legacyUsb ? legacyForwarder(port) : facade.createDevicePortForwarder(0, port);
const XCTestRunner = legacyUsb ? null : await facade.getXCTestRunner();
const runner = legacyUsb ? legacyRunner() : new XCTestRunner({
  udid, testRunnerBundleId: runnerBundleId, appUnderTestBundleId: targetBundleId,
  // RemoteXPC uses the last component as the PlugIns/*.xctest directory name.
  xctestBundleId: productBundleId, timeoutMs: 8 * 60 * 60 * 1000,
  launchEnvironment: { USE_PORT: '8100', WDA_PRODUCT_BUNDLE_IDENTIFIER: productBundleId },
  killExisting: true, testType: 'ui',
});

let stopping = false;
const stopRequested = new Promise((resolve) => {
  const stop = () => {
    stopping = true;
    resolve();
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (data) => {
    if (data.includes('stop')) stop();
  });
  process.stdin.once('end', stop);
  process.stdin.once('error', stop);
  process.stdin.resume();
});

let ready = false;
let forwarder;
let amgForwarder;
try {
  process.stdout.write('WAITING\n');
  forwarder = await openForwarder(8100);
  await forwarder.start();
  const localPort = forwarder.server.address().port;
  let amgPort;
  if (options.includes('--forward-amg')) {
    amgForwarder = await openForwarder(8080);
    await amgForwarder.start();
    amgPort = amgForwarder.server.address().port;
  }
  const runnerFinished = runner.run().then(
    (result) => ({ ok: true, status: result.status, detail: result.detail }),
    (error) => ({ ok: false, error: `${error.name}: ${error.message}` }),
  );
  const deadline = Date.now() + 60_000;
  let lastHeartbeat = 0;
  while (!stopping && Date.now() < deadline) {
    const finished = await Promise.race([runnerFinished, new Promise((resolve) => setTimeout(() => resolve(null), 350))]);
    if (finished) throw new Error(finished.ok ? `XCTest runner ended (${finished.status}) before WDA became ready: ${finished.detail ?? ''}` : finished.error);
    if (Date.now() - lastHeartbeat > 900) {
      process.stdout.write('WAITING\n');
      lastHeartbeat = Date.now();
    }
    try {
      const response = await fetch(`http://127.0.0.1:${localPort}/status`, { signal: AbortSignal.timeout(900) });
      if (response.ok && (await response.json()).value?.ready === true) {
        ready = true;
        process.stdout.write(`READY ${localPort}${amgPort ? ` ${amgPort}` : ''}\n`);
        break;
      }
    } catch {}
  }
  if (!ready) throw new Error('WDA did not become ready within 60 seconds');
  await Promise.race([stopRequested, runnerFinished.then((result) => {
    if (!stopping) throw new Error(result.ok ? `XCTest runner ended (${result.status}): ${result.detail ?? ''}` : result.error);
  })]);
} catch (error) {
  process.stderr.write(`${error.name}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
  await runner.close().catch(() => {});
  await amgForwarder?.stop().catch(() => {});
  await forwarder?.stop().catch(() => {});
}
