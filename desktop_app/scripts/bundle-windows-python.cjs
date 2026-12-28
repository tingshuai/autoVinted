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
};
