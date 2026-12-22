@echo off
setlocal
set "noOpen="
for %%A in (%*) do if /i "%%~A"=="--no-open" set "noOpen=1"
pushd "%~dp0" || exit /b 1
py -3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 (
  py -3 ".\src\python\collect.py" %*
  goto collected
)
python -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 (
  python ".\src\python\collect.py" %*
  goto collected
)
python3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if errorlevel 1 (
  echo Copilot Pulse needs Python 3.10 or newer via py -3, python or python3. No pip install is needed.
  if not defined noOpen pause
  exit /b 1
)
python3 ".\src\python\collect.py" %*
:collected
if errorlevel 1 (
  if not defined noOpen pause
  exit /b 1
)
if not defined noOpen start "" "%CD%\src\my-usage.html"
popd
