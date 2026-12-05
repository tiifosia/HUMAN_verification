#!/usr/bin/env bash
# 테스트용 임시 표본 영상 25개를 만든다. (실제 영상이 오면 같은 이름으로 덮어쓰기)
# 규격: 세로 4:5, 1080x1350, 6초(180프레임), 30fps, H.264, 소리 없음
# 아래쪽 진행 막대의 검은 표시가 6초 동안 왼쪽→오른쪽으로 움직여 다섯 칸의 동기화를 눈으로 확인할 수 있다.
# 사용법: tools/make_placeholder_videos.sh <한글 지원 폰트 파일(.otf/.ttf)>
set -euo pipefail

FONT="${1:?한글 폰트 파일 경로를 넘겨 주세요 (예: Pretendard-Bold.otf)}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/assets/videos"
mkdir -p "$OUT"

# 단계 코드 / 파일 내용 / 화면 설명
STEPS=(
  "T1|smile|표정 검사 · 웃기"
  "T2|flash|시각 검사 · 눈 감았다 뜨기"
  "T3|yawn|전염 검사 · 하품"
  "T4|sour|미각 검사 · 신 사탕"
  "J|number|인간 판별"
)
COLORS=("0xd6dbe0" "0xdcd8d2" "0xd3dbd5" "0xddd5da" "0xd8d8de")
FLASH_AT="2.40"

for s in "${STEPS[@]}"; do
  IFS='|' read -r CODE NAME DESC <<<"$s"
  for n in 1 2 3 4 5; do
    COLOR="${COLORS[$((n-1))]}"
    if [ "$CODE" = "J" ]; then
      MAIN="손가락 ${n}개"
    else
      MAIN="표본 ${n}"
    fi
    VF="drawtext=fontfile=${FONT}:text='${CODE} · ${DESC}':fontsize=44:fontcolor=0x333333:x=(w-tw)/2:y=120"
    VF+=",drawtext=fontfile=${FONT}:text='${MAIN}':fontsize=150:fontcolor=0x222222:x=(w-tw)/2:y=(h-th)/2-60"
    VF+=",drawtext=fontfile=${FONT}:text='임시 영상 · 칸 ${n}':fontsize=40:fontcolor=0x666666:x=(w-tw)/2:y=(h-th)/2+120"
    VF+=",drawtext=fontfile=${FONT}:text='%{eif\:t\:d}.%{eif\:mod(t*100\,100)\:d\:2}s':fontsize=64:fontcolor=0x111111:x=(w-tw)/2:y=h-260"
    VF+=",drawbox=x=90:y=ih-140:w=900:h=24:color=0x999999@1:t=fill"
    if [ "$CODE" = "T2" ]; then
      VF+=",drawbox=x=0:y=0:w=iw:h=ih:color=0x222222@1:t=40:enable='between(t,${FLASH_AT},${FLASH_AT}+0.6)'"
      VF+=",drawtext=fontfile=${FONT}:text='섬광 반응 (flash_at ${FLASH_AT})':fontsize=56:fontcolor=0xb00020:x=(w-tw)/2:y=260:enable='between(t,${FLASH_AT},${FLASH_AT}+0.6)'"
    fi
    ffmpeg -hide_banner -loglevel error -y \
      -f lavfi -i "color=c=${COLOR}:s=1080x1350:r=30:d=6" \
      -f lavfi -i "color=c=0x222222:s=40x24:r=30:d=6" \
      -filter_complex "[0:v]${VF}[bg];[bg][1:v]overlay=x='90+860*t/6':y=H-140" -frames:v 180 -an \
      -c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -movflags +faststart \
      "$OUT/${CODE}_${NAME}_${n}.mp4"
    echo "made ${CODE}_${NAME}_${n}.mp4"
  done
done
