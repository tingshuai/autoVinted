const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

exports.default = async ({ electronPlatformName, arch, appOutDir }) => {
  if (electronPlatformName !== 'win32') return;
  if (arch !== 1) throw new Error('The bundled Windows Python runtime targets x64.');
  const runtime = process.env.AUTOVINTED_PYTHON_RUNTIME;
  if (!runtime || !path.isAbsolute(runtime)) {
    throw new Error('Set AUTOVINTED_PYTHON_RUNTIME to the runtime prepared by scripts/prepare-windows-python.ps1.');
  }
  const destination = path.join(appOutDir, 'resources', 'python');
  await fs.cp(runtime, destination, {
    recursive: true,
    filter: source => path.basename(source) !== '__pycache__',
  });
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
  const ocrTarget = path.join(tools, 'ocr');
  await fs.mkdir(path.join(ocrTarget, 'tessdata'), { recursive: true });
  for (const file of await fs.readdir(ocr)) {
    if (file === 'tesseract.exe' || file.endsWith('.dll')) {
      await fs.copyFile(path.join(ocr, file), path.join(ocrTarget, file));
    }
  }
  for (const file of await fs.readdir(path.join(ocr, 'tessdata'))) {
    if (file.endsWith('.traineddata')) {
      await fs.copyFile(path.join(ocr, 'tessdata', file), path.join(ocrTarget, 'tessdata', file));
    }
  }
  execFileSync(node, [path.join(tools, 'node_modules', 'appium', 'index.js'), '--version'],
    { windowsHide: true, env: { ...process.env, APPIUM_HOME: path.join(tools, 'appium-home') } });
};
