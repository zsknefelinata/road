@echo off
chcp 65001 >nul
title Verify - low-carbon decision backend
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js was not found. Install Node.js 22 LTS or later: https://nodejs.org/
  echo.
  pause
  exit /b 1
)

node scripts\check-env.mjs
if errorlevel 1 (
  pause
  exit /b 1
)

node scripts\verify.mjs
set CODE=%ERRORLEVEL%
echo.
if "%CODE%"=="0" (
  echo   [OK] Verification passed. Exit code 0.
) else (
  echo   [FAILED] Verification failed. Exit code %CODE%.
)
pause
exit /b %CODE%
