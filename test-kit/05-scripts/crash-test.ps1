<#
  Makes the running test app (started with start-app.ps1) report a JavaScript error, or
  crash its window for real, so you can check crash reporting.
    .\crash-test.ps1 -JsError   an uncaught JavaScript error
    .\crash-test.ps1 -Crash     a real renderer crash (the window goes blank; restart the app after)
#>
param([switch]$JsError, [switch]$Crash, [int]$DebugPort = 9333)
if (-not ($JsError -or $Crash)) { throw "Choose -JsError or -Crash." }
node (Join-Path $PSScriptRoot "crash-test.mjs") $DebugPort $(if ($Crash) { "crash" } else { "error" })
