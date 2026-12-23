param(
    [switch]$Rebuild
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$CoreDir = Join-Path $RootDir "core"
$WebDir = Join-Path $RootDir "web"
$VenvDir = Join-Path $CoreDir ".venv"
$Port = if ($env:ZONETRADING_PORT) { $env:ZONETRADING_PORT } else { "3000" }

function Assert-LastExitCode {
    param([string]$Step)
    if ($LASTEXITCODE -ne 0) {
        throw "Step failed ($Step) with exit code $LASTEXITCODE."
    }
}

Write-Host "==> ZoneTrading Open-Source Quickstart (Windows)" -ForegroundColor Cyan

if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    Write-Error "Python 3.11+ is required and must be on PATH."
    exit 1
}

python -c "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)"
if ($LASTEXITCODE -ne 0) {
    $PyVer = python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')"
    Write-Error "Python 3.11+ is required, but found Python $PyVer."
    exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js 22+ and npm are required and must be on PATH."
    exit 1
}

$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
Assert-LastExitCode "check Node.js version"
if ($NodeMajor -lt 22) {
    $NodeVer = node -v
    Write-Error "Node.js 22+ is required, but found Node.js $NodeVer."
    exit 1
}

if (-not (Test-Path $VenvDir)) {
    Write-Host "==> Creating Python virtual environment at $VenvDir..."
    python -m venv $VenvDir
    Assert-LastExitCode "python -m venv"
}

$VenvPy = Join-Path $VenvDir "Scripts\python.exe"
& $VenvPy -c "import fastapi, uvicorn, numpy, cryptography, httpx, certifi" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "==> Installing Python backend dependencies..."
    & $VenvPy -m pip install --upgrade pip
    Assert-LastExitCode "pip install --upgrade pip"
    & $VenvPy -m pip install -r (Join-Path $CoreDir "BE\requirements.txt")
    Assert-LastExitCode "pip install -r BE/requirements.txt"
}

$ViteBin = Join-Path $WebDir "node_modules\.bin\vite.cmd"
if (-not (Test-Path $ViteBin)) {
    Write-Host "==> Installing frontend dependencies (npm ci)..."
    Push-Location $WebDir
    try {
        npm ci
        Assert-LastExitCode "npm ci"
    } finally {
        Pop-Location
    }
}

if ($Rebuild -or -not (Test-Path (Join-Path $WebDir "dist\index.html"))) {
    Write-Host "==> Building Pine headless engine & frontend bundle (web/dist)..."
    Push-Location $WebDir
    try {
        node src/features/pine/headless/build.mjs
        Assert-LastExitCode "node src/features/pine/headless/build.mjs"
        npm run build
        Assert-LastExitCode "npm run build"
    } finally {
        Pop-Location
    }
}

$env:ZONETRADING_FRONTEND_DIST = Join-Path $WebDir "dist"
if (-not $env:ZONETRADING_DEFAULT_MT5_ENABLED) {
    $env:ZONETRADING_DEFAULT_MT5_ENABLED = "false"
}
if (-not $env:ZONETRADING_MARKET_PROVIDERS) {
    $env:ZONETRADING_MARKET_PROVIDERS = "binance,binance-futures,vn-stock"
}

$Url = "http://127.0.0.1:$Port/chart"
Write-Host ""
Write-Host "==> Starting ZoneTrading at $Url" -ForegroundColor Green
Write-Host "    Press Ctrl+C to stop."
Write-Host ""

Start-Job -ScriptBlock { param($u) Start-Sleep -Seconds 2; Start-Process $u } -ArgumentList $Url | Out-Null

Set-Location $CoreDir
& $VenvPy -m uvicorn BE.app:app --host 127.0.0.1 --port $Port
Assert-LastExitCode "uvicorn BE.app:app"
