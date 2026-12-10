@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 18 或更高版本，再重新打开此文件。
  pause
  exit /b 1
)
node.exe "%~dp0bridge\windows.js"
set "AGENT_SETUP_STATUS=%errorlevel%"
pause
exit /b %AGENT_SETUP_STATUS%
