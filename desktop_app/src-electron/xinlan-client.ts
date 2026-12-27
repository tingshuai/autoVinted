import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { XinlanClient } from './model.js';

const execute = promisify(execFile);
const probe = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$product = -join (0x5fc3,0x84dd | ForEach-Object { [char]$_ })
$publisher = $product + (-join (0x6570,0x636e | ForEach-Object { [char]$_ }))
$running = @(Get-Process -Name BHMailer -ErrorAction SilentlyContinue)
function Find-RunningXinlanPath($process) {
  if ($process.Path) { return $process.Path }
  try {
    if (!('AutoVintedProcessPath' -as [type])) {
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AutoVintedProcessPath {
    [DllImport("kernel32.dll")]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder result, ref uint length);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    public static string Read(uint processId) {
        const uint ProcessQueryLimitedInformation = 0x1000;
        IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, processId);
        if (handle == IntPtr.Zero) return null;
        try {
            StringBuilder result = new StringBuilder(32768);
            uint length = (uint)result.Capacity;
            return QueryFullProcessImageName(handle, 0, result, ref length) ? result.ToString() : null;
        } finally {
            CloseHandle(handle);
        }
    }
}
'@
    }
    [AutoVintedProcessPath]::Read($process.Id)
  } catch {
    # An inaccessible or exited process cannot confirm which executable is running.
  }
}
$runningPaths = @($running | ForEach-Object { Find-RunningXinlanPath $_ } | Where-Object { $_ })
function Find-InstalledXinlan {
  foreach ($hive in 'CurrentUser','LocalMachine') {
    foreach ($view in 'Registry64','Registry32') {
      $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      try {
        $app = $root.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\App Paths\BHMailer.exe')
        if ($app) { try { $app.GetValue('') } finally { $app.Dispose() } }
        $uninstall = $root.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall')
        if (!$uninstall) { continue }
        try {
          foreach ($key in $uninstall.GetSubKeyNames()) {
            $entry = $uninstall.OpenSubKey($key)
            if (!$entry) { continue }
            try {
              if ($entry.GetValue('DisplayName') -notmatch "BHMailer|$product") { continue }
              $directory = ([string]$entry.GetValue('InstallLocation')).Trim().Trim('"')
              if ($directory) { [IO.Path]::Combine($directory, 'BHMailer.exe') }
              if ([string]$entry.GetValue('DisplayIcon') -match '^\s*"?(.+?\.exe)"?(?:\s*,\s*-?\d+)?\s*$') { $Matches[1] }
            } finally { $entry.Dispose() }
          }
        } finally { $uninstall.Dispose() }
      } finally { $root.Dispose() }
    }
  }
}
$requested = $env:AUTOVINTED_IOS_XINLAN_CANDIDATE
$candidates = if ($requested) { @($requested) } else { $runningPaths + @(Find-InstalledXinlan) }
$valid = @(
  foreach ($file in ($candidates | Where-Object { $_ } | Sort-Object -Unique)) {
    if (![IO.Path]::IsPathRooted($file) -or [IO.Path]::GetFileName($file) -ine 'BHMailer.exe') { continue }
    $installed = Get-Item -LiteralPath $file -ErrorAction SilentlyContinue
    if (!$installed -or $installed.PSIsContainer) { continue }
    $signature = Get-AuthenticodeSignature -LiteralPath $installed.FullName
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne $publisher) { continue }
    @{ path = $installed.FullName; version = $installed.VersionInfo.FileVersion;
       running = ($runningPaths -contains $installed.FullName) }
  }
)
@{ candidates = $valid; processPathUnavailable = ($running.Count -ne $runningPaths.Count) } |
  ConvertTo-Json -Depth 4 -Compress
`, 'utf16le').toString('base64');

export async function locateXinlanClient(selected?: string): Promise<XinlanClient | null> {
  const env: NodeJS.ProcessEnv = { ...process.env, AUTOVINTED_IOS_XINLAN_CANDIDATE: selected ?? '' };
  // Windows PowerShell needs its own modules when the workbench starts from PowerShell 7.
  delete env.PSModulePath;
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', probe], {
    windowsHide: true, timeout: 15000, maxBuffer: 128 * 1024,
    env,
  }).catch(() => { throw new Error('暂时无法核验本机心蓝客户端'); });
  const result = JSON.parse(stdout) as { candidates: XinlanClient[]; processPathUnavailable: boolean };
  const matches = new Map(result.candidates.map(client => [client.path.toLowerCase(), client]));
  const running = [...matches.values()].filter(client => client.running);
  if (running.length === 1) return running[0];
  if (matches.size > 1) throw new Error('发现多个已签名的心蓝安装，请选择要使用的程序');
  const client = [...matches.values()][0];
  if (selected && (!client || !path.isAbsolute(client.path))) throw new Error('请选择带有心蓝数据有效签名的 BHMailer.exe');
  return client ? { ...client, running: result.processPathUnavailable ? null : client.running } : null;
}
