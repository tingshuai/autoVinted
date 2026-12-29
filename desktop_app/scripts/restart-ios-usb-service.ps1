#requires -RunAsAdministrator
param(
  [Parameter(Mandatory=$true)][string]$Workspace,
  [Parameter(Mandatory=$true)][string]$Receipt
)
$ErrorActionPreference='Stop'
$workspacePath=[IO.Path]::GetFullPath($Workspace)
$receiptPath=[IO.Path]::GetFullPath($Receipt)
if(-not $receiptPath.StartsWith('D:\CodexData\CodexDownloads\ios-network-evidence\',[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Receipt must stay in the named task evidence directory.'
}
$python=Join-Path $workspacePath 'desktop_app\runtime\python\python.exe'
$probe=Join-Path $workspacePath 'desktop_app\scripts\ios-usb-inventory.py'
if(-not(Test-Path -LiteralPath $python) -or -not(Test-Path -LiteralPath $probe)){throw 'Existing workspace runtime not found.'}
$busy=@(Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -match 'run_task_(one|two|three)\.py|run_email_verification\.py|run_network_cleanup\.py|windows_wda_host\.mjs|ios-network-inspect\.py'
})
if($busy.Count){throw 'An actual iOS process is still running; wait for its normal drain.'}
$started=(Get-Date).ToUniversalTime().ToString('o')
try {
  Restart-Service -Name 'Apple Mobile Device Service' -ErrorAction Stop
  (Get-Service -Name 'Apple Mobile Device Service').WaitForStatus('Running',[TimeSpan]::FromSeconds(30))
  $task=Get-ScheduledTask -TaskName 'AutoVinted-RemoteXPC' -ErrorAction SilentlyContinue
  if($task){
    Stop-ScheduledTask -TaskName 'AutoVinted-RemoteXPC' -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskName 'AutoVinted-RemoteXPC'
  }
  $devices=@()
  for($attempt=0;$attempt -lt 15;$attempt++) {
    $raw=& $python -I -B $probe
    if($LASTEXITCODE -eq 0){$parsed=ConvertFrom-Json -InputObject ($raw -join "`n");$devices=@($parsed | ForEach-Object {$_} | Where-Object {$_.udid})}
    if($devices.Count -ge 2){break}
    Start-Sleep -Seconds 2
  }
  [pscustomobject]@{startedAt=$started;endedAt=(Get-Date).ToUniversalTime().ToString('o');
    service='Apple Mobile Device Service';status=(Get-Service -Name 'Apple Mobile Device Service').Status.ToString();
    existingTunnelRestarted=[bool]$task;devices=$devices;deviceCount=$devices.Count;createdScheduledTasks=0
  } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $receiptPath -Encoding UTF8
}catch{
  [pscustomobject]@{startedAt=$started;error=$_.Exception.Message} | ConvertTo-Json |
    Set-Content -LiteralPath $receiptPath -Encoding UTF8
  throw
}
