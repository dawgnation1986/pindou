@echo off
chcp 65001 >nul
setlocal EnableExtensions
title 豆纸铺

cd /d "%~dp0"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "LOGDIR=%ROOT%\storage\logs"

if not exist "%ROOT%\storage\tmp" mkdir "%ROOT%\storage\tmp"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
if not exist "%ROOT%\storage\sessions" mkdir "%ROOT%\storage\sessions"

rem ====== 1. 查找 PHP ======
rem 如自动查找失败，可把下面这行取消注释并改成你的实际路径：
rem set "PHP=D:\你的路径\php.exe"
set "PHP="

for %%P in (
  "D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
  "D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
) do (
  if not defined PHP if exist "%%~P" set "PHP=%%~P"
)

if not defined PHP (
  for /d %%D in ("D:\phpstudy_pro\Extensions\php\php8*") do (
    if not defined PHP if exist "%%~D\php.exe" set "PHP=%%~D\php.exe"
  )
)
if not defined PHP (
  for /d %%D in ("D:\phpstudy\phpstudy_pro\Extensions\php\php8*") do (
    if not defined PHP if exist "%%~D\php.exe" set "PHP=%%~D\php.exe"
  )
)
if not defined PHP (
  for /f "delims=" %%P in ('where php 2^>nul') do (
    if not defined PHP set "PHP=%%P"
  )
)

if not defined PHP (
  echo [错误] 没有找到 php.exe。
  echo         请打开本脚本，把 PHP 变量改成你的 php.exe 实际路径，例如：
  echo         D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe
  echo.
  pause
  exit /b 1
)

"%PHP%" -v >nul 2>&1
if errorlevel 1 (
  echo [错误] PHP 无法正常运行：%PHP%
  echo.
  pause
  exit /b 1
)
echo   使用 PHP：%PHP%

rem ====== 2. 停掉占用 8188 / 8081 的旧进程 ======
for %%P in (8188 8081) do (
  for /f "tokens=5" %%A in ('netstat -ano ^| findstr /r /c:":%%P .*LISTENING"') do (
    taskkill /f /pid %%A >nul 2>&1
  )
)
type nul > "%LOGDIR%\web.log" 2>nul
type nul > "%LOGDIR%\realtime.log" 2>nul

rem ====== 3. 启动服务 ======
set "WEB_BAT=%ROOT%\bin\start-web.bat"
set "WS_BAT=%ROOT%\bin\start-collab.bat"
set "ROUTER="
if exist "%ROOT%\router.php" set "ROUTER=%ROOT%\router.php"
if not defined ROUTER if exist "%ROOT%\public\router.php" set "ROUTER=%ROOT%\public\router.php"

if exist "%WEB_BAT%" (
  echo   启动 Web：bin\start-web.bat
  start "Pindou Web" /min /d "%ROOT%" cmd /d /s /c ""%WEB_BAT%" >> "%LOGDIR%\web.log" 2>&1"
) else if defined ROUTER (
  echo   启动 Web：PHP 内置服务器 127.0.0.1:8188
  start "Pindou Web" /min /d "%ROOT%" cmd /d /s /c ""%PHP%" -S 127.0.0.1:8188 "%ROUTER%" >> "%LOGDIR%\web.log" 2>&1"
) else (
  echo [错误] 找不到 bin\start-web.bat，也找不到 router.php 或 public\router.php。
  echo.
  pause
  exit /b 1
)

if exist "%WS_BAT%" (
  echo   启动实时服务：bin\start-collab.bat
  start "Pindou Realtime" /min /d "%ROOT%" cmd /d /s /c ""%WS_BAT%" >> "%LOGDIR%\realtime.log" 2>&1"
) else if exist "%ROOT%\collab-server.php" (
  echo   启动实时服务：collab-server.php
  start "Pindou Realtime" /min /d "%ROOT%" cmd /d /s /c ""%PHP%" "%ROOT%\collab-server.php" >> "%LOGDIR%\realtime.log" 2>&1"
) else (
  echo [错误] 找不到 bin\start-collab.bat，也找不到 collab-server.php。
  echo.
  pause
  exit /b 1
)

rem ====== 4. 等待端口就绪，失败时保留窗口并显示日志 ======
echo.
echo   正在等待服务启动...
call :waitport 8188 15
if errorlevel 1 goto failed
call :waitport 8081 15
if errorlevel 1 goto failed

echo.
echo   豆纸铺已启动
echo   网站：http://127.0.0.1:8188
echo   实时：ws://127.0.0.1:8081/ws
echo   所有数据保存在 storage，日志在 storage\logs
echo.
start "" "http://127.0.0.1:8188/"
echo   服务正在后台运行，按任意键关闭本窗口。
pause >nul
exit /b 0

:failed
echo.
echo [错误] 服务没有在预期时间内启动，请查看下面的日志：
echo.
if exist "%LOGDIR%\web.log" (
  echo -------- web.log --------
  type "%LOGDIR%\web.log"
  echo.
)
if exist "%LOGDIR%\realtime.log" (
  echo -------- realtime.log --------
  type "%LOGDIR%\realtime.log"
  echo.
)
echo 日志目录：%LOGDIR%
echo.
pause
exit /b 1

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
