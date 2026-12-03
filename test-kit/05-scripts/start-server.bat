@echo off
rem Double-click to start the SwiftCue server with your saved keys.
rem Extra options are passed on, for example:  start-server.bat -Accounts
title SwiftCue server
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-server.ps1" %*
echo.
echo The server has stopped. Press any key to close this window.
pause >nul
