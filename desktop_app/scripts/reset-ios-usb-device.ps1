#requires -RunAsAdministrator
param([Parameter(Mandatory=$true)][string]$Workspace,[Parameter(Mandatory=$true)][string]$Receipt,[switch]$StopAppleService)
$ErrorActionPreference='Stop'
# This is the exact second physical phone observed in Windows PnP. No driver
# package is installed, removed or rebound; restart only its existing USB node.
$instance='USB\VID_05AC&PID_12A8\00008101000A4D4C116A001E'
$device=Get-PnpDevice -InstanceId $instance -PresentOnly -ErrorAction Stop
if($device.FriendlyName -ne 'Apple Mobile Device USB Composite Device'){throw 'Unexpected physical device'}
$receiptPath=[IO.Path]::GetFullPath($Receipt)
if(-not $receiptPath.StartsWith('D:\CodexData\CodexDownloads\ios-network-evidence\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected receipt path'}
$busy=@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'run_task_(one|two|three)\.py|run_email_verification\.py|run_network_cleanup\.py|windows_wda_host\.mjs|ios-network-inspect\.py' })
if($busy.Count){throw 'An actual iOS task must finish before restarting the USB node'}
$python=Join-Path $Workspace 'desktop_app\runtime\python\python.exe'
$probe=Join-Path $Workspace 'desktop_app\scripts\ios-usb-inventory.py'
$started=(Get-Date).ToUniversalTime().ToString('o')
try{
  $task=Get-ScheduledTask -TaskName 'AutoVinted-RemoteXPC' -ErrorAction SilentlyContinue
  try{
    if($StopAppleService){
      if($task){Stop-ScheduledTask -TaskName 'AutoVinted-RemoteXPC'}
      Stop-Service -Name 'Apple Mobile Device Service'
      (Get-Service -Name 'Apple Mobile Device Service').WaitForStatus('Stopped',[TimeSpan]::FromSeconds(30))
    }
    $output=& "$env:SystemRoot\System32\pnputil.exe" /restart-device $instance
    $code=$LASTEXITCODE
    if($code -notin @(0,3010)){throw ('Target USB restart failed: '+$code)}
  }finally{
    if($StopAppleService){Start-Service -Name 'Apple Mobile Device Service'}
  }
  $devices=@()
  for($attempt=0;$attempt -lt 15;$attempt++){
    Start-Sleep -Seconds 2
    $raw=& $python -I -B $probe
    if($LASTEXITCODE -eq 0){$parsed=ConvertFrom-Json -InputObject ($raw -join "`n");$devices=@($parsed | ForEach-Object {$_} | Where-Object {$_.udid})}
    if($devices.Count -ge 2){break}
  }
  if($StopAppleService -and $task){Start-ScheduledTask -TaskName 'AutoVinted-RemoteXPC'}
  [pscustomobject]@{startedAt=$started;endedAt=(Get-Date).ToUniversalTime().ToString('o');instance=$instance;
    restartExitCode=$code;rebootSuggested=($code -eq 3010);serviceStoppedForReset=[bool]$StopAppleService;output=$output;devices=$devices;deviceCount=$devices.Count;driverPackagesChanged=0
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $receiptPath -Encoding UTF8
}catch{
  [pscustomobject]@{startedAt=$started;error=$_.Exception.Message} | ConvertTo-Json |
    Set-Content -LiteralPath $receiptPath -Encoding UTF8
  throw
}
