// Direct release packaging: copy resources and apply required portability transforms.
// This hook generates the distributable without running release validation commands.
const fs = require('node:fs/promises');
const path = require('node:path');
const yaml = require('js-yaml');

exports.default = async ({ appOutDir }) => {
  const resources = path.join(appOutDir, 'resources');
  const runtime = path.resolve(__dirname, '../runtime/python');
  await fs.cp(runtime, path.join(resources, 'python'), {
    recursive: true, filter: source => path.basename(source) !== '__pycache__',
  });
  const source = process.env.AUTOVINTED_IOS_TOOLCHAIN || 'D:\\CodexData\\CodexDownloads\\vinted-windows';
  const node = process.env.AUTOVINTED_IOS_NODE || 'D:\\Program Files\\nodejs\\node.exe';
  const ocr = process.env.AUTOVINTED_IOS_OCR || 'D:\\CodexData\\CodexDownloads\\vinted-ocr\\env';
  const tools = path.join(resources, 'ios-tools');
  await fs.cp(path.join(source, 'appium-home'), path.join(tools, 'appium-home'), { recursive: true, dereference: true });
  await fs.cp(path.join(source, 'node_modules'), path.join(tools, 'node_modules'), { recursive: true, dereference: true });
  await fs.copyFile(node, path.join(tools, 'node.exe'));

  const extensions = path.join(tools, 'appium-home/node_modules/.cache/appium/extensions.yaml');
  const manifest = yaml.load(await fs.readFile(extensions, 'utf8'));
  delete manifest.drivers.xcuitest.installPath;
  await fs.writeFile(extensions, yaml.dump(manifest), 'utf8');

  const legacy = process.env.AUTOVINTED_GO_IOS || 'D:\\CodexData\\CodexDownloads\\go-ios-1.3.2\\bin\\ios.exe';
  await fs.copyFile(legacy, path.join(tools, 'ios.exe'));
  await fs.copyFile(path.join(__dirname, 'go-ios.LICENSE'), path.join(tools, 'go-ios.LICENSE'));
  for (const file of ['ios-connection.ps1', 'ios-apple-usb.ps1', 'ios-connection-host.py']) {
    await fs.copyFile(path.join(__dirname, file), path.join(resources, file));
  }
  await fs.copyFile(path.join(__dirname, 'start-remotexpc.mjs'), path.join(tools, 'start-remotexpc.mjs'));
  const driverScripts = path.join(tools, 'appium-home/node_modules/appium-xcuitest-driver/scripts');
  const tunnel = await fs.readFile(path.join(driverScripts, 'tunnel-creation.mjs'), 'utf8');
  await fs.writeFile(path.join(driverScripts, 'autovinted-tunnel-api.mjs'), tunnel.replace('await main();', 'export { TunnelCreator };'));
  const windowsBackend = path.join(driverScripts, '../node_modules/appium-ios-tuntap/lib/src/platform/windows.js');
  const { patchWindowsTunnel } = require('./ios-windows-tunnel.cjs');
  await fs.writeFile(windowsBackend, patchWindowsTunnel(await fs.readFile(windowsBackend, 'utf8')));
  const ocrTarget = path.join(tools, 'ocr');
  await fs.mkdir(ocrTarget, { recursive: true });
  for (const file of await fs.readdir(ocr)) {
    if (file === 'tesseract.exe' || file.endsWith('.dll')) {
      await fs.copyFile(path.join(ocr, file), path.join(ocrTarget, file));
    }
  }
  await fs.cp(path.join(ocr, 'tessdata'), path.join(ocrTarget, 'tessdata'), { recursive: true });
};
