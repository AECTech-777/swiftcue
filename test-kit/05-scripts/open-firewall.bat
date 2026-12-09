@echo off
rem Run once: lets other computers reach the SwiftCue server on TCP port 8787.
rem Asks for administrator rights, then adds one inbound Windows Firewall rule named "SwiftCue server".
rem To remove it later:  netsh advfirewall firewall delete rule name="SwiftCue server"
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
netsh advfirewall firewall show rule name="SwiftCue server" >nul 2>&1
if not errorlevel 1 (
  echo The "SwiftCue server" firewall rule already exists.
) else (
  netsh advfirewall firewall add rule name="SwiftCue server" dir=in action=allow protocol=TCP localport=8787
  echo Added the "SwiftCue server" firewall rule for TCP port 8787.
)
echo Press any key to close this window.
pause >nul
