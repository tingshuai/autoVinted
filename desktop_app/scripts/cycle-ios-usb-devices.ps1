#requires -RunAsAdministrator
param([Parameter(Mandatory=$true)][string]$Workspace,[Parameter(Mandatory=$true)][string]$Receipt)
$ErrorActionPreference='Stop'
$receiptPath=[IO.Path]::GetFullPath($Receipt)
if(-not $receiptPath.StartsWith('D:\CodexData\CodexDownloads\ios-network-evidence\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected receipt path'}
$busy=@(Get-CimInstance Win32_Process | Where-Object {$_.CommandLine -match 'run_task_(one|two|three)\.py|run_email_verification\.py|run_network_cleanup\.py|windows_wda_host\.mjs|ios-network-inspect\.py'})
if($busy.Count){throw 'Wait for actual iOS tasks to drain'}
$instances=@('USB\VID_05AC&PID_12A8\0000803000192D4402D9802E','USB\VID_05AC&PID_12A8\00008101000A4D4C116A001E')
foreach($instance in $instances){
  $device=Get-PnpDevice -InstanceId $instance -PresentOnly
  if($device.Status -ne 'OK' -or $device.FriendlyName -ne 'Apple Mobile Device USB Composite Device'){throw 'Unexpected target USB node'}
}
$record=[ordered]@{startedAt=(Get-Date).ToUniversalTime().ToString('o');instances=$instances;disabled=@();enabled=@();devices=@();driverPackagesChanged=0}
try{
  Stop-ScheduledTask -TaskName 'AutoVinted-RemoteXPC'
  $deadline=(Get-Date).AddSeconds(30)
  while((Get-ScheduledTask -TaskName 'AutoVinted-RemoteXPC').State -eq 'Running'){
    if((Get-Date) -gt $deadline){throw 'Existing tunnel did not stop'}
    Start-Sleep -Milliseconds 200
  }
  Stop-Service -Name 'Apple Mobile Device Service'
  (Get-Service -Name 'Apple Mobile Device Service').WaitForStatus('Stopped',[TimeSpan]::FromSeconds(30))
  try{
    foreach($instance in $instances){Disable-PnpDevice -InstanceId $instance -Confirm:$false;$record.disabled+= $instance}
  }finally{
    Start-Service -Name 'Apple Mobile Device Service'
    foreach($instance in $record.disabled){Enable-PnpDevice -InstanceId $instance -Confirm:$false;$record.enabled+= $instance}
  }
  $python=Join-Path $Workspace 'desktop_app\runtime\python\python.exe'
  $probe=Join-Path $Workspace 'desktop_app\scripts\ios-usb-inventory.py'
  for($attempt=0;$attempt -lt 15;$attempt++){
    Start-Sleep -Seconds 2
    $raw=& $python -I -B $probe
    if($LASTEXITCODE -eq 0){$parsed=ConvertFrom-Json -InputObject ($raw -join "`n");$record.devices=@($parsed | ForEach-Object {$_} | Where-Object {$_.udid})}
    if($record.devices.Count -ge 2){break}
  }
}catch{$record.error=$_.Exception.Message}
finally{
  if((Get-Service -Name 'Apple Mobile Device Service').Status -ne 'Running'){Start-Service -Name 'Apple Mobile Device Service'}
  # Restore any target left disabled even if a preceding enable failed.
  foreach($instance in $record.disabled){if($instance -notin $record.enabled){Enable-PnpDevice -InstanceId $instance -Confirm:$false -ErrorAction Continue}}
  Start-ScheduledTask -TaskName 'AutoVinted-RemoteXPC'
  $record.endedAt=(Get-Date).ToUniversalTime().ToString('o')
  $record | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $receiptPath -Encoding UTF8
}
