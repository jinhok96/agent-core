#!/bin/bash
# 예약 루틴을 가능한 때 다시 돌린다. launchd(Windows 는 작업 스케줄러)가 15분마다(잠에서 깬 직후 포함) 부른다.
# 대상: gate.sh 가 보류한 루틴, 마지막 실행이 네트워크 끊김·인증 오류 등으로 실패한 루틴(사용량 한도 실패는 제외), 맥이 꺼져 있어 지나간 루틴.
# 고르는 규칙은 catchup.py 에 있다.
# 배터리+덮개 닫힘이거나 api.anthropic.com 에 닿지 않으면 다음 주기로 미룬다.
set -u
dir="$(dirname "$0")"
python=/usr/bin/python3
if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
  export PATH="$HOME/.local/share/agent-core/bin:$PATH"  # python3 과 paseo 가 있다
  python=python3
fi
lock="$HOME/.claude/state/routine-catchup.lock"
mkdir -p "$(dirname "$lock")"
if ! mkdir "$lock" 2>/dev/null; then
  # 앞선 실행이 아직 돌고 있으면 건너뛴다(1시간 넘은 잠금은 죽은 것으로 보고 치운다).
  [ -n "$(find "$lock" -maxdepth 0 -mmin +60)" ] && rmdir "$lock" && mkdir "$lock" || exit 0
fi
trap 'rmdir "$lock"' EXIT
"$dir/gate.sh" --check || exit 0
curl -s -o /dev/null -m 10 https://api.anthropic.com || exit 0
"$python" "$dir/catchup.py"
