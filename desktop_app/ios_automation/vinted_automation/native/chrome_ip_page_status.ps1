param(
    [Parameter(Mandatory)][string]$TargetHost,
    [Parameter(Mandatory)][string]$TargetPath,
    [switch]$InspectOnly,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$TargetSelector,
    [switch]$ListSelectors
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$descendants = [Windows.Automation.TreeScope]::Descendants
$element = [Windows.Automation.AutomationElement]
$documentCondition = New-Object Windows.Automation.PropertyCondition($element::AutomationIdProperty, 'RootWebArea')
$tabCondition = New-Object Windows.Automation.PropertyCondition($element::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)
$reloadCondition = New-Object Windows.Automation.PropertyCondition($element::ClassNameProperty, 'ReloadButton')
$windowCondition = New-Object Windows.Automation.PropertyCondition($element::ClassNameProperty, 'Chrome_WidgetWin_1')
$result = @{
    page_loaded = $false
    link_valid = $false
    ip_changed = $false
    ipv6_address_count = 0
    old_new_ipv6_distinct = $false
    cooldown_notice_present = $false
    cooldown_seconds_remaining = 0
    can_refresh_now_present = $false
    service_error_notice_present = $false
    verification_mode = 'windows_chrome_uia'
    refresh_request_sent = $false
    cooldown_wait_seconds = 0
    outcome = 'not_found'
}

function Get-ChromeWindows {
    $processIds = @(Get-Process chrome -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    if ($processIds.Count -eq 0) { return }
    $element::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $windowCondition) |
        Where-Object { $_.Current.ProcessId -in $processIds -and !$_.Current.IsOffscreen }
}

function Get-AuthorizedSelector($page) {
    if ($page.Current.IsOffscreen) { return }
    $value = $null
    if (!$page.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$value)) { return }
    $uri = $null
    if (![uri]::TryCreate($value.Current.Value, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -ne 'https' -or $uri.IdnHost -ne $TargetHost -or !$uri.IsDefaultPort -or
        $uri.AbsolutePath -cne $TargetPath -or $uri.UserInfo) { return }
    $license = [regex]::Match($uri.Query, '(?:^\?|&)license=([^&]+)')
    if (!$license.Success) { return }
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes([uri]::UnescapeDataString($license.Groups[1].Value))
        return [BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
    } finally {
        $hash.Dispose()
    }
}

function Find-Page($window) {
    $pages = @($window.FindAll($descendants, $documentCondition) | Where-Object {
        $selector = Get-AuthorizedSelector $_
        $selector -and (!$TargetSelector -or $selector -ceq $TargetSelector)
    })
    if ($pages.Count -eq 1) { return $pages[0] }
    if ($pages.Count -gt 1) { throw 'ambiguous_page' }
}

function Get-PageState($page) {
    $text = ($page.FindAll($descendants, [Windows.Automation.Condition]::TrueCondition) |
        ForEach-Object { $_.Current.Name }) -join ' '
    $addresses = @([regex]::Matches($text, '(?<![\w:])[0-9a-fA-F:.]{3,}(?![\w:])') |
        ForEach-Object {
            $address = $null
            if ([Net.IPAddress]::TryParse($_.Value.TrimEnd('.'), [ref]$address) -and
                $address.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetworkV6) {
                $address.ToString()
            }
        } | Sort-Object -Unique)
    $cooldown = [regex]::Match($text, '(?:(\d+)\s*分\s*)?(\d+)\s*秒\s*后可再次更换')
    $result.page_loaded = $true
    $result.link_valid = $text.Contains('链接有效')
    $result.ip_changed = $text -match 'IP\s*已更换'
    $result.ipv6_address_count = $addresses.Count
    $result.old_new_ipv6_distinct = $addresses.Count -eq 2
    $result.cooldown_notice_present = $text -match '后可再次更换|暂不可再次更换'
    $result.cooldown_seconds_remaining = if ($cooldown.Success) {
        60 * [int]$cooldown.Groups[1].Value + [int]$cooldown.Groups[2].Value
    } else { 0 }
    $result.can_refresh_now_present = $text -match '现在可以再次更换|已可以再次更换'
    $result.service_error_notice_present = $text -match '请求过于频繁|操作失败|更换失败|服务错误|链接无效'
    return ($addresses -join '|')
}

function Select-RefreshTab($window) {
    $tabs = @($window.FindAll($descendants, $tabCondition) | Where-Object {
        $_.Current.ClassName -eq 'Tab' -and $_.Current.Name -match 'IP|changeip|更换'
    })
    foreach ($tab in $tabs) {
        $selection = $null
        if (!$tab.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) { continue }
        $selection.Select()
        for ($attempt = 0; $attempt -lt 8; $attempt++) {
            if (Find-Page $window) { return $true }
            Start-Sleep -Milliseconds 250
        }
    }
    return $false
}

function Invoke-PageRefresh($window) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $readyDeadline = 60
    $before = ''
    while ($timer.Elapsed.TotalSeconds -lt $readyDeadline) {
        $page = Find-Page $window
        if (!$page) { $result.outcome = 'page_lost'; return }
        $before = Get-PageState $page
        if ($InspectOnly) { $result.outcome = 'inspected'; return }
        if ($result.service_error_notice_present) { $result.outcome = 'service_error'; return }
        if ($result.link_valid -and $result.can_refresh_now_present -and !$result.cooldown_notice_present) { break }
        if ($result.cooldown_seconds_remaining -gt 1800) { $result.outcome = 'cooldown_too_long'; return }
        if ($result.cooldown_seconds_remaining -gt 0) {
            $readyDeadline = [Math]::Min(1860, [Math]::Max($readyDeadline,
                $timer.Elapsed.TotalSeconds + $result.cooldown_seconds_remaining + 60))
        }
        Start-Sleep -Seconds 1
    }
    $result.cooldown_wait_seconds = [int][Math]::Floor($timer.Elapsed.TotalSeconds)
    if (!$result.link_valid -or !$result.can_refresh_now_present -or $result.cooldown_notice_present) {
        $result.outcome = 'not_ready'
        return
    }
    $buttons = @($window.FindAll($descendants, $reloadCondition) | Where-Object {
        $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and
        $_.Current.Name -match '重新加载|刷新|reload|refresh'
    })
    $invoke = $null
    if ($buttons.Count -ne 1 -or !(Find-Page $window) -or
        !$buttons[0].TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
        $result.outcome = 'reload_unavailable'
        return
    }
    $result.refresh_request_sent = $null
    $invoke.Invoke()
    $result.refresh_request_sent = $true
    $result.page_loaded = $false
    $timer.Restart()
    while ($timer.Elapsed.TotalSeconds -lt 180) {
        Start-Sleep -Seconds 1
        $page = Find-Page $window
        if (!$page) { continue }
        $after = Get-PageState $page
        if ($result.service_error_notice_present) { $result.outcome = 'service_error'; return }
        if ($result.link_valid -and $result.ip_changed -and $result.old_new_ipv6_distinct -and $after -cne $before) {
            $result.outcome = 'verified'
            return
        }
    }
    $result.outcome = 'result_timeout'
}

function Invoke-RefreshInWindow($window, [switch]$SelectTab) {
    $handle = $window.Current.NativeWindowHandle
    if (!$handle) { return $false }
    $mutex = New-Object Threading.Mutex($false, "Local\AutoVinted-iOS-ChromeRefresh-$handle")
    $held = $false
    try {
        $lockTimeout = if ($InspectOnly) { [TimeSpan]::FromSeconds(3) } else { [TimeSpan]::FromMinutes(15) }
        try { $held = $mutex.WaitOne($lockTimeout) }
        catch [Threading.AbandonedMutexException] { $held = $true }
        if (!$held) { $result.outcome = 'chrome_busy'; return $true }
        if (!(Find-Page $window) -and (!$SelectTab -or !(Select-RefreshTab $window))) { return $false }
        Invoke-PageRefresh $window
        return $true
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

if ($ListSelectors) {
    $selectors = @(Get-ChromeWindows |
        ForEach-Object { $_.FindAll($descendants, $documentCondition) } |
        ForEach-Object { Get-AuthorizedSelector $_ } | Sort-Object -Unique)
    ConvertTo-Json -InputObject $selectors -Compress
    exit
}

try {
    $windows = @(Get-ChromeWindows)
    $handled = $false
    foreach ($window in $windows) {
        if ((Find-Page $window) -and (Invoke-RefreshInWindow $window)) { $handled = $true; break }
    }
    if (!$handled -and !$TargetSelector) {
        foreach ($window in $windows) {
            if (Invoke-RefreshInWindow $window -SelectTab) { break }
        }
    }
} catch {
    $result.outcome = 'chrome_accessibility_failed'
}
$result | ConvertTo-Json -Compress
