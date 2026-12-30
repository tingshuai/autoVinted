// Run by the per-user elevated task using the bundled Node and XCUITest tools.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';

const root = path.dirname(fileURLToPath(import.meta.url));
const driver = path.join(root, 'appium-home', 'node_modules', 'appium-xcuitest-driver');
const { TunnelCreator } = await import(pathToFileURL(path.join(driver, 'scripts', 'autovinted-tunnel-api.mjs')));
const require = createRequire(path.join(driver, 'package.json'));
const { createUsbmux } = await import(pathToFileURL(require.resolve('appium-ios-remotexpc')));
const { getOSVersion, getDeviceInfo } = await import(pathToFileURL(path.join(driver, 'node_modules', 'appium-ios-device', 'build', 'lib', 'utilities.js')));

const creator = new TunnelCreator();
creator.tunnelRegistryPort = 43000;
await creator.startRegistryServer();
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; });

try {
  while (!stopping) {
    try {
      const mux = await createUsbmux();
      let devices;
      try { devices = await mux.listDevices(); } finally { await mux.close(); }
      for (const device of devices) {
        const udid = device.Properties.SerialNumber;
        if (device.Properties.ConnectionType !== 'USB' || creator.registryServer.getRegistry().tunnels[udid]) continue;
        try {
          const [version, info] = await Promise.all([getOSVersion(udid), getDeviceInfo(udid)]);
          if (version !== '18.5' || info.ProductType !== 'iPhone12,1') continue;
          const tunnel = await creator.createUsbTunnelForDevice(device);
          creator.attachTunnelRegistryLifecycleWatch(tunnel, async () => {
            // The registry removes disconnected devices. The next scan reconnects them.
          });
          await creator.publishDiscoveredTunnelEntry(tunnel);
        } catch (error) {
          console.error('iOS tunnel preparation failed:', error.message);
        }
      }
    } catch (error) {
      console.error('iOS USB scan failed:', error.message);
    }
    await delay(5000);
  }
} finally {
  await creator.cleanup();
}
