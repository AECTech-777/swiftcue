<#
  Starts the SwiftCue server with your saved keys (Windows user environment variables).
    .\start-server.ps1                 plain server: OpenAI answers, no sign-in
                                       (OPENAI_API_KEY, and optionally OPENAI_MODEL, as user variables)
    .\start-server.ps1 -Accounts       + sign-in and plans (test database in test-kit\server-data)
    .\start-server.ps1 -Accounts -Stripe   + Stripe test mode (needs STRIPE_* user variables, see the guide)
    .\start-server.ps1 -Network        reachable from other computers at http://<PublicAddress>:8787.
                                       Turns accounts on: nobody can use your API keys without signing in.
  Crash reports are always saved to test-kit\server-data\crashes.
  The status page (spending, limit, server state) is at http://localhost:<Port>/admin. Its sign-in is the
  ADMIN_TOKEN user variable, made on first run and copied to the clipboard each time.
#>
param([switch]$Accounts, [switch]$Stripe, [switch]$Network, [string]$PublicAddress, [int]$Port = 8787, [string]$Repo)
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
# Speech to text and OCR run in the app, on the device. The server only needs OpenAI.
$key = [Environment]::GetEnvironmentVariable("OPENAI_API_KEY", "User")
if ($key) { $env:OPENAI_API_KEY = $key; Write-Host "OPENAI_API_KEY loaded" } else { Write-Warning "OPENAI_API_KEY is not set: AI answers, solutions and debriefs will be off." }
foreach ($name in "OPENAI_MODEL", "OPENAI_REASONING_EFFORT", "OPENAI_DEEP_EFFORT", "OPENAI_BASE_URL") {
  $value = [Environment]::GetEnvironmentVariable($name, "User")
  if ($value) { Set-Item "env:$name" $value; Write-Host "$name = $value" } else { Remove-Item "env:$name" -ErrorAction SilentlyContinue }
}
$env:PORT = "$Port"
# Status page: usage ledger in the kit's data folder, sign-in token in a user variable (never in a file).
$env:USAGE_DB = Join-Path $Data "usage.db"
$limit = [Environment]::GetEnvironmentVariable("SPEND_LIMIT_USD", "User")
if ($limit) { $env:SPEND_LIMIT_USD = $limit } else { Remove-Item env:SPEND_LIMIT_USD -ErrorAction SilentlyContinue }
$admin = [Environment]::GetEnvironmentVariable("ADMIN_TOKEN", "User")
if (-not $admin) {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $admin = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  [Environment]::SetEnvironmentVariable("ADMIN_TOKEN", $admin, "User")
  Write-Host "Made a status page token and saved it as the ADMIN_TOKEN user variable."
}
$env:ADMIN_TOKEN = $admin
try { Set-Clipboard -Value $admin; $copied = " (token copied to the clipboard)" } catch { $copied = "" }
Write-Host "Status page: http://localhost:$Port/admin$copied" -ForegroundColor Cyan
$env:CRASH_DIR = Join-Path $Data "crashes"
$env:PUBLIC_URL = "http://localhost:$Port"
if ($Network) {
  # Other computers connect here. The server refuses to listen beyond this PC without sign-in.
  $Accounts = $true
  if (-not $PublicAddress) { $PublicAddress = $env:SWIFTCUE_PUBLIC_ADDRESS }
  if (-not $PublicAddress) {
    # This computer's own address: the first IPv4 address that isn't loopback or link-local.
    $PublicAddress = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
      Select-Object -First 1 -ExpandProperty IPAddress
  }
  if (-not $PublicAddress) { throw "Couldn't find this computer's address. Add -PublicAddress, for example: -PublicAddress 203.0.113.10" }
  $env:HOST = "0.0.0.0"
  $env:PUBLIC_URL = "http://${PublicAddress}:$Port"
  Write-Host "Network mode: other computers use $env:PUBLIC_URL (accounts are required)" -ForegroundColor Yellow
  $rule = Get-NetFirewallRule -DisplayName "SwiftCue server" -ErrorAction SilentlyContinue
  if (-not $rule) { Write-Warning "Windows Firewall has no 'SwiftCue server' rule yet, so other computers may be blocked. Run open-firewall.bat once (as administrator)." }
} else { Remove-Item env:HOST -ErrorAction SilentlyContinue }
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
