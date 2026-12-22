Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

$root = [System.Windows.Automation.AutomationElement]::RootElement
$windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
$foundTabs = @()
$tabCondition = [System.Windows.Automation.PropertyCondition]::new(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::TabItem)

foreach ($window in $windows) {
  if ($window.Current.Name -notmatch 'Google Chrome$') { continue }
  $tabs = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCondition)
  foreach ($tab in $tabs) {
    if ($tab.Current.Name.StartsWith('更换 IP')) { $foundTabs += ,@($window, $tab) }
  }
}

if ($foundTabs.Count -ne 1) { throw "Expected one open authorized IP refresh tab; found $($foundTabs.Count)" }
$window = $foundTabs[0][0]
$tab = $foundTabs[0][1]

function Get-RefreshText {
  $documents = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Document))
  $parts = foreach ($document in $documents) {
    try {
      $pattern = $document.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
      $pattern.DocumentRange.GetText(5000)
    } catch { $document.Current.Name }
  }
  return ($parts -join "`n")
}

$before = Get-RefreshText
if ($before -notmatch '链接有效') { throw 'Authorized IP refresh page did not expose its validity marker' }
if ($before -match '正在更换 IP') {
  $idleDeadline = [DateTime]::UtcNow.AddSeconds(120)
  do {
    Start-Sleep -Milliseconds 500
    $before = Get-RefreshText
  } while ([DateTime]::UtcNow -lt $idleDeadline -and $before -match '正在更换 IP')
  if ($before -match '正在更换 IP') { throw 'Previous authorized IP refresh is still pending after 120 seconds' }
  if ($before -notmatch '链接有效') { throw 'Authorized IP page lost its validity marker after the previous refresh' }
}
$selection = $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
$selection.Select()
Start-Sleep -Milliseconds 150
[System.Windows.Forms.SendKeys]::SendWait('^{r}')

$deadline = [DateTime]::UtcNow.AddSeconds(120)
$seenPending = $false
do {
  Start-Sleep -Milliseconds 500
  $tabName = $tab.Current.Name
  $text = Get-RefreshText
  if ($text -match '正在更换 IP') { $seenPending = $true }
  if ($text -match '刷新失败|更换失败') { throw 'Authorized IP service reported a refresh failure' }
  $ready = $text -match '链接有效' -and $text -notmatch '正在更换 IP' -and $text -notmatch '等待中'
} while ([DateTime]::UtcNow -lt $deadline -and ($tabName -match 'loading|正在加载' -or -not $ready -or (-not $seenPending -and [DateTime]::UtcNow -lt $deadline.AddSeconds(-115))))

if (-not $ready -or $tabName -match 'loading|正在加载') { throw 'Authorized IP refresh did not reach a completed state within 120 seconds' }
[Console]::Out.Write('reloaded')

