param([Parameter(Mandatory=$true)][ValidateSet('xinlan','bitbrowser')][string]$Client)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Use code points for names so this script also loads in Windows PowerShell 5.1.
$bitName = -join (0x6bd4,0x7279,0x6d4f,0x89c8,0x5668 | ForEach-Object { [char]$_ })
$xinlanName = -join (0x5fc3,0x84dd | ForEach-Object { [char]$_ })
if ($Client -eq 'xinlan') {
  $names = @('BHMailer.exe')
  $product = 'BHMailer|' + $xinlanName
} else {
  $names = @('BitBrowser.exe', "${bitName}.exe")
  $product = 'BitBrowser|' + $bitName
}
$processes = @(Get-Process -Name ($names | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_) }) -ErrorAction SilentlyContinue)
$running = @($processes | ForEach-Object { $_.Path } | Where-Object { $_ })

$installed = @(
  foreach ($hive in 'CurrentUser','LocalMachine') {
    foreach ($view in 'Registry64','Registry32') {
      $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      try {
        foreach ($name in $names) {
          $entry = $root.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\App Paths\$name")
          if ($entry) {
            try { $entry.GetValue('') } finally { $entry.Dispose() }
          }
        }
        $uninstall = $root.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall')
        if (!$uninstall) { continue }
        try {
          foreach ($key in $uninstall.GetSubKeyNames()) {
            $entry = $uninstall.OpenSubKey($key)
            if (!$entry) { continue }
            try {
              if ($entry.GetValue('DisplayName') -notmatch $product -and $key -notmatch $product) { continue }
              $directory = [string]$entry.GetValue('InstallLocation')
              $directory = $directory.Trim().Trim('"')
              if ($directory) {
                foreach ($name in $names) { [IO.Path]::Combine($directory, $name) }
              }
              $icon = [string]$entry.GetValue('DisplayIcon')
              if ($icon -match '^\s*"?(.+?\.exe)"?(?:\s*,\s*-?\d+)?\s*$') { $Matches[1] }
            } finally { $entry.Dispose() }
          }
        } finally { $uninstall.Dispose() }
      } finally { $root.Dispose() }
    }
  }
  $shell = New-Object -ComObject WScript.Shell
  try {
    foreach ($folder in 'Programs','CommonPrograms','DesktopDirectory','CommonDesktopDirectory') {
      $directory = [Environment]::GetFolderPath($folder)
      if (!$directory) { continue }
      foreach ($file in Get-ChildItem -LiteralPath $directory -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue) {
        $shortcut = $shell.CreateShortcut($file.FullName)
        try {
          if ($names -contains [IO.Path]::GetFileName($shortcut.TargetPath)) { $shortcut.TargetPath }
        } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) }
      }
    }
  } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) }
)
@{ running = $running; runningPathUnavailable = ($processes.Count -gt $running.Count); installed = @($installed | Where-Object { $_ }) } | ConvertTo-Json -Compress
