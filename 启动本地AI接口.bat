@echo off
setlocal
chcp 65001 >nul
title AdLedger Local Agent Bridge (127.0.0.1:3847)
cd /d "%~dp0"

set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
  ) else if exist "%ProgramFiles(x86)%\nodejs\node.exe" (
    set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
  ) else (
    echo.
    echo [ERROR] Node.js not found. Please install Node.js first: https://nodejs.org/
    echo.
    pause
    exit /b 1
  )
)

"%NODE_EXE%" "bridge\server.js"
echo.
pause
