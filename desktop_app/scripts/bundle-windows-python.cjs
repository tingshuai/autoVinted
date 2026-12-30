const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

exports.default = async ({ electronPlatformName, arch, appOutDir }) => {
  if (electronPlatformName !== 'win32') return;
  if (arch !== 1) throw new Error('The bundled Windows Python runtime targets x64.');
  const { runtime, receipt, digest } = require('./python-runtime.cjs');
  const verified = await fs.readFile(receipt, 'utf8').catch(() => '');
  if (verified.trim() !== await digest(runtime)) throw new Error('Run npm run verify:python for the current project runtime.');
  const destination = path.join(appOutDir, 'resources', 'python');
  await fs.cp(runtime, destination, {
    recursive: true,
    filter: source => path.basename(source) !== '__pycache__',
  });
  if (await digest(destination) !== verified.trim()) throw new Error('Packaged Python differs from verified development runtime.');
  await fs.access(path.join(destination, 'mfc140u.dll'));
  execFileSync(path.join(destination, 'python.exe'), ['-B', '-c',
    'from pathlib import Path; from PIL import ImageGrab; import sys, comtypes.client, pywinauto, win32api, win32cred, win32ui; assert sys.version_info[:3] == (3, 13, 11) and sys.flags.isolated and pywinauto.__version__ == "0.6.9"; assert Path(win32api.GetModuleFileName(win32api.GetModuleHandle("mfc140u.dll"))).parent == Path(sys.executable).parent'],
  { windowsHide: true, stdio: 'inherit' });

  const source = process.env.AUTOVINTED_IOS_TOOLCHAIN || 'D:\\CodexData\\CodexDownloads\\vinted-windows';
  const node = process.env.AUTOVINTED_IOS_NODE || 'D:\\Program Files\\nodejs\\node.exe';
  const ocr = process.env.AUTOVINTED_IOS_OCR || 'D:\\CodexData\\CodexDownloads\\vinted-ocr\\env';
  const tools = path.join(appOutDir, 'resources', 'ios-tools');
  await fs.cp(path.join(source, 'appium-home'), path.join(tools, 'appium-home'), { recursive: true, dereference: true });
  await fs.cp(path.join(source, 'node_modules'), path.join(tools, 'node_modules'), { recursive: true, dereference: true });
  await fs.copyFile(node, path.join(tools, 'node.exe'));
  await require('./packaged-xcuitest.cjs').makeDriverPortable(tools);
  execFileSync(path.join(tools, 'node.exe'), [path.join(__dirname, 'packaged-xcuitest.cjs'), tools],
    { windowsHide: true, env: { ...process.env, APPIUM_HOME: path.join(tools, 'appium-home') } });
  const legacy = process.env.AUTOVINTED_GO_IOS || 'D:\\CodexData\\CodexDownloads\\go-ios-1.3.2\\bin\\ios.exe';
  await fs.copyFile(legacy, path.join(tools, 'ios.exe'));
  await fs.copyFile(path.join(__dirname, 'go-ios.LICENSE'), path.join(tools, 'go-ios.LICENSE'));
  const { createHash } = require('node:crypto');
  const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  if (await hash(legacy) !== await hash(path.join(tools, 'ios.exe'))) throw new Error('Packaged go-ios differs from the source.');
  execFileSync(path.join(tools, 'ios.exe'), ['version'], { windowsHide: true, stdio: 'inherit' });
  await fs.copyFile(path.join(__dirname, 'ios-connection.ps1'), path.join(appOutDir, 'resources', 'ios-connection.ps1'));
  await fs.copyFile(path.join(__dirname, 'ios-apple-usb.ps1'), path.join(appOutDir, 'resources', 'ios-apple-usb.ps1'));
  await fs.copyFile(path.join(__dirname, 'ios-connection-host.py'), path.join(appOutDir, 'resources', 'ios-connection-host.py'));
  await fs.copyFile(path.join(__dirname, 'start-remotexpc.mjs'), path.join(tools, 'start-remotexpc.mjs'));
  // Reuse the pinned driver's tunnel management, with its CLI entry point removed.
  const driverScripts = path.join(tools, 'appium-home', 'node_modules', 'appium-xcuitest-driver', 'scripts');
  const tunnelSource = await fs.readFile(path.join(driverScripts, 'tunnel-creation.mjs'), 'utf8');
  if (tunnelSource.split('await main();').length !== 2) throw new Error('Unexpected XCUITest tunnel CLI. Review its API before packaging.');
  await fs.writeFile(path.join(driverScripts, 'autovinted-tunnel-api.mjs'), tunnelSource.replace('await main();', 'export { TunnelCreator };'));
  const windowsBackend = path.join(driverScripts, '..', 'node_modules', 'appium-ios-tuntap', 'lib', 'src', 'platform', 'windows.js');
  const { patchWindowsTunnel } = require('./ios-windows-tunnel.cjs');
  await fs.writeFile(windowsBackend, patchWindowsTunnel(await fs.readFile(windowsBackend, 'utf8')));
  execFileSync(node, [path.join(tools, 'start-remotexpc.mjs'), '--check-tools'], { windowsHide: true });
  const ocrTarget = path.join(tools, 'ocr');
  await fs.mkdir(ocrTarget, { recursive: true });
  for (const file of await fs.readdir(ocr)) {
    if (file === 'tesseract.exe' || file.endsWith('.dll')) {
      await fs.copyFile(path.join(ocr, file), path.join(ocrTarget, file));
    }
  }
  await fs.cp(path.join(ocr, 'tessdata'), path.join(ocrTarget, 'tessdata'), { recursive: true });
  await fs.access(path.join(ocrTarget, 'tessdata', 'configs', 'tsv'));
  await fs.access(path.join(ocrTarget, 'tessdata', 'chi_sim.traineddata'));
  execFileSync(node, [path.join(tools, 'node_modules', 'appium', 'index.js'), '--version'],
    { windowsHide: true, env: { ...process.env, APPIUM_HOME: path.join(tools, 'appium-home') } });
};
