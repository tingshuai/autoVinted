const path = require('node:path');

const [utilityPath, runner] = process.argv.slice(2);
const { getConnectedDevices, getDeviceInfo } = require(utilityPath);
const { startInstallationProxyService } = require(path.join(path.dirname(utilityPath), 'services.js'));

async function readWithDeadline(read) {
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('USB device query timed out')), 8000);
    });
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function inspectDevice(udid) {
  const row = { udid };
  try {
    const info = await readWithDeadline(() => getDeviceInfo(udid));
    row.osVersion = info.ProductVersion;
    row.productType = info.ProductType;
  } catch {
    return row;
  }
  if (row.osVersion === '16.6' && runner) {
    let proxy;
    try {
      const apps = await readWithDeadline(async () => {
        proxy = await startInstallationProxyService(udid);
        return proxy.listApplications({ returnAttributes: ['CFBundleIdentifier'] });
      });
      row.legacyWdaInstalled = Boolean(apps[runner]);
    } catch {
      row.legacyWdaInstalled = false;
    } finally {
      proxy?.close();
    }
  }
  return row;
}

readWithDeadline(getConnectedDevices)
  .then(ids => Promise.all(ids.map(udid => inspectDevice(udid).catch(() => ({ udid })))))
  // This short-lived child owns the USB sockets, including any timed-out query.
  .then(rows => process.stdout.write(JSON.stringify(rows), () => process.exit(0)))
  .catch(error => process.stderr.write(error.name, () => process.exit(1)));
