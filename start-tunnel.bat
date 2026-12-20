@echo off
chcp 65001 >nul
setlocal EnableExtensions
title 豆纸铺 · Cloudflare 免费隧道

cd /d "%~dp0"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

rem 所有临时/缓存都留在项目内，不写系统盘
if not exist "%ROOT%\.cache\tmp" mkdir "%ROOT%\.cache\tmp"
if not exist "%ROOT%\.cache\home" mkdir "%ROOT%\.cache\home"
set "TMP=%ROOT%\.cache\tmp"
set "TEMP=%ROOT%\.cache\tmp"
set "HOME=%ROOT%\.cache\home"
set "TUNNEL_PROXY_PORT=8190"

rem ====== 1. 启动单端口代理：HTTP -> 8188，WebSocket /ws -> 8081 ======
where node >nul 2>nul
if errorlevel 1 (
  echo 没有找到 node，请先安装 Node.js 或在 PATH 中可用。
  pause
  exit /b 1
)
echo 正在启动豆纸铺隧道代理（127.0.0.1:8190 -> Web 8188 / WS 8081）...
start "豆纸铺 隧道代理" /min cmd /c "node bin\tunnel-proxy.mjs"

rem ====== 2. 查找 cloudflared ======
set "CLOUDFLARED="
if exist "C:\Program Files (x86)\cloudflared\cloudflared.exe" set "CLOUDFLARED=C:\Program Files (x86)\cloudflared\cloudflared.exe"
if not defined CLOUDFLARED if exist "C:\Program Files\cloudflared\cloudflared.exe" set "CLOUDFLARED=C:\Program Files\cloudflared\cloudflared.exe"
if not defined CLOUDFLARED if exist "%ROOT%\bin\cloudflared.exe" set "CLOUDFLARED=%ROOT%\bin\cloudflared.exe"
if not defined CLOUDFLARED (
  for /f "delims=" %%P in ('where cloudflared 2^>nul') do (
    if not defined CLOUDFLARED set "CLOUDFLARED=%%P"
  )
)
if not defined CLOUDFLARED (
  echo 没有找到 cloudflared。请先安装：winget install --id Cloudflare.cloudflared
  echo 或到 https://github.com/cloudflare/cloudflared/releases 下载 cloudflared.exe 放到 bin\ 目录。
  pause
  exit /b 1
)

echo.
echo 正在开启 Cloudflare 免费隧道（quick tunnel），请稍等几秒...
echo 下面日志里会出现形如  https://xxxx-xxxx.trycloudflare.com  的地址，
echo 把它填进手机 App 右上角「地址」即可远程访问（每次重启地址都会变）。
echo 使用期间请保持本窗口开启；按 Ctrl+C 可关闭隧道（代理窗口可一并关掉）。
echo.
"%CLOUDFLARED%" tunnel --no-autoupdate --protocol http2 --edge-ip-version 4 --url "http://127.0.0.1:%TUNNEL_PROXY_PORT%"
echo.
echo 隧道已停止。
pause
