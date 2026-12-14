$ErrorActionPreference = "Stop"

$ServerPath = "C:\Users\KatlynLowery\screentinker\server"
$Port = 3001

Write-Host "`n=== ScreenTinker ===" -ForegroundColor Cyan

if (!(Test-Path "$ServerPath\package.json")) {
    throw "Server folder not found."
}

$LanIP = (Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object {
        $_.InterfaceAlias -eq "Wi-Fi" -and
        $_.IPAddress -notlike "169.254.*"
    } | Select-Object -First 1 -ExpandProperty IPAddress)

$env:SELF_HOSTED = "true"

$Listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue

if ($Listener) {
    $ServerProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($Listener[0].OwningProcess)"

    if ($ServerProcess.CommandLine -like "*server.js*") {
        Write-Host "ScreenTinker is already running." -ForegroundColor Green
        Write-Host "Android URL: http://${LanIP}:$Port" -ForegroundColor Green
        Write-Host "Existing process: $($ServerProcess.ProcessId)"
        exit 0
    }

    throw "Port $Port is being used by another application."
}

Write-Host "Android URL: http://${LanIP}:$Port" -ForegroundColor Green
Set-Location $ServerPath
npm start
