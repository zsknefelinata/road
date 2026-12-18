@echo off
chcp 65001 >nul
title Low-carbon decision backend
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js was not found on this computer.
  echo         Install Node.js 22 LTS or later from https://nodejs.org/
  echo         Then reopen this window and run start.bat again.
  echo.
  pause
  exit /b 1
)

node scripts\check-env.mjs
if errorlevel 1 (
  pause
  exit /b 1
)

echo.
echo   Starting server... press Ctrl+C to stop.
echo.
node server\main.ts
echo.
pause
