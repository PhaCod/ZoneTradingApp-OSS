param(
    [string]$Url,
    [string]$AppDirectory = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
try {
    $taskExe = Join-Path $AppDirectory 'ZoneTradingServer.exe'
    if (-not (Test-Path -LiteralPath $taskExe)) { throw 'Extract the complete new package before running this tool.' }
    if (-not $Url) {
        Add-Type -AssemblyName Microsoft.VisualBasic
        $Url = [Microsoft.VisualBasic.Interaction]::InputBox('Paste the CURRENT https://...trycloudflare.com URL. This tool will not create a new tunnel.', 'Keep current Share link')
    }
    if ($Url -notmatch '^https://[a-z0-9][a-z0-9-]*\.trycloudflare\.com$') { throw 'A complete Quick Tunnel URL is required.' }
    $taskProcesses = @(Get-CimInstance Win32_Process)
    # Match an actual ZoneTrading launcher parent; never pick arbitrary cloudflared.
    $taskCandidates = @($taskProcesses | Where-Object {
        $taskChild = $_
        $taskParent = $taskProcesses | Where-Object { $_.ProcessId -eq $taskChild.ParentProcessId }
        $taskChild.Name -eq 'cloudflared.exe' -and
        $taskChild.CommandLine -match '--url\s+http://127\.0\.0\.1:(\d+)' -and
        $taskParent.Name -eq 'ZoneTradingServer.exe' -and
        $taskParent.CommandLine -notmatch '--mt5-worker'
    })
    if ($taskCandidates.Count -ne 1) { throw 'Expected exactly one existing ZoneTrading Quick Tunnel. Leave the old app and Share running.' }
    $taskTunnel = $taskCandidates[0]
    $taskPortMatch = [regex]::Match($taskTunnel.CommandLine, '--url\s+http://127\.0\.0\.1:(\d+)')
    $taskPort = [int]$taskPortMatch.Groups[1].Value
    $taskParent = $taskProcesses | Where-Object { $_.ProcessId -eq $taskTunnel.ParentProcessId }
    if ([IO.Path]::GetFullPath($taskParent.ExecutablePath) -eq [IO.Path]::GetFullPath($taskExe)) { throw 'Run this tool from the NEW extracted app folder, not the running old app folder.' }
    $taskMessage = "Keep the OLD app open (you may minimize it to the tray).`n`nIn the OLD app:`n1. Stop the SERVER only.`n2. Disconnect MT5 instances from ZoneTrading (do not close the MT5 terminals).`n3. Do NOT Disable sharing or Quit the old launcher.`n`nClick OK after these steps. The new app will reuse port $taskPort and the CURRENT link. No process will be stopped by this tool."
    if ([Windows.Forms.MessageBox]::Show($taskMessage, 'Keep current tunnel during update', 'OKCancel', 'Information') -ne 'OK') { exit 0 }
    $taskFresh = @(Get-CimInstance Win32_Process)
    if (@($taskFresh | Where-Object { $_.ParentProcessId -eq $taskParent.ProcessId -and $_.CommandLine -match '--mt5-worker' }).Count) { throw 'MT5 workers in the old launcher are still connected. Disconnect them first; MT5 windows can remain open.' }
    $taskListener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $taskPort)
    try { $taskListener.Start() } catch { throw "Port $taskPort is still busy. Stop only the old server first." } finally { $taskListener.Stop() }
    function Get-TaskIdentity($taskItem) {
        $taskProcess = [Diagnostics.Process]::GetProcessById($taskItem.ProcessId)
        return @{ pid = [int]$taskItem.ProcessId; stamp = $taskProcess.StartTime.ToUniversalTime().ToFileTimeUtc().ToString(); exe = $taskItem.ExecutablePath }
    }
    $taskSaved = Get-TaskIdentity $taskTunnel
    $taskSaved.parent = Get-TaskIdentity $taskParent
    $taskSaved.port = $taskPort
    $taskSaved.url = $Url
    $taskSaved.online = $true
    $taskFolder = Join-Path $env:APPDATA 'ZoneTrading\tunnel-handoff'
    New-Item -ItemType Directory -Path $taskFolder -Force | Out-Null
    $taskFile = Join-Path $taskFolder 'existing-link.json'
    $taskSaved | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $taskFile -Encoding UTF8
    Start-Process -FilePath $taskExe -ArgumentList @('--reuse-tunnel-file', ('"' + $taskFile + '"'), '--port', "$taskPort") -WindowStyle Hidden
} catch {
    [Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Tunnel update could not start', 'OK', 'Error') | Out-Null
    exit 1
}
