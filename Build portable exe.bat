@echo off
cd /d "%~dp0"
if not exist node_modules (
  call npm install
  if errorlevel 1 goto fail
)
call npm run dist:portable
if errorlevel 1 goto fail
echo.
echo Done. Your portable program and Start Demo.cmd / Start Live.cmd are in the "release" folder.
start "" "%~dp0release"
pause
exit /b 0
:fail
echo.
echo Something went wrong. Is Node.js installed? See README.md
pause
