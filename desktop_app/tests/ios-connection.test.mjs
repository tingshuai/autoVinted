import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import test from 'node:test';
import { iosTunnelReady } from '../dist-electron/ios-connection.js';
import { patchWindowsTunnel } from '../scripts/ios-windows-tunnel.cjs';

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

test('Windows tunnel adjustment applies only to the current process temporary adapter', async () => {
  const fixture = `async function configure(interfaceName, address) {
        await addIpv6Address(interfaceName, address);
  }`;
  const patched = patchWindowsTunnel(fixture);
  assert.equal(patchWindowsTunnel(patched), patched);
  assert.throws(() => patchWindowsTunnel('changed dependency'), /Unexpected Windows TUN/);
  const calls=[];
  const configure = new Function('process','TunTapError','execFileAsync','addIpv6Address',
    'return (' + patched + ')')({pid:1234}, Error, async (...args)=>calls.push(args), async (...args)=>calls.push(args));
  for (const name of ['Ethernet', 'Meta', 'appium-tun9999-1', 'appium-tun1234-1;bad']) {
    await assert.rejects(configure(name,'fd00::2'), /current process/);
  }
  assert.equal(calls.length, 0);
  await configure('appium-tun1234-1','fd00::2');
  assert.deepEqual(calls, [['netsh',['interface','ipv6','set','interface','interface=appium-tun1234-1','dadtransmits=0','store=active']],
    ['appium-tun1234-1','fd00::2']]);
});

test('first-use registration uses bundled paths, the current user and a hidden on-demand task', { skip: process.platform !== 'win32' }, t => {
  const directory = mkdtempSync('D:/CodexData/CodexDownloads/ios task test-');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tools = path.join(directory, 'ios-tools');
  mkdirSync(tools);
  writeFileSync(path.join(tools, 'node.exe'), 'fixture');
  writeFileSync(path.join(tools, 'start-remotexpc.mjs'), 'fixture');
  mkdirSync(path.join(directory, 'python'));
  writeFileSync(path.join(directory, 'python', 'pythonw.exe'), 'fixture');
  copyFileSync('scripts/ios-connection-host.py', path.join(directory, 'ios-connection-host.py'));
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
  assert.equal(result.Action.Execute, path.join(directory, 'python', 'pythonw.exe'));
  assert.equal(result.Action.Argument, '-I -B "' + path.join(directory, 'ios-connection-host.py') + '"');
  assert.equal(result.Action.WorkingDirectory, tools);
  assert.equal(result.Principal.LogonType, 'Interactive');
  assert.equal(result.Principal.RunLevel, 'Highest');
  assert.equal(result.Settings.MultipleInstances, 'IgnoreNew');
  assert.equal(readFileSync(resultFile + '.started', 'utf8').trim(), result.TaskName);
});

test('failed scheduled connection tasks remain failed instead of entering the polling restart path', { skip: process.platform !== 'win32' }, () => {
  const command = `
    function Get-Service { [PSCustomObject]@{Name='Apple Mobile Device Service';Status='Running'} }
    function Get-ScheduledTask { [PSCustomObject]@{TaskName=$taskName;State=$env:IOS_TEST_STATE} }
    function Get-ScheduledTaskInfo { param($InputObject) [PSCustomObject]@{LastTaskResult=[int]$env:IOS_TEST_RESULT} }
    & $env:IOS_TEST_SCRIPT -Action Check
  `;
  const check = (result, state = 'Ready') => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], { encoding:'utf8', windowsHide:true,
    env:{...process.env,IOS_TEST_SCRIPT:path.resolve('scripts/ios-connection.ps1'),IOS_TEST_STATE:state,IOS_TEST_RESULT:String(result)} }));
  assert.equal(check(1).tunnelTask, 'failed');
  assert.equal(check(98).tunnelTask, 'conflict');
  assert.equal(check(267009, 'Running').tunnelTask, 'running');
  for (const result of [0, 267011, 267014]) assert.equal(check(result).tunnelTask, 'stopped');
});
