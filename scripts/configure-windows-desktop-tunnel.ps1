param(
    [ValidatePattern('^[0-9a-fA-F-]{24,40}$')]
    [string[]]$DeviceUdid,
    [switch]$UseConnectedVerifiedDevices,
    [switch]$UsePointToPointIpv6Initialization
)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use the authorized elevated PowerShell to configure the desktop iPhone list.'
}
if (($DeviceUdid.Count -gt 0) -eq [bool]$UseConnectedVerifiedDevices) {
    throw 'Specify the selected device identifiers, or select the connected iOS 18.5 devices.'
}

$root = 'D:\Program Files\AutoVinted-RemoteXPC'
$taskName = 'AutoVinted-RemoteXPC'
$launcher = Join-Path $root 'Start-Tunnel.ps1'
$node = 'D:\Program Files\nodejs\node.exe'
$driver = Join-Path $root 'node_modules\appium-xcuitest-driver'
$entry = Join-Path $driver 'scripts\tunnel-creation.mjs'
$utility = Join-Path $driver 'node_modules\appium-ios-device\build\lib\utilities.js'
$taskLog = Join-Path $root 'desktop-tunnel-last-start.log'
$failedLog = Join-Path $root 'desktop-tunnel-last-failure.log'
$task = Get-ScheduledTask -TaskName $taskName
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$expectedArguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}"' -f $launcher
if ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $powerShell -or
    $task.Actions[0].Arguments -ne $expectedArguments -or $task.Actions[0].WorkingDirectory -ne $root -or
    !(Test-Path -LiteralPath $launcher -PathType Leaf) -or !(Test-Path -LiteralPath $entry -PathType Leaf) -or
    ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ((Get-Item -LiteralPath $launcher).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The existing protected AutoVinted RemoteXPC task could not be verified.'
}
foreach ($log in @($taskLog, $failedLog)) {
    $logItem = Get-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    if ($logItem -and ($logItem.PSIsContainer -or ($logItem.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'A RemoteXPC diagnostic path is not a regular file.'
    }
}

$probe = @'
const utility = require(process.argv[1]);
const ids = process.argv.slice(2);
utility.getConnectedDevices().then(async entries => {
  if (ids.length === 0) {
    for (const entry of entries) {
      if (await utility.getOSVersion(entry) === '18.5') console.log(entry);
    }
    return;
  }
  for (const id of ids) {
    const matches = entries.filter(candidate => candidate.toLowerCase() === id.toLowerCase());
    if (matches.length !== 1 || await utility.getOSVersion(matches[0]) !== '18.5') process.exit(2);
    console.log(matches[0]);
  }
}).catch(() => { process.exitCode = 1; });
'@
$lock = [IO.File]::Open('D:\CodexData\vinted-automation\windows-wda.lock',
    [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
try {
    $lock.Lock(0, 1)
    try {
        Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
        if ($DeviceUdid | Where-Object { $_ -cnotmatch '^[0-9a-fA-F-]{24,40}$' }) {
            throw 'The selected device list contains an invalid identifier.'
        }
        $selected = @(& $node -e $probe $utility @DeviceUdid)
        if ($LASTEXITCODE -ne 0 -or $selected.Count -eq 0) {
            throw 'Every selected iPhone must be uniquely connected with iOS 18.5.'
        }
        if ($selected | Where-Object { $_ -cnotmatch '^[0-9a-fA-F-]{24,40}$' }) {
            throw 'USBMUX returned an invalid device identifier.'
        }
        # The tunnel driver's USBMUX comparison is case-sensitive.
        $ids = @($selected | Sort-Object -Unique -CaseSensitive)

        $original = [IO.File]::ReadAllBytes($launcher)
        $tuntapDirectory = Join-Path $driver 'node_modules\appium-ios-tuntap'
        $platformFile = Join-Path $tuntapDirectory 'lib\src\platform\windows.js'
        $originalPlatform = $null
        $updatedPlatform = $null
        if ($UsePointToPointIpv6Initialization) {
            $file = Get-Item -LiteralPath $platformFile -Force
            if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'The installed Windows TUN implementation is linked.'
            }
            for ($part = $file.Directory; $part -and $part.FullName -ne $root; $part = $part.Parent) {
                if ($part.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    throw 'The installed Windows TUN implementation is linked.'
                }
            }
            $package = Get-Content -LiteralPath (Join-Path $tuntapDirectory 'package.json') -Raw | ConvertFrom-Json
            if ($package.name -ne 'appium-ios-tuntap' -or $package.version -ne '2.2.6') {
                throw 'The TUN implementation differs from the version validated for this timing adjustment.'
            }
            $originalPlatform = [IO.File]::ReadAllBytes($platformFile)
            $source = [Text.Encoding]::UTF8.GetString($originalPlatform)
            $marker = '        await addIpv6Address(interfaceName, address);'
            if ([regex]::Matches($source, [regex]::Escape($marker)).Count -ne 1) {
                throw 'The expected TUN address assignment was not found once.'
            }
            if (!$source.Contains('// AutoVinted: process-owned point-to-point TUN only')) {
                $replacement = @'
        // AutoVinted: process-owned point-to-point TUN only
        if (!new RegExp('^appium-tun' + process.pid + '-[0-9]+$').test(interfaceName)) {
            throw new TunTapError('Expected the current process temporary Appium adapter');
        }
        await execFileAsync('netsh', [
            'interface', 'ipv6', 'set', 'interface', 'interface=' + interfaceName,
            'dadtransmits=0', 'store=active',
        ]);
        await addIpv6Address(interfaceName, address);
'@
                $updatedPlatform = $source.Replace($marker, $replacement)
            }
        }
        $arguments = ($ids | ForEach-Object { "--udid '$_'" }) -join ' '
        $launchText = @'
$ErrorActionPreference = 'Continue'
Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
& '{0}' '{1}' {2} --tunnel-registry-port 43000 > '{3}' 2>&1
exit $LASTEXITCODE
'@ -f $node, $entry, $arguments, $taskLog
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
            if ($null -ne $updatedPlatform) {
                [IO.File]::WriteAllText($platformFile, $updatedPlatform, [Text.UTF8Encoding]::new($false))
            }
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
            $failure = $_
            try {
                Stop-TunnelTask
                if (Test-Path -LiteralPath $taskLog -PathType Leaf) {
                    Copy-Item -LiteralPath $taskLog -Destination $failedLog -Force
                }
            } finally {
                [IO.File]::WriteAllBytes($launcher, $original)
                if ($null -ne $originalPlatform) {
                    [IO.File]::WriteAllBytes($platformFile, $originalPlatform)
                }
            }
            Start-ScheduledTask -TaskName $taskName
            throw $failure
        }
    } finally {
        $lock.Unlock(0, 1)
    }
} finally {
    $lock.Dispose()
}
