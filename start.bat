@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Запуск проверки актуальности ГОСТ...
start "" "http://127.0.0.1:8765/"
where py >nul 2>nul
if %ERRORLEVEL%==0 (
  py -3 server.py
) else (
  python server.py
)
if errorlevel 1 pause
