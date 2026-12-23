<#
.SYNOPSIS
  Builds ZoneTrading Server (onedir, windowed) into desktop\dist\ZoneTradingServer.

.DESCRIPTION
  1. Ensures the frontend build: builds the frontend repo (npm run build) when its dist
     is missing or older than its sources, or always with -BuildFrontend.
  2. Creates/uses a venv with Python 3.11 (py -3.11) when available, otherwise the
     current Python with a warning.
  3. Installs pinned Core + desktop dependencies and runs PyInstaller.
  4. Downloads the pinned cloudflared release (SHA256-verified, cached under
     desktop\.cache) and bundles it for the Share tab.
  5. Compiles BE and zonetrading_server to native .pyd modules with Cython (needs
     the MSVC C++ build tools), unless -ReadableSources.
  6. With -Installer, compiles installer\zonetrading.iss when Inno Setup (ISCC) is
     installed.

  A running ZoneTradingServer.exe from the output folder locks it: the script stops
  up front and asks you to quit the app from the tray. -DistPath builds elsewhere.

  Rebuilding after a frontend change: run this script again.
  Compatible with Windows PowerShell 5.1.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File desktop\build.ps1
  powershell -ExecutionPolicy Bypass -File desktop\build.ps1 -FrontendDist D:\other\dist -SkipFrontendBuild
  powershell -ExecutionPolicy Bypass -File desktop\build.ps1 -Installer
  powershell -ExecutionPolicy Bypass -File desktop\build.ps1 -DistPath $env:TEMP\zt-dist
#>
[CmdletBinding()]
param(
  [string]$FrontendRepo = '',
  [string]$FrontendDist = '',
  [switch]$BuildFrontend,
  [switch]$SkipFrontendBuild,
  [string]$Python = '',
  [switch]$Clean,
  [switch]$Installer,
  [string]$DistPath = '',
  [string]$WorkPath = '',
  [switch]$ReadableSources
)

$ErrorActionPreference = 'Stop'
$DesktopDir = $PSScriptRoot
$CoreDir = Split-Path -Parent $DesktopDir
if (-not $FrontendRepo) { $FrontendRepo = Join-Path (Split-Path -Parent $CoreDir) 'web' }
if (-not $FrontendDist) { $FrontendDist = Join-Path $FrontendRepo 'dist' }
if (-not $DistPath) { $DistPath = Join-Path $DesktopDir 'dist' }
if (-not $WorkPath) { $WorkPath = Join-Path $DesktopDir 'build' }

# Pinned cloudflared release. The SHA256 is the value published in the release
# notes (and GitHub's asset digest) for cloudflared-windows-amd64.exe.
$CloudflaredVersion = '2026.12.0'
$CloudflaredSha256 = 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba'

# 0. A running app locks the output folder -----------------------------------
function Get-RunningApp {
  param([string]$Folder)
  $target = [System.IO.Path]::GetFullPath((Join-Path $Folder 'ZoneTradingServer'))
  Get-Process -Name 'ZoneTradingServer' -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and ([System.IO.Path]::GetFullPath($_.Path)).StartsWith($target, [System.StringComparison]::OrdinalIgnoreCase) }
    catch { $false }
  }
}
$running = @(Get-RunningApp $DistPath)
if ($running.Count -gt 0) {
  $ids = ($running | ForEach-Object { $_.Id }) -join ', '
  Write-Host ''
  Write-Host "ZoneTrading Server is running from $DistPath (PID $ids)." -ForegroundColor Yellow
  Write-Host 'Quit ZoneTrading Server from the tray menu, then rerun.' -ForegroundColor Yellow
  Write-Host '(Or build elsewhere: -DistPath <folder>.)'
  exit 3
}

function Invoke-Native {
  param([string]$File, [string[]]$Arguments)
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

function Test-FrontendStale {
  $index = Join-Path $FrontendDist 'index.html'
  if (-not (Test-Path $index)) { return $true }
  if (-not (Test-Path (Join-Path $FrontendRepo 'package.json'))) { return $false }
  $builtAt = (Get-Item $index).LastWriteTimeUtc
  $sources = @('src', 'public', 'index.html', 'package.json', 'vite.config.ts') |
    ForEach-Object { Join-Path $FrontendRepo $_ } |
    Where-Object { Test-Path $_ }
  $newer = Get-ChildItem -Path $sources -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTimeUtc -gt $builtAt } |
    Select-Object -First 1
  return [bool]$newer
}

# 1. Frontend -----------------------------------------------------------------
if (-not $SkipFrontendBuild -and ($BuildFrontend -or (Test-FrontendStale))) {
  if (-not (Test-Path (Join-Path $FrontendRepo 'package.json'))) {
    throw "Frontend repo not found at $FrontendRepo and no current build at $FrontendDist"
  }
  Write-Host "Building frontend in $FrontendRepo ..."
  Push-Location $FrontendRepo
  $npm = Get-Command npm.cmd, npm.exe, npm -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $npm) { throw 'npm not found; install Node.js or pass -SkipFrontendBuild with a current -FrontendDist' }
  try { Invoke-Native $npm.Source @('run', 'build') } finally { Pop-Location }
}
if (-not (Test-Path (Join-Path $FrontendDist 'index.html'))) {
  throw "Frontend build missing: $FrontendDist\index.html"
}
$FrontendDist = (Resolve-Path $FrontendDist).Path
Write-Host "Frontend build: $FrontendDist"

# 2. Python + venv ------------------------------------------------------------
$pythonCommand = @()
if ($Python) {
  $pythonCommand = @($Python)
} else {
  $hasPy311 = $false
  if (Get-Command py -ErrorAction SilentlyContinue) {
    # PS 5.1 turns redirected native stderr into errors under 'Stop'.
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & py -3.11 -c 'import sys' 2>$null | Out-Null
      $hasPy311 = ($LASTEXITCODE -eq 0)
    } catch {
      $hasPy311 = $false
    } finally {
      $ErrorActionPreference = $previousPreference
    }
  }
  if ($hasPy311) {
    $pythonCommand = @('py', '-3.11')
  } else {
    Write-Warning 'Python 3.11 not found (py -3.11). Using the current python; the build will not run on Windows 8.1 / Server 2012 R2 if that Python is newer than 3.11.'
    $pythonCommand = @('python')
  }
}
$pyExe = $pythonCommand[0]
$pyArgs = @($pythonCommand | Select-Object -Skip 1)
# No inner double quotes: Windows PowerShell 5.1 strips them from native arguments.
$version = (& $pyExe @pyArgs -c 'import sys; print(*sys.version_info[:2], sep=chr(46))').Trim()
if ($LASTEXITCODE -ne 0) { throw "Python not runnable: $($pythonCommand -join ' ')" }
Write-Host "Python $version"

$venv = Join-Path $DesktopDir ".venv\py$version"
if ($Clean -and (Test-Path $venv)) { Remove-Item -Recurse -Force $venv }
$venvPython = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path $venvPython)) {
  Write-Host "Creating venv $venv"
  Invoke-Native $pyExe ($pyArgs + @('-m', 'venv', $venv))
}
Invoke-Native $venvPython @('-m', 'pip', 'install', '--disable-pip-version-check', '-q',
  '-r', (Join-Path $CoreDir 'BE\requirements.txt'),
  '-r', (Join-Path $DesktopDir 'requirements-desktop.txt'))

# 3. cloudflared (cached, verified) ---------------------------------------------
$cacheDir = Join-Path $DesktopDir ".cache\cloudflared\$CloudflaredVersion"
$cloudflared = Join-Path $cacheDir 'cloudflared.exe'
$download = Join-Path $cacheDir 'cloudflared-windows-amd64.exe'
New-Item -ItemType Directory -Force $cacheDir | Out-Null
if (-not (Test-Path $download)) {
  $url = "https://github.com/cloudflare/cloudflared/releases/download/$CloudflaredVersion/cloudflared-windows-amd64.exe"
  Write-Host "Downloading $url"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $partial = "$download.partial"
  Invoke-WebRequest -Uri $url -OutFile $partial -UseBasicParsing
  Move-Item -Force $partial $download
}
$actual = (Get-FileHash -Algorithm SHA256 $download).Hash.ToLowerInvariant()
if ($actual -ne $CloudflaredSha256) {
  Remove-Item -Force $download
  throw "cloudflared SHA256 mismatch: expected $CloudflaredSha256, got $actual (download removed)"
}
Copy-Item -Force $download $cloudflared
Write-Host "cloudflared $CloudflaredVersion verified ($actual)"

# 4. Native modules (no shipped Python source) -------------------------------------
# Cython compiles BE and zonetrading_server to .pyd with MSVC; the frozen app then
# contains no readable or decompilable Python of ours. -ReadableSources skips it
# for quick local debugging builds.
$compiled = Join-Path $WorkPath 'compiled'
if ($ReadableSources) {
  Write-Warning 'Building with readable Python sources (-ReadableSources).'
  Remove-Item Env:\ZONETRADING_COMPILED_SOURCES -ErrorAction SilentlyContinue
} else {
  Write-Host 'Compiling Python packages to native modules ...'
  Invoke-Native $venvPython @((Join-Path $DesktopDir 'tools\compile_sources.py'), '--out', $compiled)
  $env:ZONETRADING_COMPILED_SOURCES = $compiled
}

# 5. PyInstaller ----------------------------------------------------------------
$env:ZONETRADING_FRONTEND_BUILD = $FrontendDist
$env:ZONETRADING_CLOUDFLARED_BIN = $cloudflared
Push-Location $DesktopDir
try {
  Invoke-Native $venvPython @('-m', 'PyInstaller', '--noconfirm', '--clean',
    '--distpath', $DistPath, '--workpath', $WorkPath, 'zonetrading_server.spec')
} finally {
  Pop-Location
  Remove-Item Env:\ZONETRADING_FRONTEND_BUILD -ErrorAction SilentlyContinue
  Remove-Item Env:\ZONETRADING_CLOUDFLARED_BIN -ErrorAction SilentlyContinue
  Remove-Item Env:\ZONETRADING_COMPILED_SOURCES -ErrorAction SilentlyContinue
}

$exe = Join-Path $DistPath 'ZoneTradingServer\ZoneTradingServer.exe'
if (-not (Test-Path $exe)) { throw "Build finished without $exe" }
# The chart window's Guide button opens this PDF beside the EXE.
$guide = Join-Path $DesktopDir 'HUONG_DAN_SU_DUNG.pdf'
if (Test-Path $guide) {
  Copy-Item -Force $guide (Join-Path $DistPath 'ZoneTradingServer')
} else {
  Write-Warning 'HUONG_DAN_SU_DUNG.pdf not found; the Guide button will report it missing.'
}
# Microsoft's signed WebView2 Runtime bootstrapper (Evergreen, ~2 MB, downloads the
# runtime when run). Setup and the app run it when a machine (VPS, VM, Sandbox,
# stripped Windows) has no WebView2, so the chart window works there too.
$webview2Name = 'MicrosoftEdgeWebview2Setup.exe'
$webview2Cache = Join-Path (Join-Path $WorkPath 'webview2') $webview2Name
if (-not (Test-Path $webview2Cache)) {
  New-Item -ItemType Directory -Force (Split-Path $webview2Cache) | Out-Null
  try {
    Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $webview2Cache -UseBasicParsing
  } catch {
    Write-Warning "Could not download the WebView2 bootstrapper: $($_.Exception.Message)"
  }
}
if (Test-Path $webview2Cache) {
  $signature = Get-AuthenticodeSignature $webview2Cache
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
    Remove-Item -Force $webview2Cache
    throw "The WebView2 bootstrapper is not validly signed by Microsoft; deleted it."
  }
  Copy-Item -Force $webview2Cache (Join-Path $DistPath 'ZoneTradingServer')
} else {
  Write-Warning 'Building without the WebView2 bootstrapper; machines without WebView2 will use the browser.'
}
Write-Host "Built $exe (Python $version)"

# 6. Installer (optional) -------------------------------------------------------
if ($Installer) {
  $iscc = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
  if (-not $iscc) {
    $iscc = @(
      "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
      "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
      "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  }
  if (-not $iscc) {
    Write-Warning 'Inno Setup (ISCC.exe) not found; installer not built. Install Inno Setup 6 from https://jrsoftware.org/isinfo.php and rerun with -Installer.'
  } else {
    Push-Location $DesktopDir
    try {
      $appVersion = (& $venvPython -c 'from zonetrading_server import __version__; print(__version__)').Trim()
      Invoke-Native $iscc @("/DAppVersion=$appVersion", "/DSourceDir=$(Join-Path $DistPath 'ZoneTradingServer')",
        "/DOutputDir=$(Join-Path $DistPath 'installer')", (Join-Path $DesktopDir 'installer\zonetrading.iss'))
    } finally { Pop-Location }
    Write-Host "Installer written to $(Join-Path $DistPath 'installer')"
  }
}
