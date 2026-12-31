#!/bin/bash
# Paseo 플러그인을 다시 적용하고, 그 뒤에 난 데몬 오류와 앱 화면(렌더러) 오류를 함께 보여 준다.
# 앱 화면 쪽 오류는 daemon.log 에 남지 않아 `paseo plugin ls` 가 running 이어도 화면이 깨져 있을 수 있다. usage-log 플러그인이 적는 기록에서 읽는다.
#
# 쓰기: plugin-reload.sh <플러그인…>        다시 적용하고 15초 동안 난 오류
#       plugin-reload.sh --since <분>       다시 적용하지 않고 최근 몇 분의 앱 화면 오류만
set -u
LOG=~/.paseo/daemon.log
EVENTS=$(python3 "$(dirname "$0")/paseo_data.py" usage-log/events)
app_errors() { # <ms 시각>
  python3 -X utf8 - "$1" "$EVENTS" <<'PY'
import collections, datetime, glob, json, os, re, sys
since = int(sys.argv[1]); seen = collections.OrderedDict()
# 다시 적용하는 순간 옛 화면이 끊기며 나는 소음
NOISE = re.compile(r"Plugin is not available|Subscription released|does not contribute|ResizeObserver loop|WebSocket")
for f in sorted(glob.glob(sys.argv[2] + "/20*.jsonl"))[-2:]:
    for line in open(f, encoding="utf-8", errors="ignore"):
        if '"type":"error' not in line: continue
        try: o = json.loads(line)
        except ValueError: continue
        text = str(o.get("message", ""))
        if o.get("t", 0) < since or NOISE.search(text): continue
        at = re.search(r"/([\w-]+)/index\.client\.js:\d+:\d+", str(o.get("stack", "")))
        key = (re.sub(r"\s+", " ", text)[:220], at.group(1) if at else "")
        first, n = seen.get(key, (o["t"], 0)); seen[key] = (first, n + 1)
for (text, plugin), (t, n) in list(seen.items())[:12]:
    print(f"  {datetime.datetime.fromtimestamp(t / 1000):%H:%M:%S} {n}번 {plugin or '-'}: {text}")
if not seen: print("  없음")
PY
}
if [ "${1:-}" = "--since" ]; then
  echo "앱 화면 오류(최근 ${2:?분}분):"; app_errors $(( ($(date +%s) - $2 * 60) * 1000 )); exit
fi
[ $# -gt 0 ] || { sed -n 2,6p "$0"; exit 2; }
START=$(( $(date +%s) * 1000 )); LINES=$(wc -l < "$LOG")
for p in "$@"; do paseo plugin reload "$p" 2>&1 | tail -1 | awk '{print $1, $2}'; done
sleep 15
echo "데몬 오류:"; tail -n +$((LINES + 1)) "$LOG" | grep -E '"level":(50|60)' | cut -c1-260 | sort | uniq -c | head -8 | grep . || echo "  없음"
echo "앱 화면 오류:"; app_errors "$START"
echo "앱이 떠 있어야 기록된다. 고친 화면을 한 번 연 뒤 --since 로 다시 보면 그 화면의 오류까지 나온다."
