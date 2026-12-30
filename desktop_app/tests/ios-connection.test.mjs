import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import test from 'node:test';
import { iosTunnelReady } from '../dist-electron/ios-connection.js';

test('Apple service detection separates installation, stopped service and query failure', { skip: process.platform !== 'win32' }, () => {
  const command = `
    $ErrorActionPreference='Stop'
    function Get-Service {
      if ($env:IOS_TEST_SERVICE -eq 'error') { throw 'Service query denied' }
      if ($env:IOS_TEST_SERVICE -ne 'missing') {
        [PSCustomObject]@{ Name='Apple Mobile Device Service'; Status=$env:IOS_TEST_SERVICE }
      }
    }
    function Get-ScheduledTask { }
    & $env:IOS_TEST_SCRIPT -Action Check
  `;
  const run = service => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, stdio: 'pipe',
    env: { ...process.env, IOS_TEST_SERVICE: service, IOS_TEST_SCRIPT: path.resolve('scripts/ios-connection.ps1') },
  });
  assert.equal(JSON.parse(run('missing')).appleService, 'missing');
  assert.equal(JSON.parse(run('Stopped')).appleService, 'stopped');
  assert.equal(JSON.parse(run('Running')).appleService, 'running');
  assert.throws(() => run('error'));
});

test('RemoteXPC readiness requires a real tunnel address and RSD port', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  fetch.mock.mockImplementation(async () => Response.json({ status: 'OK', tunnels: {} }));
  assert.equal(await iosTunnelReady('test-phone'), false);
  fetch.mock.mockImplementation(async () => Response.json({ address: 'fd00::1', rsdPort: 58783 }));
  assert.equal(await iosTunnelReady('test-phone'), true);
  fetch.mock.mockImplementation(async () => Response.json({ address: 'fd00::1', rsdPort: 58783 }, { status: 404 }));
  assert.equal(await iosTunnelReady('test-phone'), false);
  fetch.mock.mockImplementation(async () => { throw new Error('offline'); });
  assert.equal(await iosTunnelReady('test-phone'), false);
});

test('first-use registration uses bundled paths, the current user and a hidden on-demand task', { skip: process.platform !== 'win32' }, t => {
  const directory = mkdtempSync('D:/CodexData/CodexDownloads/ios task test-');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tools = path.join(directory, 'ios-tools');
  mkdirSync(tools);
  writeFileSync(path.join(tools, 'node.exe'), 'fixture');
  writeFileSync(path.join(tools, 'start-remotexpc.mjs'), 'fixture');
  const script = path.join(directory, 'ios-connection.ps1');
  copyFileSync('scripts/ios-connection.ps1', script);
  const resultFile = path.join(directory, 'registered.json');
  const command = `
    $ErrorActionPreference='Stop'
    function Get-Service { [PSCustomObject]@{ Status='Running' } }
    function Get-ScheduledTask { }
    function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory) [PSCustomObject]@{Execute=$Execute;Argument=$Argument;WorkingDirectory=$WorkingDirectory} }
    function New-ScheduledTaskPrincipal { param($UserId,$LogonType,$RunLevel) [PSCustomObject]@{UserId=$UserId;LogonType=$LogonType;RunLevel=$RunLevel} }
    function New-ScheduledTaskSettingsSet { param($ExecutionTimeLimit,[switch]$AllowStartIfOnBatteries,[switch]$DontStopIfGoingOnBatteries,$MultipleInstances) [PSCustomObject]@{MultipleInstances=$MultipleInstances} }
    function Register-ScheduledTask { param($TaskName,$Action,$Principal,$Settings,$Description,[switch]$Force)
      [PSCustomObject]@{TaskName=$TaskName;Action=$Action;Principal=$Principal;Settings=$Settings} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $env:IOS_TEST_RESULT -Encoding UTF8
    }
    function Start-ScheduledTask { param($TaskName) $TaskName | Set-Content -LiteralPath ($env:IOS_TEST_RESULT + '.started') }
    & $env:IOS_TEST_SCRIPT -Action Register
  `;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: 'pipe', env: { ...process.env, IOS_TEST_SCRIPT: script, IOS_TEST_RESULT: resultFile },
  });
  const result = JSON.parse(readFileSync(resultFile, 'utf8').replace(/^\uFEFF/, ''));
  assert.match(result.TaskName, /^AutoVinted-RemoteXPC-Desktop-S-1-/);
  assert.ok(result.Action.Argument.includes('"' + script + '"'));
  assert.ok(result.Action.Argument.includes('-WindowStyle Hidden'));
  assert.equal(result.Action.WorkingDirectory, tools);
  assert.equal(result.Principal.LogonType, 'Interactive');
  assert.equal(result.Principal.RunLevel, 'Highest');
  assert.equal(result.Settings.MultipleInstances, 'IgnoreNew');
  assert.equal(readFileSync(resultFile + '.started', 'utf8').trim(), result.TaskName);
});
