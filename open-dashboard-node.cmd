@echo off
setlocal
set "noOpen="
for %%A in (%*) do if /i "%%~A"=="--no-open" set "noOpen=1"
pushd "%~dp0" || exit /b 1
where.exe node >nul 2>nul
if errorlevel 1 (
  echo Copilot Pulse needs Node.js 18 or newer on PATH. No npm install is needed.
  if not defined noOpen pause
  exit /b 1
)
node ".\src\node\collect.js" %*
if errorlevel 1 (
  if not defined noOpen pause
  exit /b 1
)
if not defined noOpen start "" "%CD%\src\my-usage.html"
popd
