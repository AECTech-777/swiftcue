@echo off
rem Double-click to start the SwiftCue server with sign-in and plans (guide stage K).
title SwiftCue server (accounts)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-server.ps1" -Accounts %*
echo.
echo The server has stopped. Press any key to close this window.
pause >nul
