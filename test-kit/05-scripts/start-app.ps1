<#
  Starts the SwiftCue desktop app with a SEPARATE test profile, so your real documents and
  history are never touched. The profile lives in test-kit\profiles\<name>.
    .\start-app.ps1                  reuse the "main" test profile
    .\start-app.ps1 -Fresh           start from an empty profile (previous one is renamed, not deleted)
    .\start-app.ps1 -Name second     use another profile
  The app opens a debugging port (default 9333) so crash-test.ps1 can reach it.
#>
param([switch]$Fresh, [string]$Name = "main", [int]$DebugPort = 9333, [switch]$NoBuild, [string]$Repo)
if (-not $Repo) {
  # The kit's parent folder when the kit sits inside the repo, otherwise the usual repo location.
  $Repo = @((Join-Path $PSScriptRoot "..\.."), "D:\Development\03-SwiftCue") | Where-Object { Test-Path (Join-Path $_ "apps\desktop\package.json") } | Select-Object -First 1
}
if (-not $Repo -or -not (Test-Path (Join-Path $Repo "apps\desktop\package.json"))) { throw "Can't find the SwiftCue repo. Add -Repo with its folder, for example: -Repo D:\Development\03-SwiftCue" }
$Repo = (Resolve-Path $Repo).Path
Write-Host "SwiftCue repo: $Repo"
$Profiles = Join-Path $PSScriptRoot "..\profiles"
New-Item -ItemType Directory -Force $Profiles | Out-Null
$ProfileDir = Join-Path (Resolve-Path $Profiles).Path $Name
if ($Fresh -and (Test-Path $ProfileDir)) {
  $old = "$ProfileDir.old-" + (Get-Date -Format "yyyyMMdd-HHmmss")
  Rename-Item $ProfileDir $old
  Write-Host "Previous profile kept at $old"
}
Set-Location $Repo
if (-not $NoBuild) { npm run build -w @swiftcue/desktop; if ($LASTEXITCODE) { throw "Build failed." } }
$env:SWIFTCUE_USER_DATA = $ProfileDir
Write-Host "Test profile: $ProfileDir"
& (Join-Path $Repo "node_modules\.bin\electron.cmd") (Join-Path $Repo "apps\desktop") "--remote-debugging-port=$DebugPort"
