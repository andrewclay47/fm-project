@echo off
REM Double-click to start the Els Tricolors stream server.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. In PowerShell run: winget install -e --id OpenJS.NodeJS.LTS & pause & exit /b 1)
if not exist node_modules (echo Installing packages... & call npm install --no-fund --no-audit || (pause & exit /b 1))
REM First run: set up Python for OCR. The server still starts if this fails.
if not exist .venv node scripts\doctor.js --setup
node scripts\start.js
pause
