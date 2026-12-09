@echo off
rem Double-click to start the SwiftCue server for other computers (sign-in required).
rem They connect to http://(this computer's address):8787, the address built into the SwiftCue installer.
title SwiftCue server (network)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-server.ps1" -Network %*
echo.
echo The server has stopped. Press any key to close this window.
pause >nul
