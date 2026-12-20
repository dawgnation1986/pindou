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
"%PHP%" -d sys_temp_dir="%ROOT%\storage\tmp" -d upload_tmp_dir="%ROOT%\storage\tmp" -d session.save_path="%ROOT%\storage\sessions" "%~dp0collab-server.php" >> "%ROOT%\storage\logs\collab.log" 2>&1
