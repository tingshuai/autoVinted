param([string]$ClientPath)

$ErrorActionPreference = 'Stop'
$bitName = -join (0x6bd4,0x7279,0x6d4f,0x89c8,0x5668 | ForEach-Object { [char]$_ })
$knownProduct = 'BitBrowser|BitChrome|BitWebKit|' + $bitName
$clientDirectory = if ($ClientPath) {
  [IO.Path]::GetDirectoryName($ClientPath).TrimEnd('\') + '\'
}

$processes = Get-CimInstance Win32_Process -Property Name,ExecutablePath,CommandLine
$possibleBrowser = $processes | Where-Object {
  $_.Name -match $knownProduct -or
    ($_.Name -match 'chrome|chromium' -and !$_.ExecutablePath -and !$_.CommandLine) -or
    $_.ExecutablePath -match $knownProduct -or
    ($clientDirectory -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($clientDirectory, [StringComparison]::OrdinalIgnoreCase)) -or
    ($_.Name -match 'chrome|chromium' -and $_.CommandLine -match $knownProduct)
} | Select-Object -First 1

@{ stopped = !$possibleBrowser } | ConvertTo-Json -Compress
