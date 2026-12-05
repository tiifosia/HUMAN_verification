#!/bin/bash
# macOS 실행 파일: 더블클릭하면 로컬 서버와 크롬 창 두 개(운영자·관객)를 연다.
# 처음 한 번은 터미널에서  chmod +x start.command  가 필요할 수 있다.
cd "$(dirname "$0")" || exit 1

PORT=8000
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PROFILE="$HOME/.human-verification-chrome"
FLAGS=(--user-data-dir="$PROFILE" --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check)

# 이미 떠 있는 서버가 없으면 실행
if ! curl -s -o /dev/null "http://localhost:$PORT/config.json"; then
  python3 serve.py "$PORT" &
  sleep 1
fi

"$CHROME" "${FLAGS[@]}" --new-window "http://localhost:$PORT/operator.html" >/dev/null 2>&1 &
sleep 2
"$CHROME" "${FLAGS[@]}" --new-window "http://localhost:$PORT/audience.html" >/dev/null 2>&1 &

echo "관객 화면 창을 모니터로 옮긴 뒤 ⌘+Ctrl+F (또는 보기 > 전체 화면)."
echo "이 창을 닫으면 서버가 꺼집니다."
wait
