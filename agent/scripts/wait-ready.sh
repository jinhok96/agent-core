#!/bin/bash
# 서버가 뜰 때까지(url·port) 또는 포트가 빌 때까지(free) 한 번의 호출로 기다리고 결과를 한 줄로 알린다.
# sleep·curl·lsof 를 따로 여러 번 부르면 부를 때마다 모델 단계가 하나씩 든다.
#
# 쓰기: wait-ready.sh url <URL> [초=180]    HTTP 응답(500 미만)이 올 때까지. dev 첫 컴파일을 생각해 요청당 30초까지 기다린다.
#       wait-ready.sh port <포트> [초=120]   그 포트에서 LISTEN 할 때까지.
#       wait-ready.sh free <포트> [초=30]    서버를 끈 뒤 그 포트가 빌 때까지. 포트는 3001,3291 처럼 여럿 써도 된다.
# 결과: 되면 "ready: …(N초)" 와 종료 코드 0, 시간이 다 되면 "timeout: …(N초)" 와 1, 인자가 틀리면 2.
set -u

mode=${1:-}
target=${2:-}
case "$mode" in
  url)
    limit=${3:-180}
    check() { code=$(curl -s -o /dev/null -m 30 -w '%{http_code}' "$target"); [ "$code" != 000 ] && [ "$code" -lt 500 ]; }
    ;;
  port)
    limit=${3:-120}
    check() { lsof -nP -iTCP:"$target" -sTCP:LISTEN >/dev/null 2>&1; }
    ;;
  free)
    limit=${3:-30}
    check() { ! lsof -nP -iTCP:"$target" -sTCP:LISTEN >/dev/null 2>&1; }
    ;;
  *)
    echo "쓰기: wait-ready.sh url <URL> [초] | port <포트> [초] | free <포트> [초]" >&2
    exit 2
    ;;
esac
[ -n "$target" ] || { echo "대상(URL·포트)이 없습니다." >&2; exit 2; }

start=$SECONDS
until check; do
  if (( SECONDS - start >= limit )); then
    echo "timeout: $mode $target ($((SECONDS - start))초)${code:+, 마지막 HTTP $code}"
    exit 1
  fi
  sleep 1
done
echo "ready: $mode $target ($((SECONDS - start))초)${code:+, HTTP $code}"
