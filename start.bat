@echo off
chcp 65001 >nul
rem Windows 실행 파일: 더블클릭하면 로컬 서버를 켜고 노트북 화면에 운영자 화면을 연다.
rem 관객 화면은 운영자 화면 위쪽 '관객 화면 열기' 버튼으로 게스트 모니터에 전체 화면으로 뜬다.
cd /d "%~dp0"

set PORT=8000
set PROFILE=%LOCALAPPDATA%\HumanVerificationChrome

where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)

start "HUMAN VERIFICATION server" %PY% serve.py %PORT%
timeout /t 2 /nobreak >nul

start "" chrome --user-data-dir="%PROFILE%" --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check --start-maximized --app=http://localhost:%PORT%/operator.html

echo 운영자 화면이 열리면 위쪽 '관객 화면 열기'를 누르세요.
echo 서버 창(HUMAN VERIFICATION server)을 닫으면 서버가 꺼집니다.
timeout /t 5 >nul
