@echo off
setlocal
cd /d "%~dp0.."
set "ROOT=%~dp0.."
set "TMP=%ROOT%\storage\tmp"
set "TEMP=%ROOT%\storage\tmp"
set "PHP=D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe"
if not exist "%PHP%" (
  echo PHP not found: %PHP%
  exit /b 1
)
if not exist "%ROOT%\storage\tmp" mkdir "%ROOT%\storage\tmp"
if not exist "%ROOT%\storage\logs" mkdir "%ROOT%\storage\logs"
"%PHP%" -d sys_temp_dir="%ROOT%\storage\tmp" -d upload_tmp_dir="%ROOT%\storage\tmp" -d session.save_path="%ROOT%\storage\sessions" -d upload_max_filesize=64M -d post_max_size=72M -S 127.0.0.1:8188 -t "%ROOT%\public" "%ROOT%\public\router.php" >> "%ROOT%\storage\logs\web.log" 2>&1
