<#
  Starts the SwiftCue server with your saved keys (Windows user environment variables).
    .\start-server.ps1                 plain server: Deepgram + Claude, no sign-in
    .\start-server.ps1 -Accounts       + sign-in and plans (test database in test-kit\server-data)
    .\start-server.ps1 -Accounts -Stripe   + Stripe test mode (needs STRIPE_* user variables, see the guide)
  Crash reports are always saved to test-kit\server-data\crashes.
#>
param([switch]$Accounts, [switch]$Stripe, [int]$Port = 8787, [string]$Repo)
if (-not $Repo) {
  # The kit's parent folder when the kit sits inside the repo, otherwise the usual repo location.
  $Repo = @((Join-Path $PSScriptRoot "..\.."), "D:\Development\03-SwiftCue") | Where-Object { Test-Path (Join-Path $_ "apps\desktop\package.json") } | Select-Object -First 1
}
if (-not $Repo -or -not (Test-Path (Join-Path $Repo "apps\desktop\package.json"))) { throw "Can't find the SwiftCue repo. Add -Repo with its folder, for example: -Repo D:\Development\03-SwiftCue" }
$Repo = (Resolve-Path $Repo).Path
Write-Host "SwiftCue repo: $Repo"
$Data = Join-Path $PSScriptRoot "..\server-data"
New-Item -ItemType Directory -Force (Join-Path $Data "crashes") | Out-Null
$Data = (Resolve-Path $Data).Path
foreach ($name in "ANTHROPIC_API_KEY", "DEEPGRAM_API_KEY") {
  $value = [Environment]::GetEnvironmentVariable($name, "User")
  if ($value) { Set-Item "env:$name" $value; Write-Host "$name loaded" } else { Write-Warning "$name is not set: that feature will be off." }
}
$env:PORT = "$Port"
$env:CRASH_DIR = Join-Path $Data "crashes"
$env:PUBLIC_URL = "http://localhost:$Port"
if ($Accounts) {
  $env:ACCOUNTS_DB = Join-Path $Data "accounts.db"
  Write-Host "Accounts ON, database: $env:ACCOUNTS_DB"
} else { Remove-Item env:ACCOUNTS_DB -ErrorAction SilentlyContinue }
if ($Stripe) {
  if (-not $Accounts) { throw "-Stripe needs -Accounts." }
  foreach ($name in "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_PRO", "STRIPE_PRICE_CREDITS") {
    $value = [Environment]::GetEnvironmentVariable($name, "User")
    if (-not $value) { throw "$name is not set. See guide stage F1." }
    if ($name -eq "STRIPE_SECRET_KEY" -and -not $value.StartsWith("sk_test_")) { throw "Use a TEST key (sk_test_...) for testing." }
    Set-Item "env:$name" $value
  }
  Write-Host "Stripe test mode ON"
}
Set-Location $Repo
npm run server
