@echo off
chcp 65001 >nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*Pdou*router.php*' -or $_.CommandLine -like '*Pdou*collab-server.php*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
echo 豆纸铺服务已停止。
timeout /t 1 /nobreak >nul
