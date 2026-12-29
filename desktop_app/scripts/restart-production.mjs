import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { desktopRoot, evidenceDir, fileHashes, receiptPath, sourceStamp } from './desktop-restart-state.mjs';

process.chdir(desktopRoot);
const build = process.argv.includes('--build');
const sources = async () => ({ electron: await sourceStamp('src-electron'), renderer: await sourceStamp('src') });
const beforeBuild = build ? await sources() : undefined;
if (build) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], { stdio: 'inherit' });
}

const hashes = await fileHashes('dist-electron');
const html = await readFile('dist/index.html', 'utf8');
const assets = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+\.(?:js|css))"/g)]
  .map(match => pathToFileURL(path.resolve('dist', match[1])).href);
assert.ok(assets.some(url => url.endsWith('.js')) && assets.some(url => url.endsWith('.css')), '缺少编译后的 JS 或 CSS 入口');

await mkdir(evidenceDir, { recursive: true });
const tracePath = path.join(evidenceDir, 'startup-' + randomUUID() + '.json');
const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
  $ErrorActionPreference='Stop'
  $roots = @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object {
    $_.ExecutablePath -eq $env:VINTED_RESTART_EXE -and $_.CommandLine -notmatch '--type=|dist-electron\\worker\.js'
  })
  if ($roots.Count -gt 1) { throw 'Multiple workspace instances found. Identify the target before restarting.' }
  $oldPid = $null
  if ($roots.Count -eq 1) {
    $oldPid = $roots[0].ProcessId
    $old = Get-Process -Id $oldPid
    if ($old.MainWindowTitle -ne 'AutoVinted Local') { throw 'Unexpected workspace window title' }
    if (!$old.CloseMainWindow() -or !$old.WaitForExit(30000)) { throw 'Workspace application has not finished shutting down' }
  }
  Remove-Item Env:VITE_DEV_SERVER_URL -ErrorAction SilentlyContinue
  Remove-Item Env:VINTED_DESKTOP_DATABASE -ErrorAction SilentlyContinue
  $arguments=@('--force-renderer-accessibility','--trace-startup=devtools.timeline,v8,loading','--trace-startup-duration=8',
    '--trace-startup-format=json',('--trace-startup-file="' + $env:VINTED_RESTART_TRACE + '"'),'.')
  if($env:VINTED_RESTART_DEBUG_PORT){$arguments=@('--remote-debugging-address=127.0.0.1',("--remote-debugging-port=" + $env:VINTED_RESTART_DEBUG_PORT))+$arguments}
  $app=Start-Process -FilePath $env:VINTED_RESTART_EXE -ArgumentList $arguments -WorkingDirectory $env:VINTED_RESTART_CWD -WindowStyle Normal -PassThru
  for($i=0;$i -lt 90;$i++){
    $app.Refresh()
    if ($app.HasExited) {throw 'New application exited'}
    $worker=Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)" | Where-Object {
      $_.ExecutablePath -eq $env:VINTED_RESTART_EXE -and $_.CommandLine -match 'dist-electron\\worker\.js"?$'
    } | Select-Object -First 1
    if($app.MainWindowHandle -and $app.MainWindowTitle -eq 'AutoVinted Local' -and $worker -and (Test-Path $env:VINTED_RESTART_TRACE)){
      [pscustomobject]@{oldPid=$oldPid;pid=$app.Id;workerPid=$worker.ProcessId;started=$app.StartTime.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress
      exit 0
    }
    Start-Sleep -Milliseconds 250
  }
  throw 'Window, Worker or startup trace missing'
`], { encoding: 'utf8', timeout: 90000, windowsHide: true, env: { ...process.env,
  VINTED_RESTART_EXE: electronPath, VINTED_RESTART_CWD: desktopRoot, VINTED_RESTART_TRACE: tracePath } });
const instance = JSON.parse(output);

// Chromium creates the trace before it finishes flushing JSON.
let events;
for (let attempt = 0; attempt < 60; attempt++) {
  try {
    events = JSON.parse(await readFile(tracePath, 'utf8')).traceEvents;
    if (events) break;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  await delay(200);
}
assert.ok(events, '未收到完整启动记录');
for (const url of assets) {
  const eventName = url.endsWith('.css') ? 'ParseAuthorStyleSheet' : 'FunctionCall';
  assert.ok(events.some(event => event.name === eventName &&
    (event.args?.data?.url === url || event.args?.data?.styleSheetUrl === url)), '新窗口未加载 ' + url);
}
assert.deepEqual(await fileHashes('dist-electron'), hashes, 'Electron 构建文件在重启中发生变化');
assert.equal(await readFile('dist/index.html', 'utf8'), html, '页面入口在重启中发生变化');
if (build) assert.deepEqual(await sources(), beforeBuild, '源代码在构建或重启中发生变化');
process.kill(instance.pid, 0);
process.kill(instance.workerPid, 0);
const receipt = { ...instance, root: desktopRoot, restartedAt: new Date().toISOString(), hashes, assets, sources: beforeBuild };
const tmp = receiptPath + '.' + randomUUID();
await writeFile(tmp, JSON.stringify(receipt, null, 2));
await rename(tmp, receiptPath);
await rm(tracePath);
console.log('PASS AutoVinted Local, PID', instance.oldPid, '->', instance.pid, 'Worker', instance.workerPid, 'loaded', assets.map(url => path.basename(url)).join(', '));
