param(
  [ValidateSet('Check', 'Start', 'Stop', 'Enable', 'Register', 'Host')][string]$Action = 'Check'
)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sha = [Security.Cryptography.SHA256]::Create()
$installationId = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($PSScriptRoot.ToLowerInvariant())))).Replace('-', '').Substring(0, 12)
$sha.Dispose()
$taskName = 'AutoVinted-RemoteXPC-Desktop-' + $identity.User.Value + '-' + $installationId
$tools = Join-Path $PSScriptRoot 'ios-tools'
$node = Join-Path $tools 'node.exe'
$hostScript = Join-Path $tools 'start-remotexpc.mjs'
$hostRunner = Join-Path $PSScriptRoot 'ios-connection-host.py'
$pythonw = Join-Path $PSScriptRoot 'python\pythonw.exe'
if (!(Test-Path -LiteralPath $pythonw)) { $pythonw = Join-Path $PSScriptRoot '..\runtime\python\pythonw.exe' }

if ($Action -eq 'Host') {
  Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
  & $node $hostScript
  exit $LASTEXITCODE
}

if ($Action -eq 'Check') {
  . (Join-Path $PSScriptRoot 'ios-apple-usb.ps1')
  $apple = Get-AppleHostStatus
  $task = Get-ScheduledTask | Where-Object { $_.TaskName -eq $taskName } | Select-Object -First 1
  $taskState = 'missing'
  if ($task) {
    $taskState = 'stopped'
    if ($task.State -eq 'Running') { $taskState = 'running' }
    else {
      $result = (Get-ScheduledTaskInfo -InputObject $task).LastTaskResult
      if ($result -eq 98) { $taskState = 'conflict' }
      elseif ($result -notin @(0, 267009, 267011, 267014)) { $taskState = 'failed' }
    }
  }
  [PSCustomObject]@{
    appleService = $apple.appleService
    appleUsb = $apple.appleUsb
    tunnelTask = $taskState
  } | ConvertTo-Json -Compress
  exit 0
}

if ($Action -eq 'Start') {
  Start-ScheduledTask -TaskName $taskName
  exit 0
}

if ($Action -eq 'Stop') {
  $task = Get-ScheduledTask | Where-Object { $_.TaskName -eq $taskName } | Select-Object -First 1
  if ($task -and $task.State -eq 'Running') { Stop-ScheduledTask -TaskName $taskName }
  exit 0
}

if ($Action -eq 'Enable') {
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Action Register'
    $process = Start-Process -FilePath "$PSHOME\powershell.exe" -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw 'iOS connection setup failed.' }
    exit 0
  }
}

# A per-user, on-demand task owns elevation. Starting it later requires no new prompt.
# Leave existing tunnel servers and other installations running.
if (!(Test-Path -LiteralPath $node) -or !(Test-Path -LiteralPath $hostScript) -or
    !(Test-Path -LiteralPath $pythonw) -or !(Test-Path -LiteralPath $hostRunner)) {
  throw 'Bundled iOS connection tools are missing. Reinstall AutoVinted.'
}
. (Join-Path $PSScriptRoot 'ios-apple-usb.ps1')
if ((Get-AppleUsbState) -ne 'ready') {
  $service = Get-Service | Where-Object { $_.Name -eq 'Apple Mobile Device Service' } | Select-Object -First 1
  if ($service -and $service.Status -ne 'Running') { Start-Service -InputObject $service }
  if ((Get-AppleUsbState) -ne 'ready') {
    throw 'Apple USB is unavailable. Open Apple Devices, unlock the iPhone and confirm trust, then retry.'
  }
}
$task = Get-ScheduledTask | Where-Object { $_.TaskName -eq $taskName } | Select-Object -First 1
if ($task -and $task.State -eq 'Running') {
  throw 'The existing iOS connection task is running. Retry after it finishes.'
}
# pythonw is a GUI executable: unlike PowerShell -WindowStyle Hidden, Task Scheduler
# cannot briefly allocate and foreground a console before the script starts.
$taskAction = New-ScheduledTaskAction -Execute $pythonw -Argument ('-I -B "' + $hostRunner + '"') -WorkingDirectory $tools
$principal = New-ScheduledTaskPrincipal -UserId $identity.User.Value -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $taskAction -Principal $principal -Settings $settings -Description 'AutoVinted iOS USB connection' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
