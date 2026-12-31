#!/bin/sh
# 측정·리로드 잠금. 잡은 동안만 뒤의 명령을 돌린다. 커널 잠금(lockf)이라 잡은 프로세스가 죽으면 저절로 풀린다.
#   paseo/perf/lock.sh paseo plugin reload dispatch-board
#   PERF_LOCK_WAIT=600 paseo/perf/lock.sh <명령>   (기다릴 초, 기본 3600)
# paseo/perf/run.mjs 는 스스로 이 잠금을 잡으므로 감싸지 않는다.
set -eu
[ $# -gt 0 ] || { echo "쓰는 법: paseo/perf/lock.sh <명령> [인자...]" >&2; exit 64; }
[ -z "${PERF_LOCK_HELD:-}" ] || exec "$@"
dir="$HOME/.cache/paseo-perf"
mkdir -p "$dir"
if ! /usr/bin/lockf -s -t 0 -k "$dir/lock" /usr/bin/true; then
  echo "다른 세션이 잠금을 쥐고 있어 기다립니다: $(cat "$dir/lock.holder" 2>/dev/null || echo 알 수 없음)" >&2
fi
export PERF_LOCK_HELD=1
exec /usr/bin/lockf -t "${PERF_LOCK_WAIT:-3600}" -k "$dir/lock" /bin/sh -c 'printf "%s pid %s: %s\n" "$(date "+%H:%M:%S")" "$$" "$*" > "$HOME/.cache/paseo-perf/lock.holder"; exec "$@"' perf-lock "$@"
