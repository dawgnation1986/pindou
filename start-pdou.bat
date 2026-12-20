@echo off
setlocal EnableExtensions
title Pdou Launcher

cd /d "%~dp0"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "LOGDIR=%ROOT%\storage\logs"

if not exist "%LOGDIR%" mkdir "%LOGDIR%" >nul 2>&1
if not exist "%LOGDIR%" (
  echo [ERROR] Cannot create storage\logs next to this bat file:
  echo         %ROOT%
  echo         Make sure the bat file is inside D:\Pdou and D: is writable.
  echo.
  pause
  exit /b 1
)

set "BOOTLOG=%LOGDIR%\boot.log"
echo ======================================== > "%BOOTLOG%"
echo [%date% %time%] launcher started >> "%BOOTLOG%"
echo root=%ROOT% >> "%BOOTLOG%"
echo [1/5] prepare dirs >> "%BOOTLOG%"

if not exist "%ROOT%\storage\tmp" mkdir "%ROOT%\storage\tmp" >nul 2>&1
if not exist "%ROOT%\storage\sessions" mkdir "%ROOT%\storage\sessions" >nul 2>&1

echo [2/5] find PHP >> "%BOOTLOG%"
set "PHP="

if not defined PHP if exist "D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe" set "PHP=D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
if not defined PHP if exist "D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe" set "PHP=D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
if not defined PHP if exist "D:\phpstudy\Extensions\php\php8.2.9nts\php.exe" set "PHP=D:\phpstudy\Extensions\php\php8.2.9nts\php.exe"

if not defined PHP for /d %%D in ("D:\phpstudy_pro\Extensions\php\php*" "D:\phpstudy\phpstudy_pro\Extensions\php\php*" "D:\phpstudy\Extensions\php\php*") do if not defined PHP if exist "%%~D\php.exe" set "PHP=%%~D\php.exe"
if not defined PHP for /f "delims=" %%P in ('where php 2^>nul') do if not defined PHP set "PHP=%%P"

if not defined PHP (
  echo [ERROR] php.exe not found.
  echo [ERROR] php.exe not found >> "%BOOTLOG%"
  echo Edit this bat file and set PHP manually. Example:
  echo   set "PHP=D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
  echo.
  pause
  exit /b 1
)

echo Using PHP: %PHP%
echo Using PHP: %PHP% >> "%BOOTLOG%"

"%PHP%" -v >nul 2>&1
if errorlevel 1 (
  echo [ERROR] PHP cannot run: %PHP%
  echo [ERROR] PHP cannot run >> "%BOOTLOG%"
  echo.
  pause
  exit /b 1
)

echo [3/5] stop old listeners >> "%BOOTLOG%"
for %%P in (8188 8081) do (
  for /f "tokens=5" %%A in ('netstat -ano ^| findstr /r /c:":%%P .*LISTENING"') do taskkill /f /pid %%A >nul 2>&1
)
type nul > "%LOGDIR%\web.log" 2>nul
type nul > "%LOGDIR%\realtime.log" 2>nul

echo [4/5] start services >> "%BOOTLOG%"
set "WEB_BAT=%ROOT%\bin\start-web.bat"
set "WS_BAT=%ROOT%\bin\start-collab.bat"
set "ROUTER="
set "DOCROOT="

if exist "%ROOT%\router.php" (
  set "ROUTER=%ROOT%\router.php"
  set "DOCROOT=%ROOT%"
)
if not defined ROUTER if exist "%ROOT%\public\router.php" (
  set "ROUTER=%ROOT%\public\router.php"
  set "DOCROOT=%ROOT%\public"
)

set "WEB_SRC=none"
if exist "%WEB_BAT%" (
  echo [WEB] bin\start-web.bat
  echo [WEB] source=bin >> "%BOOTLOG%"
  start "Pindou Web" /min /d "%ROOT%" cmd /d /s /c ""%WEB_BAT%" >> "%LOGDIR%\web.log" 2>&1"
  set "WEB_SRC=bin"
)
if "%WEB_SRC%"=="none" if defined ROUTER (
  echo [WEB] PHP built-in server 127.0.0.1:8188
  echo [WEB] source=php >> "%BOOTLOG%"
  start "Pindou Web" /min /d "%ROOT%" cmd /d /s /c ""%PHP%" -S 127.0.0.1:8188 -t "%DOCROOT%" "%ROUTER%" >> "%LOGDIR%\web.log" 2>&1"
  set "WEB_SRC=php"
)
if "%WEB_SRC%"=="none" (
  echo [ERROR] No web launcher found.
  echo [ERROR] Need bin\start-web.bat or router.php
  echo [ERROR] web launcher missing >> "%BOOTLOG%"
  echo.
  pause
  exit /b 1
)

set "WS_SRC=none"
if exist "%WS_BAT%" (
  echo [WS] bin\start-collab.bat
  echo [WS] source=bin >> "%BOOTLOG%"
  start "Pindou Realtime" /min /d "%ROOT%" cmd /d /s /c ""%WS_BAT%" >> "%LOGDIR%\realtime.log" 2>&1"
  set "WS_SRC=bin"
)
if "%WS_SRC%"=="none" if exist "%ROOT%\collab-server.php" (
  echo [WS] collab-server.php
  echo [WS] source=php >> "%BOOTLOG%"
  start "Pindou Realtime" /min /d "%ROOT%" cmd /d /s /c ""%PHP%" "%ROOT%\collab-server.php" >> "%LOGDIR%\realtime.log" 2>&1"
  set "WS_SRC=php"
)
if "%WS_SRC%"=="none" (
  echo [ERROR] No realtime launcher found.
  echo [ERROR] Need bin\start-collab.bat or collab-server.php
  echo [ERROR] realtime launcher missing >> "%BOOTLOG%"
  echo.
  pause
  exit /b 1
)

echo [5/5] waiting for ports >> "%BOOTLOG%"
echo.
echo Waiting for web server on port 8188 ...
call :waitport 8188 8
if not errorlevel 1 goto web_up
if not "%WEB_SRC%"=="bin" goto web_down
if not defined ROUTER goto web_down
echo [WEB] bin launcher failed, retrying with PHP built-in server...
echo [WEB] retry with PHP built-in server >> "%BOOTLOG%"
start "Pindou Web" /min /d "%ROOT%" cmd /d /s /c ""%PHP%" -S 127.0.0.1:8188 -t "%DOCROOT%" "%ROUTER%" >> "%LOGDIR%\web.log" 2>&1"
call :waitport 8188 12
if not errorlevel 1 goto web_up

:web_down
echo [ERROR] Web server failed to start on port 8188.
echo [ERROR] Web server failed port 8188 >> "%BOOTLOG%"
call :showlogs
pause
exit /b 1

:web_up
echo Web server is up.
echo [WEB] port 8188 ready >> "%BOOTLOG%"

echo Waiting for realtime server on port 8081 ...
call :waitport 8081 8
if not errorlevel 1 goto ws_up
if not "%WS_SRC%"=="bin" goto ws_down
if not exist "%ROOT%\collab-server.php" goto ws_down
echo [WS] bin launcher failed, retrying with collab-server.php...
echo [WS] retry with collab-server.php >> "%BOOTLOG%"
start "Pindou Realtime" /min /d "%ROOT%" cmd /d /s /c ""%PHP%" "%ROOT%\collab-server.php" >> "%LOGDIR%\realtime.log" 2>&1"
call :waitport 8081 12
if not errorlevel 1 goto ws_up

:ws_down
echo [ERROR] Realtime server failed to start on port 8081.
echo [ERROR] Realtime server failed port 8081 >> "%BOOTLOG%"
call :showlogs
pause
exit /b 1

:ws_up
echo Realtime server is up.
echo [WS] port 8081 ready >> "%BOOTLOG%"

echo.
echo   Pdou is running.
echo   Web : http://127.0.0.1:8188
echo   WS  : ws://127.0.0.1:8081/ws
echo   Data: %ROOT%\storage
echo   Logs: %LOGDIR%
echo.
echo [%date% %time%] STARTED OK >> "%BOOTLOG%"
start "" "http://127.0.0.1:8188/"
echo Services are running in background. Press any key to close this window.
pause >nul
exit /b 0

:showlogs
echo.
echo -------- boot.log --------
if exist "%BOOTLOG%" type "%BOOTLOG%"
echo.
echo -------- web.log --------
if exist "%LOGDIR%\web.log" type "%LOGDIR%\web.log"
echo.
echo -------- realtime.log --------
if exist "%LOGDIR%\realtime.log" type "%LOGDIR%\realtime.log"
echo.
echo Logs folder: %LOGDIR%
exit /b 0

:waitport
set "PORT=%~1"
set "MAXTRY=%~2"
set /a TRY=0
:waitloop
set /a TRY+=1
netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul 2>&1
if not errorlevel 1 exit /b 0
if %TRY% geq %MAXTRY% exit /b 1
timeout /t 1 /nobreak >nul
goto waitloop
