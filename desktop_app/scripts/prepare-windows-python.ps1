param(
  [string]$OutputDirectory = (Join-Path $PSScriptRoot '../runtime/python'),
  [Parameter(Mandatory=$true)][string]$DownloadDirectory,
  [Parameter(Mandatory=$true)][string]$VcRedistDirectory,
  [string]$BuildPython = 'python.exe'
)

$ErrorActionPreference = 'Stop'
$version = '3.13.11'
$name = "python-$version-embed-amd64.zip"
$sha256 = '1EC066FB61BA5E8C73E29E048CD07C26850F74585E3A116005135B31B8004890'
$downloads = [IO.Path]::GetFullPath($DownloadDirectory)
$output = [IO.Path]::GetFullPath($OutputDirectory)
foreach ($dll in 'mfc140u.dll','vcruntime140.dll','vcruntime140_1.dll') {
  if (!(Test-Path -LiteralPath (Join-Path $VcRedistDirectory $dll) -PathType Leaf)) {
    throw "Missing Microsoft Visual C++ x64 redistributable: $dll"
  }
}
if ((Test-Path -LiteralPath $output) -and (Get-ChildItem -LiteralPath $output -Force | Select-Object -First 1)) {
  throw 'Use an empty output directory so the release includes only the pinned runtime.'
}
New-Item -ItemType Directory -Force -Path $downloads,$output | Out-Null
$archive = Join-Path $downloads $name
if (!(Test-Path -LiteralPath $archive)) {
  Invoke-WebRequest -UseBasicParsing -Uri "https://www.python.org/ftp/python/$version/$name" -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256) {
  throw 'Python embedded archive SHA-256 mismatch.'
}
Expand-Archive -LiteralPath $archive -DestinationPath $output
$packages = Join-Path $output 'Lib\site-packages'
$pip = @('-m','pip','--disable-pip-version-check','--no-cache-dir','--isolated','install',
  '--index-url','https://pypi.org/simple','--only-binary=:all:','--platform','win_amd64',
  '--implementation','cp','--python-version','3.13','--abi','cp313','--no-compile','--require-hashes',
  '--target',$packages,'-r',(Join-Path $PSScriptRoot 'windows-python-requirements.txt'))
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
  $env:TEMP = $downloads
  $env:TMP = $downloads
  & $BuildPython @pip
  if ($LASTEXITCODE) { throw 'The pinned Windows wheels could not be installed.' }
} finally {
  $env:TEMP = $previousTemp
  $env:TMP = $previousTmp
}
foreach ($dll in 'pythoncom313.dll','pywintypes313.dll') {
  Copy-Item -LiteralPath (Join-Path $packages "pywin32_system32\$dll") -Destination $output
}
foreach ($dll in 'mfc140u.dll','vcruntime140.dll','vcruntime140_1.dll') {
  Copy-Item -LiteralPath (Join-Path $VcRedistDirectory $dll) -Destination $output -Force
}
# Keep imports private to the embedded distribution and allow pywin32's .pth initialization.
@('python313.zip','.','Lib\site-packages','import site') | Set-Content -LiteralPath (Join-Path $output 'python313._pth') -Encoding Ascii
& (Join-Path $output 'python.exe') -B -c 'import sys, comtypes.client, pywinauto, win32api, win32process, win32ui; assert sys.flags.isolated; print(sys.version.split()[0], pywinauto.__version__)'
if ($LASTEXITCODE) { throw 'The embedded runtime failed its import check.' }
