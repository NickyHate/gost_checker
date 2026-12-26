@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Запуск проверки актуальности ГОСТ...
echo Не закрывайте окна проверки, пока пользуетесь сайтом.

set "PY_CMD="
where py >nul 2>nul
if %ERRORLEVEL%==0 set "PY_CMD=py -3"
if not defined PY_CMD (
  where python >nul 2>nul
  if %ERRORLEVEL%==0 set "PY_CMD=python"
)
if not defined PY_CMD (
  echo Не найден Python 3. Установите его с https://www.python.org/downloads/ и снова запустите start.bat.
  pause
  exit /b 1
)

start "gost-checker-server" /min %PY_CMD% server.py

set "READY="
for /l %%i in (1,1,25) do (
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8765/api/health -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
  if not errorlevel 1 (
    set "READY=1"
    goto :opened
  )
  timeout /t 1 /nobreak >nul
)

:opened
if not defined READY (
  echo Сервер проверки не ответил на http://127.0.0.1:8765/
  echo Откройте окно gost-checker-server и посмотрите текст ошибки.
  pause
  exit /b 1
)

start "" "http://127.0.0.1:8765/"
echo Сервер запущен: http://127.0.0.1:8765/
echo Если закрыть окно gost-checker-server, проверка перестанет отвечать.
pause
