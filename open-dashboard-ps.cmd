@echo off
setlocal
set "noOpen="
for %%A in (%*) do if /i "%%~A"=="--no-open" set "noOpen=1"
pushd "%~dp0" || exit /b 1
where.exe pwsh >nul 2>nul
if errorlevel 1 (
  powershell.exe -NoProfile -File ".\src\powershell\collect.ps1" %*
) else (
  pwsh -NoProfile -File ".\src\powershell\collect.ps1" %*
)
if errorlevel 1 (
  echo PowerShell collection failed. If script execution is restricted, follow your organization's policy or choose another runner.
  if not defined noOpen pause
  exit /b 1
)
if not defined noOpen start "" "%CD%\src\my-usage.html"
popd
