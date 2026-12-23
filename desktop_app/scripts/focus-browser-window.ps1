param([Parameter(Mandatory = $true)][int]$BrowserProcessId)

$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class BrowserWindowFocus {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr window, int command);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr window);

    [DllImport("user32.dll")]
    public static extern void SwitchToThisWindow(IntPtr window, bool fromAltTab);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint source, uint target, bool attach);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr window);
}
'@

$shell = New-Object -ComObject WScript.Shell
$deadline = [DateTime]::UtcNow.AddSeconds(5)
do {
    $foreground = [BrowserWindowFocus]::GetForegroundWindow()
    $owner = 0
    if ($foreground -ne [IntPtr]::Zero) {
        [void][BrowserWindowFocus]::GetWindowThreadProcessId($foreground, [ref]$owner)
        if ($owner -eq $BrowserProcessId -and -not [BrowserWindowFocus]::IsIconic($foreground)) { exit 0 }
    }

    $process = Get-Process -Id $BrowserProcessId -ErrorAction Stop
    $window = $process.MainWindowHandle
    if ($window -ne [IntPtr]::Zero) {
        if ([BrowserWindowFocus]::IsIconic($window)) {
            [void][BrowserWindowFocus]::ShowWindowAsync($window, 9)
        }
        if (-not [BrowserWindowFocus]::SetForegroundWindow($window)) {
            [void]$shell.AppActivate($BrowserProcessId)
            if ([BrowserWindowFocus]::GetForegroundWindow() -ne $window) {
                [BrowserWindowFocus]::SwitchToThisWindow($window, $true)
            }
        }
        $foreground = [BrowserWindowFocus]::GetForegroundWindow()
        $foregroundOwner = 0
        $foregroundThread = [BrowserWindowFocus]::GetWindowThreadProcessId($foreground, [ref]$foregroundOwner)
        $currentThread = [BrowserWindowFocus]::GetCurrentThreadId()
        $attached = $false
        try {
            if ($foregroundThread -ne 0 -and $foregroundThread -ne $currentThread) {
                $attached = [BrowserWindowFocus]::AttachThreadInput($currentThread, $foregroundThread, $true)
            }
            [void][BrowserWindowFocus]::BringWindowToTop($window)
            [void][BrowserWindowFocus]::SetForegroundWindow($window)
        } finally {
            if ($attached) { [void][BrowserWindowFocus]::AttachThreadInput($currentThread, $foregroundThread, $false) }
        }
    }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)

throw 'The target browser process did not own the foreground window.'
