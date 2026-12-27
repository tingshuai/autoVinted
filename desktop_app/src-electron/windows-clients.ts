import { execFile } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const windowsClients = {
  xinlan: { label: '心蓝邮箱助手', names: ['BHMailer.exe'], override: 'AUTOVINTED_XINLAN_EXE' },
  bitbrowser: { label: '比特浏览器', names: ['比特浏览器.exe', 'BitBrowser.exe'], override: 'BITBROWSER_EXE' },
} as const;
export type WindowsClient = keyof typeof windowsClients;

const execute = promisify(execFile);
const appDirectory = fileURLToPath(new URL('../', import.meta.url));
export const packagedResources = path.basename(appDirectory) === 'app.asar' ? path.dirname(appDirectory) : undefined;
export const nativeScripts = packagedResources ?? path.join(appDirectory, 'scripts');

const nativeCommand = Buffer.from([
  "$ErrorActionPreference = 'Stop'",
  // Windows client defaults to Restricted when every scope is undefined.
  "if (!(Get-ExecutionPolicy -List | Where-Object { $_.ExecutionPolicy -ne 'Undefined' })) {",
  "  Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned -Force",
  "}",
  "$request = ConvertFrom-Json $env:AUTOVINTED_NATIVE_COMMAND",
  "$parameters = @{}",
  "foreach ($parameter in $request.parameters.PSObject.Properties) { $parameters[$parameter.Name] = $parameter.Value }",
  "& $request.script @parameters",
  "if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }",
].join('\n'), 'utf16le').toString('base64');

export function runNativePowerShell(script: string, parameters: Record<string, string>, timeout: number) {
  const env: NodeJS.ProcessEnv = { ...process.env, AUTOVINTED_NATIVE_COMMAND: JSON.stringify({ script: path.join(nativeScripts, script), parameters }) };
  // Windows PowerShell uses its own built-in modules when launched from PowerShell 7.
  delete env.PSModulePath;
  return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', nativeCommand], {
    windowsHide: true, timeout, maxBuffer: 100000, env,
  });
}

export function installedClientPath(client: WindowsClient, location: unknown) {
  if (typeof location !== 'string' || !path.isAbsolute(location)) return;
  const names: readonly string[] = windowsClients[client].names;
  const matches = (filename: string) => names.some(name => name.toLowerCase() === path.basename(filename).toLowerCase());
  if (!matches(location)) return;
  try {
    const resolved = realpathSync(location);
    if (matches(resolved) && statSync(resolved).isFile()) return resolved;
  } catch { /* The installation was removed or is inaccessible. */ }
}

export async function findWindowsClient(client: WindowsClient) {
  const definition = windowsClients[client];
  const saved = installedClientPath(client, savedClientPaths()[client])
    ?? installedClientPath(client, process.env[definition.override]);
  if (process.platform !== 'win32') return { path: saved, running: false };

  const { stdout } = await runNativePowerShell('find-windows-client.ps1', { Client: client }, 15000).catch(() => {
    if (saved) return { stdout: '{"running":[],"installed":[]}' };
    throw new Error(`无法搜索${definition.label}，请在「本机客户端」中选择程序。`);
  });
  const candidates = JSON.parse(stdout) as { running: string[]; installed: string[]; runningPathUnavailable?: boolean };
  // The elevated Xinlan helper verifies the actual process before using its controls.
  const elevatedXinlan = client === 'xinlan' && candidates.runningPathUnavailable === true;
  if (saved) return { path: saved, running: elevatedXinlan || candidates.running.some(file => installedClientPath(client, file)?.toLowerCase() === saved.toLowerCase()) };
  for (const source of [candidates.running, candidates.installed]) {
    const matches = new Map<string, string>();
    for (const filename of source) {
      const valid = installedClientPath(client, filename);
      if (valid) matches.set(valid.toLowerCase(), valid);
    }
    if (matches.size === 1) return { path: matches.values().next().value, running: source === candidates.running || elevatedXinlan };
    if (matches.size > 1) throw new Error(`找到多个${definition.label}，请在「本机客户端」中选择要使用的程序。`);
  }
  return { path: undefined, running: false };
}

export function savedClientPaths(): Partial<Record<WindowsClient, string>> {
  const config = process.env.AUTOVINTED_CLIENTS_CONFIG;
  if (!config) return {};
  try { return JSON.parse(readFileSync(config, 'utf8')) ?? {}; }
  catch { return {}; }
}

export async function requireWindowsClient(client: WindowsClient) {
  const result = await findWindowsClient(client);
  if (!result.path) throw new Error(`未找到${windowsClients[client].label}，请在「本机客户端」中选择程序。`);
  return { path: result.path, running: result.running };
}

export function nativeUiPython() {
  if (packagedResources) return path.join(packagedResources, 'python', 'python.exe');
  return process.env.AUTOVINTED_XINLAN_UI_PYTHON
    ?? (process.env.AUTOVINTED_PYTHON_RUNTIME && path.join(process.env.AUTOVINTED_PYTHON_RUNTIME, 'python.exe'));
}
