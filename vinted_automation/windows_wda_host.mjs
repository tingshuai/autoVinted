import path from 'node:path';
import { pathToFileURL } from 'node:url';

const appiumHome = process.env.APPIUM_HOME;
if (!appiumHome) throw new Error('APPIUM_HOME is required');
const driverRoot = path.join(appiumHome, 'node_modules', 'appium-xcuitest-driver');
const importDriverModule = (relativePath) => import(pathToFileURL(path.join(driverRoot, relativePath)));
const [{ RemoteXPCFacade }, { getConnectedDevices, getOSVersion }] = await Promise.all([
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
if (version !== expectedVersion || version !== '18.5') {
  throw new Error('The iOS version changed or does not match the verified baseline');
}

const runnerBundleId = 'com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner.xctrunner';
const productBundleId = 'com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner';
const targetBundleId = 'com.vinted.qa.FG3WQSHC46.TrustCheck';
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const facade = new RemoteXPCFacade(udid, version, logger, true);
const XCTestRunner = await facade.getXCTestRunner();
const forwarder = await facade.createDevicePortForwarder(0, 8100);
await forwarder.start();
const localPort = forwarder.server.address().port;

const runner = new XCTestRunner({
  udid,
  testRunnerBundleId: runnerBundleId,
  appUnderTestBundleId: targetBundleId,
  // The package uses the last component as the PlugIns/*.xctest directory name.
  xctestBundleId: productBundleId,
  timeoutMs: 8 * 60 * 60 * 1000,
  launchEnvironment: {
    USE_PORT: '8100',
    WDA_PRODUCT_BUNDLE_IDENTIFIER: productBundleId,
  },
  killExisting: true,
  testType: 'ui',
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

const runnerFinished = runner.run().then(
  (result) => ({ ok: true, status: result.status }),
  (error) => ({ ok: false, error: `${error.name}: ${error.message}` }),
);

let ready = false;
let amgForwarder;
try {
  let amgPort;
  if (options.includes('--forward-amg')) {
    amgForwarder = await facade.createDevicePortForwarder(0, 8080);
    await amgForwarder.start();
    amgPort = amgForwarder.server.address().port;
  }
  const deadline = Date.now() + 60_000;
  let lastHeartbeat = 0;
  while (!stopping && Date.now() < deadline) {
    const finished = await Promise.race([runnerFinished, new Promise((resolve) => setTimeout(() => resolve(null), 350))]);
    if (finished) throw new Error(finished.ok ? `XCTest runner ended (${finished.status}) before WDA became ready` : finished.error);
    if (Date.now() - lastHeartbeat > 900) {
      process.stdout.write('WAITING\n');
      lastHeartbeat = Date.now();
    }
    try {
      const response = await fetch(`http://127.0.0.1:${localPort}/status`, { signal: AbortSignal.timeout(900) });
      if (response.ok) {
        ready = true;
        process.stdout.write(`READY ${localPort}${amgPort ? ` ${amgPort}` : ''}\n`);
        break;
      }
    } catch {}
  }
  if (!ready) throw new Error('WDA did not become ready within 60 seconds');
  await Promise.race([stopRequested, runnerFinished.then((result) => {
    if (!stopping) throw new Error(result.ok ? `XCTest runner ended (${result.status})` : result.error);
  })]);
} catch (error) {
  process.stderr.write(`${error.name}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
  await runner.close().catch(() => {});
  await amgForwarder?.stop().catch(() => {});
  await forwarder.stop().catch(() => {});
}
