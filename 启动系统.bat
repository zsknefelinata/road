@echo off
rem ASCII-only wrapper: safe to double-click on any Windows code page
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_launcher.ps1"
if errorlevel 1 pause
