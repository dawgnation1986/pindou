@echo off
rem Pindou LAN web server: listens on 0.0.0.0:8188 so phones on the same Wi-Fi can open http://<PC-LAN-IP>:8188
rem Default (127.0.0.1 only) scripts stay unchanged: use bin\start-web.bat for local-only access.
setlocal
cd /d "%~dp0.."
set "ROOT=%~dp0.."
set "TMP=%ROOT%\storage\tmp"
set "TEMP=%ROOT%\storage\tmp"
set "PINDOU_HOST=0.0.0.0"
set "PHP=D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
if not exist "%PHP%" (
  echo PHP not found: %PHP%
  exit /b 1
)
if not exist "%ROOT%\storage\tmp" mkdir "%ROOT%\storage\tmp"
if not exist "%ROOT%\storage\logs" mkdir "%ROOT%\storage\logs"
echo Pindou web (LAN): http://0.0.0.0:8188  - open http://^<this-PC-LAN-IP^>:8188 on your phone
"%PHP%" -d sys_temp_dir="%ROOT%\storage\tmp" -d upload_tmp_dir="%ROOT%\storage\tmp" -d session.save_path="%ROOT%\storage\sessions" -d upload_max_filesize=64M -d post_max_size=72M -S 0.0.0.0:8188 -t "%ROOT%\public" "%ROOT%\public\router.php" >> "%ROOT%\storage\logs\web.log" 2>&1
