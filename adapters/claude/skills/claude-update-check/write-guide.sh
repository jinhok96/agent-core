#!/bin/bash
# 공식 문서와 작업 환경만 보고 가이드를 쓴다. 전역 설정과 독립되게 --safe-mode(CLAUDE.md·스킬·훅·MCP·메모리 없음)로 돌린다.
# 사용: write-guide.sh <collect.sh 가 낸 폴더> <저장할 가이드 경로> <작업 환경 파일>    10~20분 걸리므로 백그라운드로 부른다.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
docs=$1 dest=$2 env=$3
[ -f "$env" ] || { echo "$env 가 없습니다. 작업 환경(사실만)을 프로필의 providers/claude/model-guide/work-environment.md 에 적습니다"; exit 1; }
cat "$env" "$HOME/.claude/state/model-facts.md" > "$docs/work-environment.md"
cd "$docs"
rm -f guide.md
claude -p --safe-mode --model opus --effort high --tools "Read,Write,Grep" --permission-mode acceptEdits \
  --no-session-persistence --output-format json < "$here/guide-prompt.md" > run.json
[ -s guide.md ] || { echo "guide.md 가 만들어지지 않음: $docs/run.json"; exit 1; }
cp guide.md "$dest"
PYTHONUTF8=1 python3 -c '
import json
run = json.load(open("run.json", encoding="utf-8"))
run = run[-1] if isinstance(run, list) else run
print("턴 {}, ${}, 모델 {}".format(run["num_turns"], run["total_cost_usd"], ",".join(sorted(run["modelUsage"]))))'
wc -c "$dest"
