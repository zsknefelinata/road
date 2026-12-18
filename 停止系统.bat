@echo off
rem ASCII-only wrapper
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_stopper.ps1"
