const fs = require('node:fs/promises');
const path = require('node:path');
const yaml = require('js-yaml');

async function makeDriverPortable(tools) {
  const home = path.join(tools, 'appium-home');
  const cache = path.join(home, 'node_modules', '.cache', 'appium', 'extensions.yaml');
  const manifest = yaml.load(await fs.readFile(cache, 'utf8'));
  const driver = manifest.drivers?.xcuitest;
  if (manifest.schemaRev !== 4 || driver?.pkgName !== 'appium-xcuitest-driver') {
    throw new Error('Unexpected bundled XCUITest extension manifest.');
  }
  const pkg = JSON.parse(await fs.readFile(path.join(home, 'node_modules', driver.pkgName, 'package.json'), 'utf8'));
  if (pkg.version !== driver.version) throw new Error('Bundled XCUITest driver version mismatch.');
  // With no installPath, this Appium version resolves the driver inside APPIUM_HOME.
  if (Object.hasOwn(driver, 'installPath')) {
    delete driver.installPath;
    await fs.writeFile(cache, yaml.dump(manifest), 'utf8');
  }
}

async function verifyDriver(tools) {
  const home = path.join(tools, 'appium-home');
  const { loadExtensions } = require(path.join(tools, 'node_modules/appium/build/lib/extension'));
  const { driverConfig } = await loadExtensions(home);
  if (driverConfig.getInstallPath('xcuitest') !== path.join(home, 'node_modules', 'appium-xcuitest-driver')) {
    throw new Error('Appium resolved XCUITest outside the installed package.');
  }
  await driverConfig.findMatchingDriver({ platformName: 'iOS', automationName: 'XCUITest' });
}

module.exports = { makeDriverPortable, verifyDriver };
if (require.main === module) verifyDriver(path.resolve(process.argv[2])).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
