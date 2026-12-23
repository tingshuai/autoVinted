# Run once from an administrator PowerShell as the Windows console user.
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'An administrator must register the RemoteXPC scheduled task once.'
}

$taskName = 'AutoVinted-RemoteXPC'
$source = 'D:\CodexData\CodexDownloads\vinted-windows\appium-home'
$target = 'D:\Program Files\AutoVinted-RemoteXPC'
$driver = 'node_modules\appium-xcuitest-driver'
$node = 'D:\Program Files\nodejs\node.exe'
$systemDir = [Environment]::SystemDirectory
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    throw 'A RemoteXPC installation already exists.'
}
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Protected Node.js executable is missing.' }

# Run elevated from Program Files. The development dependency tree is user-writable.
if (-not (Test-Path -LiteralPath $target)) {
    New-Item -ItemType Directory -Path $target | Out-Null
}
if ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'The installation directory is a filesystem link.'
}
if (Get-ChildItem -LiteralPath $target -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) {
    throw 'The installation directory contains a filesystem link.'
}
# Keep the npm layout intact. The tunnel script imports Appium from a sibling
# package, and Appium in turn resolves dependencies from the same npm tree.
& (Join-Path $systemDir 'robocopy.exe') (Join-Path $source 'node_modules') (Join-Path $target 'node_modules') /E /XJ /SL /R:1 /W:1 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'Could not copy the Appium dependency tree.' }
if (Get-ChildItem -LiteralPath $target -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) {
    throw 'The copied Appium dependency tree contains a filesystem link.'
}

Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
$utility = Join-Path $target "$driver\node_modules\appium-ios-device\build\lib\utilities.js"
$probe = "const u=require(process.argv[1]);u.getConnectedDevices().then(async ids=>{if(ids.length!==1)throw Error();const id=ids[0];const v=await u.getOSVersion(id);process.stdout.write(id+'|'+v)}).catch(()=>{process.exitCode=1})"
$device = & $node -e $probe $utility
if ($LASTEXITCODE -ne 0 -or $device -notmatch '^([0-9A-Fa-f-]{24,40})\|(18\.[0-9]+(?:\.[0-9]+)?)$') {
    throw 'Expected exactly one paired USB iPhone running iOS 18.'
}
$udid = $Matches[1]
$version = $Matches[2]
$entry = Join-Path $target "$driver\scripts\tunnel-creation.mjs"
& $node $entry --help | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The staged driver cannot run its tunnel script.' }

$launcher = Join-Path $target 'Start-Tunnel.ps1'
$script = @'
$ErrorActionPreference = 'Stop'
Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
& '{0}' '{1}' --udid '{2}' --tunnel-registry-port 43000
exit $LASTEXITCODE
'@
$script -f $node, $entry, $udid | Set-Content -LiteralPath $launcher -Encoding UTF8
$parameters = @{
    Execute = Join-Path $systemDir 'WindowsPowerShell\v1.0\powershell.exe'
    Argument = '-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}"' -f $launcher
    WorkingDirectory = $target
}
$action = New-ScheduledTaskAction @parameters
$account = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Principal $account -Settings $settings | Out-Null

$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$registered = $scheduler.GetFolder('\').GetTask($taskName)
$registered.SetSecurityDescriptor("O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGX;;;$($identity.User.Value))", 16)

# Migrate the old manually started tunnel once, while no device worker holds the lock.
$lockPath = 'D:\CodexData\vinted-automation\windows-wda.lock'
$lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
try {
    $lock.Lock(0, 1)
    $listener = Get-NetTCPConnection -LocalPort 43000 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($listener) {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
        if ($owner.Name -ne 'node.exe' -or $owner.CommandLine -notmatch 'tunnel-creation') {
            throw 'Port 43000 belongs to an unrecognized process.'
        }
        $legacyScript = 'D:\CodexData\CodexDownloads\vinted-windows\start-ios-tunnel.ps1'
        $process = $owner
        for ($depth = 0; $process -and $depth -lt 5; $depth++) {
            if ($process.Name -eq 'powershell.exe' -and $process.CommandLine -like "*$legacyScript*") {
                break
            }
            $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.ParentProcessId)"
        }
        if (-not $process -or $process.Name -ne 'powershell.exe' -or $process.CommandLine -notlike "*$legacyScript*") {
            throw 'Could not verify the legacy tunnel launcher.'
        }
        & (Join-Path $systemDir 'taskkill.exe') /PID $process.ProcessId /T /F | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not stop the legacy RemoteXPC process tree.' }
    }
    Start-ScheduledTask -TaskName $taskName
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        try {
            $registeredTunnel = Invoke-RestMethod "http://127.0.0.1:43000/remotexpc/tunnels/${udid}?waitMs=1000" -TimeoutSec 3
            if ($registeredTunnel.address) { break }
        } catch {
            # The task may still be creating the interface and starting its registry.
        }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $registeredTunnel.address) { throw 'The scheduled task did not register the iPhone.' }
} finally {
    $lock.Dispose()
}
Write-Output "Registered $taskName for the paired iPhone (iOS $version)."
