#!/bin/bash
# macOS 실행 파일: 더블클릭하면 로컬 서버를 켜고 맥북 화면에 운영자 화면을 연다.
# 관객 화면은 운영자 화면 위쪽 '관객 화면 열기' 버튼으로 게스트 모니터에 전체 화면으로 뜬다.
# 처음 한 번은 터미널에서  chmod +x start.command  가 필요할 수 있다.
cd "$(dirname "$0")" || exit 1

PORT=8000
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PROFILE="$HOME/.human-verification-chrome"

if [ ! -x "$CHROME" ]; then
  echo "크롬을 찾지 못했습니다: $CHROME"
  echo "Google Chrome을 '응용 프로그램' 폴더에 설치해 주세요."
  read -r -p "엔터를 누르면 닫힙니다."
  exit 1
fi

# 이미 떠 있는 서버가 없으면 실행
if ! curl -s -o /dev/null "http://localhost:$PORT/config.json"; then
  python3 serve.py "$PORT" &
  sleep 1
fi

# 전시 전용 크롬 프로필 · 비프음 자동재생 허용 · 주소창 없는 앱 창
"$CHROME" \
  --user-data-dir="$PROFILE" \
  --autoplay-policy=no-user-gesture-required \
  --no-first-run --no-default-browser-check \
  --start-maximized \
  --app="http://localhost:$PORT/operator.html" >/dev/null 2>&1 &

echo "운영자 화면이 열리면 위쪽 '관객 화면 열기'를 누르세요."
echo "이 창을 닫으면 서버가 꺼집니다."
wait
