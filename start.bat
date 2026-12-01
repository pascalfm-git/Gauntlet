@echo off
setlocal
cd /d "%~dp0"

echo Opening Windows Firewall for Gauntlet (port 8765)...
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Requesting Administrator permission for the firewall rule...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

netsh advfirewall firewall delete rule name="Gauntlet Sync 8765" >nul 2>&1
netsh advfirewall firewall add rule name="Gauntlet Sync 8765" dir=in action=allow protocol=TCP localport=8765 profile=any enable=yes >nul
if %errorlevel% equ 0 (
  echo Firewall rule added: allow TCP 8765 on all profiles.
) else (
  echo Could not add firewall rule. Other phones may still be blocked.
)

echo.
py -u server.py --port 8765
pause
