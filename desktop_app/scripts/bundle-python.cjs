const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

exports.default = async ({ electronPlatformName, arch, appOutDir }) => {
  if (electronPlatformName !== 'win32') return;
  const runtime = process.env.AUTOVINTED_IOS_PYTHON_RUNTIME;
  if (arch !== 1 || !runtime || !path.isAbsolute(runtime)) {
    throw new Error('Set AUTOVINTED_IOS_PYTHON_RUNTIME to the prepared Windows x64 embeddable Python directory.');
  }
  const resources = path.join(appOutDir, 'resources');
  const destination = path.join(resources, 'python');
  await fs.cp(runtime, destination, {
    recursive: true,
    filter: source => path.basename(source) !== '__pycache__',
  });
  const modules = (await fs.readdir(destination)).find(filename => /^python\d+\._pth$/.test(filename));
  if (!modules) throw new Error('Missing Python embeddable search-path file');
  const config = path.join(destination, modules);
  const current = await fs.readFile(config, 'utf8');
  if (!current.split(/\r?\n/).includes('..\\automation')) {
    await fs.appendFile(config, '\n..\\automation\n');
  }
  execFileSync(path.join(destination, 'python.exe'), ['-B', '-c',
    'from vinted_automation.runner import execute_action; from vinted_automation.desktop_bridge import dispatch; import sqlite3, ctypes'],
  { windowsHide: true, cwd: resources, stdio: 'inherit' });
};
