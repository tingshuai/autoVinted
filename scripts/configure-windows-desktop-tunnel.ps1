param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[0-9a-fA-F-]{24,40}$')]
    [string[]]$DeviceUdid
)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use the authorized elevated PowerShell to configure the desktop iPhone list.'
}

$root = 'D:\Program Files\AutoVinted-RemoteXPC'
$taskName = 'AutoVinted-RemoteXPC'
$launcher = Join-Path $root 'Start-Tunnel.ps1'
$node = 'D:\Program Files\nodejs\node.exe'
$driver = Join-Path $root 'node_modules\appium-xcuitest-driver'
$entry = Join-Path $driver 'scripts\tunnel-creation.mjs'
$utility = Join-Path $driver 'node_modules\appium-ios-device\build\lib\utilities.js'
$task = Get-ScheduledTask -TaskName $taskName
if ($task.Actions.Count -ne 1 -or $task.Actions[0].Argument -notlike "*`"$launcher`"*" -or
    !(Test-Path -LiteralPath $launcher -PathType Leaf) -or !(Test-Path -LiteralPath $entry -PathType Leaf) -or
    ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ((Get-Item -LiteralPath $launcher).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The existing protected AutoVinted RemoteXPC task could not be verified.'
}

$ids = @($DeviceUdid | ForEach-Object { $_.ToLowerInvariant() } | Sort-Object -Unique)
$probe = @'
const utility = require(process.argv[1]);
const ids = process.argv.slice(2);
utility.getConnectedDevices().then(async entries => {
  for (const id of ids) {
    const matches = entries.filter(candidate => candidate.toLowerCase() === id);
    if (matches.length !== 1 || await utility.getOSVersion(matches[0]) !== '18.5') process.exit(2);
  }
}).catch(() => { process.exitCode = 1; });
'@
$lock = [IO.File]::Open('D:\CodexData\vinted-automation\windows-wda.lock',
    [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
try {
    $lock.Lock(0, 1)
    try {
        Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
        & $node -e $probe $utility @ids
        if ($LASTEXITCODE) { throw 'Every selected iPhone must be uniquely connected with iOS 18.5.' }

        $original = [IO.File]::ReadAllBytes($launcher)
        $arguments = ($ids | ForEach-Object { "--udid '$_'" }) -join ' '
        $launchText = @'
$ErrorActionPreference = 'Stop'
Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
& '{0}' '{1}' {2} --tunnel-registry-port 43000
exit $LASTEXITCODE
'@ -f $node, $entry, $arguments
        function Stop-TunnelTask {
            if ((Get-ScheduledTask -TaskName $taskName).State -eq 'Running') {
                Stop-ScheduledTask -TaskName $taskName
            }
            $deadline = [DateTime]::UtcNow.AddSeconds(15)
            do {
                if ((Get-ScheduledTask -TaskName $taskName).State -ne 'Running' -and
                    !(Get-NetTCPConnection -LocalPort 43000 -State Listen -ErrorAction SilentlyContinue)) { return }
                Start-Sleep -Milliseconds 250
            } while ([DateTime]::UtcNow -lt $deadline)
            throw 'The existing tunnel did not release the registry port.'
        }
        Stop-TunnelTask
        try {
            [IO.File]::WriteAllText($launcher, $launchText, [Text.UTF8Encoding]::new($true))
            Start-ScheduledTask -TaskName $taskName
            $deadline = [DateTime]::UtcNow.AddSeconds(55)
            do {
                $registered = 0
                foreach ($id in $ids) {
                    try {
                        $item = Invoke-RestMethod "http://127.0.0.1:43000/remotexpc/tunnels/${id}?waitMs=300" -TimeoutSec 2
                        if ($item.address) { $registered++ }
                    } catch {}
                }
                if ($registered -eq $ids.Count) { break }
                Start-Sleep -Milliseconds 500
            } while ([DateTime]::UtcNow -lt $deadline)
            if ($registered -ne $ids.Count) { throw 'Not all selected iPhones registered in the RemoteXPC tunnel.' }
            Write-Output "Registered $registered authorized iPhones."
        } catch {
            Stop-TunnelTask
            [IO.File]::WriteAllBytes($launcher, $original)
            Start-ScheduledTask -TaskName $taskName
            throw
        }
    } finally {
        $lock.Unlock(0, 1)
    }
} finally {
    $lock.Dispose()
}
