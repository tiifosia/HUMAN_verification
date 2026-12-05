@echo off
chcp 65001 >nul
rem Windows 실행 파일: 더블클릭하면 로컬 서버와 크롬 창 두 개(운영자, 관객)를 연다.
cd /d "%~dp0"

set PORT=8000
set PROFILE=%LOCALAPPDATA%\HumanVerificationChrome
set FLAGS=--user-data-dir="%PROFILE%" --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check

where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)

start "HUMAN VERIFICATION server" %PY% serve.py %PORT%
timeout /t 2 /nobreak >nul

start "" chrome %FLAGS% --new-window http://localhost:%PORT%/operator.html
timeout /t 2 /nobreak >nul
start "" chrome %FLAGS% --new-window http://localhost:%PORT%/audience.html

echo 관객 화면 창을 모니터로 옮긴 뒤 F11 (전체 화면).
echo 서버 창(HUMAN VERIFICATION server)을 닫으면 서버가 꺼집니다.
timeout /t 5 >nul
