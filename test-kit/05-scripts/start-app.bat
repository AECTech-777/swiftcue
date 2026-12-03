@echo off
rem Double-click to start SwiftCue with the test profile (no rebuild).
rem Extra options are passed on, for example:  start-app.bat -Fresh
title SwiftCue app (test profile)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-app.ps1" -NoBuild %*
echo.
echo SwiftCue has closed. Press any key to close this window.
pause >nul
