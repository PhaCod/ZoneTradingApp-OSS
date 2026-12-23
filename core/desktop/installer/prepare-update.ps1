# Run by the ZoneTrading Server Setup before it copies files.
# Asks a running ZoneTrading Server to quit while keeping its Share tunnel (instance
# command QUIT on the loopback port), waits for it, and as a last resort ends the
# copies still running. A detached cloudflared lives in the
# user's data folder, so even then the Share link survives and is adopted again.
# Exit code 10 means the chart window was open, so Setup reopens it.
param([Parameter(Mandatory = $true)][string]$AppDir)

$ErrorActionPreference = 'SilentlyContinue'

function Get-ZoneTradingProcesses {
  Get-CimInstance Win32_Process -Filter "Name='ZoneTradingServer.exe'"
}

$running = @(Get-ZoneTradingProcesses)
if ($running.Count -eq 0) { exit 0 }
$chartOpen = [bool]($running | Where-Object { $_.CommandLine -like '*--chart-window*' })

$acked = $false
try {
  $client = New-Object System.Net.Sockets.TcpClient
  $client.ReceiveTimeout = 3000
  $client.Connect('127.0.0.1', 47613)
  $stream = $client.GetStream()
  $bytes = [System.Text.Encoding]::ASCII.GetBytes("ZONETRADING-QUIT`n")
  $stream.Write($bytes, 0, $bytes.Length)
  $buffer = New-Object byte[] 64
  $count = $stream.Read($buffer, 0, $buffer.Length)
  $acked = [System.Text.Encoding]::ASCII.GetString($buffer, 0, $count).StartsWith('ZONETRADING-OK')
  $client.Close()
} catch { }

# Versions before 0.3 do not know QUIT: they get a short grace period only.
$deadline = (Get-Date).AddSeconds($(if ($acked) { 60 } else { 3 }))
while ((Get-Date) -lt $deadline -and @(Get-ZoneTradingProcesses).Count -gt 0) {
  Start-Sleep -Milliseconds 500
}

# A copy that ignored QUIT (older version, or one run from another folder) would
# hold the instance port and the files, so it is ended.
$left = @(Get-ZoneTradingProcesses)
foreach ($process in $left) { Stop-Process -Id $process.ProcessId -Force }
if ($left.Count -gt 0) { Start-Sleep -Seconds 2 }

if ($chartOpen) { exit 10 }
exit 0
