import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import path from 'node:path';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import test from 'node:test';
import { iosTunnelReady } from '../dist-electron/ios-connection.js';
import { patchWindowsTunnel } from '../scripts/ios-windows-tunnel.cjs';

function isolatedScript(t) {
  const directory = mkdtempSync('D:/CodexData/CodexDownloads/apple-usb-test-');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  copyFileSync('scripts/ios-connection.ps1', path.join(directory, 'ios-connection.ps1'));
  writeFileSync(path.join(directory, 'ios-apple-usb.ps1'), readFileSync('scripts/ios-apple-usb.ps1', 'utf8') +
    '\nfunction Get-AppleUsbState { if ($env:IOS_TEST_USB) { $env:IOS_TEST_USB } else { "unavailable" } }\n');
  return path.join(directory, 'ios-connection.ps1');
}

test('Apple USB responses override legacy names; missing, stopped and unknown stay distinct', { skip: process.platform !== 'win32' }, t => {
  const command = `
    $ErrorActionPreference='Stop'
    function Get-Service {
      if ($env:IOS_TEST_SERVICE -eq 'error') { throw 'Service query denied' }
      if ($env:IOS_TEST_SERVICE -ne 'missing') {
        [PSCustomObject]@{ Name='Apple Mobile Device Service'; Status=$env:IOS_TEST_SERVICE }
      }
    }
    function Get-AppxPackage { if ($env:IOS_TEST_STORE -eq 'installed') { [PSCustomObject]@{Name='AppleInc.AppleDevices'} } }
    function Get-ScheduledTask { }
    & $env:IOS_TEST_SCRIPT -Action Check
  `;
  const script = isolatedScript(t);
  const run = (service, usb = 'unavailable', store = '') => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, stdio: 'pipe',
    env: { ...process.env, IOS_TEST_SERVICE: service, IOS_TEST_SCRIPT: script, IOS_TEST_USB: usb, IOS_TEST_STORE: store },
  }));
  assert.equal(run('missing').appleService, 'missing');
  assert.equal(run('Stopped').appleService, 'stopped');
  assert.equal(run('Running').appleService, 'running');
  assert.equal(run('error').appleService, 'unknown');
  assert.equal(run('missing', 'ready', 'installed').appleService, 'running');
  assert.equal(run('error', 'ready').appleUsb, 'ready');
  assert.equal(run('missing', 'unavailable', 'installed').appleService, 'unknown');
  assert.equal(run('missing', 'unknown').appleService, 'unknown');
});

test('Apple USB probe validates usbmux, including empty lists and fragmented packets', { skip: process.platform !== 'win32' }, async t => {
  const execute = promisify(execFile);
  for (const [name, body, tag, expected] of [
    ['empty', '<plist><dict><key>DeviceList</key><array/></dict></plist>', 1, 'ready'],
    ['phone', '<plist><dict><key>DeviceList</key><array><dict/></array></dict></plist>', 1, 'ready'],
    ['wrong-tag', '<plist><dict><key>DeviceList</key><array/></dict></plist>', 2, 'unknown'],
    ['error-response', '<plist><dict><key>Number</key><integer>1</integer></dict></plist>', 1, 'unknown'],
    ['open-port-only', 'invalid response', 1, 'unknown'],
  ]) {
    await t.test(name, async () => {
      const server = createServer(socket => {
        socket.on('error', error => assert.equal(error.code, 'ECONNRESET'));
        socket.once('data', request => {
        assert.equal(request.readUInt32LE(4), 1);
        assert.equal(request.readUInt32LE(8), 8);
        const payload = Buffer.from(body);
        const header = Buffer.alloc(16);
        [16 + payload.length, 1, 8, tag].forEach((n, i) => header.writeUInt32LE(n, i * 4));
        socket.write(header.subarray(0, 4));
        socket.end(Buffer.concat([header.subarray(4), payload]));
        });
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const command = `. '${path.resolve('scripts/ios-apple-usb.ps1').replaceAll("'", "''")}'; Get-AppleUsbState -Port ${server.address().port}`;
        const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
          Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
        assert.equal(stdout.trim(), expected);
      } finally { await new Promise(resolve => server.close(resolve)); }
    });
  }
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
  writeFileSync(path.join(directory, 'ios-apple-usb.ps1'), 'function Get-AppleUsbState { "ready" }');
  const resultFile = path.join(directory, 'registered.json');
  const command = `
    $ErrorActionPreference='Stop'
    function Get-Service { throw 'The legacy service is absent with Apple Devices' }
    function Start-Service { throw 'A working Store USB host must not start a legacy service' }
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

test('failed scheduled connection tasks remain failed instead of entering the polling restart path', { skip: process.platform !== 'win32' }, t => {
  const command = `
    function Get-Service { [PSCustomObject]@{Name='Apple Mobile Device Service';Status='Running'} }
    function Get-ScheduledTask { [PSCustomObject]@{TaskName=$taskName;State=$env:IOS_TEST_STATE} }
    function Get-ScheduledTaskInfo { param($InputObject) [PSCustomObject]@{LastTaskResult=[int]$env:IOS_TEST_RESULT} }
    & $env:IOS_TEST_SCRIPT -Action Check
  `;
  const check = (result, state = 'Ready') => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], { encoding:'utf8', windowsHide:true,
    env:{...process.env,IOS_TEST_SCRIPT:script,IOS_TEST_STATE:state,IOS_TEST_RESULT:String(result)} }));
  const script = isolatedScript(t);
  assert.equal(check(1).tunnelTask, 'failed');
  assert.equal(check(98).tunnelTask, 'conflict');
  assert.equal(check(267009, 'Running').tunnelTask, 'running');
  for (const result of [0, 267011, 267014]) assert.equal(check(result).tunnelTask, 'stopped');
});
