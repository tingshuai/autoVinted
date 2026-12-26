import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import electronPath from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const restart = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
  $ErrorActionPreference='Stop'
  # Only this workspace's Electron runtime; no other desktop applications.
  $owned=Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object ExecutablePath -eq $env:VINTED_RESTART_EXE
  $roots=$owned | Where-Object {$_.CommandLine -notmatch '--type=|dist-electron\\worker\.js'}
  foreach($root in $roots){
    $old=Get-Process -Id $root.ProcessId -ErrorAction SilentlyContinue
    if($old){[void]$old.CloseMainWindow();if(!$old.WaitForExit(4000)){Stop-Process -Id $old.Id -Force}}
  }
  $remaining=Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object ExecutablePath -eq $env:VINTED_RESTART_EXE
  foreach($item in $remaining){Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue}
  Remove-Item Env:VITE_DEV_SERVER_URL -ErrorAction SilentlyContinue
  Remove-Item Env:VINTED_DESKTOP_DATABASE -ErrorAction SilentlyContinue
  $arguments=@('--force-renderer-accessibility','.')
  if($env:VINTED_RESTART_DEBUG_PORT){$arguments=@('--remote-debugging-address=127.0.0.1',"--remote-debugging-port=$($env:VINTED_RESTART_DEBUG_PORT)")+$arguments}
  $app=Start-Process -FilePath $env:VINTED_RESTART_EXE -ArgumentList $arguments -WorkingDirectory $env:VINTED_RESTART_CWD -WindowStyle Normal -PassThru
  for($i=0;$i -lt 60;$i++){
    $app.Refresh()
    $worker=Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)" | Where-Object CommandLine -Match 'dist-electron\\worker\.js$'
    if($app.MainWindowHandle -ne 0 -and $app.MainWindowTitle -eq 'AutoVinted' -and $worker){Write-Output $app.Id;exit 0}
    Start-Sleep -Milliseconds 250
  }
  throw 'AutoVinted main window or worker did not become ready'
`], { encoding: 'utf8', timeout: 45000, env: { ...process.env, VINTED_RESTART_EXE: electronPath, VINTED_RESTART_CWD: process.cwd() } });
assert.equal(restart.status, 0, restart.stderr);
const hashes = {};
for (const file of ['main.js', 'worker.js', 'auto-appeal.js', 'account-locks.js', 'ban-review-page.js', 'ban-review-worker.js', 'adapters.js', 'vinted-mail.js', 'registration.js', 'human-input.js', 'login.js', 'appeal.js', 'browser-tabs.js', 'email-verification.js', 'slider-challenge.js', 'registration-evidence.js', 'window-cleanup.js', 'wallet-provider.js', 'wallet-enrichment.js', 'runtime-safety.js', 'registration-eligibility.js', 'registration-result.js', 'shared.js', 'xinlan-inventory.js', 'xinlan-settings.js', 'xinlan-settings-ui.js', 'xinlan-client.js', 'xinlan-groups.js', 'bhmailer-api.js']) {
  hashes[file] = createHash('sha256').update(await readFile(`dist-electron/${file}`)).digest('hex');
}
const evidence = { pid: Number(restart.stdout.trim()), restartedAt: new Date().toISOString(), hashes };
await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json', JSON.stringify(evidence, null, 2));
console.log('PASS production restarted with compiled registration v4, window and worker', evidence.pid);
