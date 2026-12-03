<#
  Shows what the server has turned on, and lists crash reports it has received.
    .\check-server.ps1
    .\check-server.ps1 -SendTestError    also posts a fake JavaScript error report
#>
param([string]$Server = "http://localhost:8787", [switch]$SendTestError)
try { $health = Invoke-RestMethod "$Server/health" } catch { Write-Host "Server not reachable at $Server" -ForegroundColor Red; exit 1 }
$health | Format-List
if ($SendTestError) {
  $body = @{ message = "Manual test error from check-server.ps1"; stack = "Error: test`n    at check-server.ps1"; source = "renderer"; version = "test"; platform = "win32" } | ConvertTo-Json
  Invoke-RestMethod -Method Post "$Server/v1/errors" -ContentType "application/json" -Body $body | Out-Null
  Write-Host "Test error sent." -ForegroundColor Green
}
$dir = Join-Path $PSScriptRoot "..\server-data\crashes"
if (Test-Path $dir) {
  Write-Host "`nCrash reports in ${dir}:"
  Get-ChildItem $dir -Recurse -File | Sort-Object LastWriteTime | Format-Table LastWriteTime, Length, Name -AutoSize
}
