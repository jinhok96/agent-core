#!/bin/bash
# 예약 루틴(Paseo schedule) 시작 관문.
# 배터리 전원이면서 덮개가 닫혀 있으면(가방 속 다크 웨이크) 실행을 보류하고 보류 표시를 남긴다.
# 그 상태에서는 잠자기·네트워크 끊김으로 실행이 조각나고, 재개 때 캐시가 만료돼 토큰을 다시 쓴다.
# Windows 는 덮개를 닫으면 앱까지 멈춰 그런 조각 실행이 없으므로 보류하지 않는다. 잠든 사이 지나간 회차는 catchup.sh 가 다시 돌린다.
# 보류된 루틴은 catchup.sh(15분 간격)가 조건이 풀리면 `paseo schedule run-once` 로 다시 돌린다.
#
# 사용법: gate.sh <schedule-id>   통과면 exit 0, 보류면 표시를 남기고 exit 3
#         gate.sh --check         표시 없이 조건만 판정(통과 0, 보류 3)
set -u
PENDING_DIR="$HOME/.claude/routine-pending"

if [[ $OSTYPE == darwin* ]] && pmset -g batt | head -1 | grep -q "Battery Power" &&
   ioreg -r -k AppleClamshellState -d 1 | grep -q '"AppleClamshellState" = Yes'; then
  if [ "${1:-}" != "--check" ]; then
    mkdir -p "$PENDING_DIR"
    date '+%F %T' > "$PENDING_DIR/$1"
    echo "보류: 배터리 전원이고 덮개가 닫혀 있습니다. 전원을 연결하거나 덮개를 열면 다시 실행합니다."
  fi
  exit 3
fi
# 통과하면 남은 보류 표시를 지운다(남기면 catchup 이 이미 돈 루틴을 한 번 더 돌린다).
if [ -n "${1:-}" ] && [ "$1" != "--check" ]; then
  rm -f "$PENDING_DIR/$1"
  # 실패한 실행을 catchup.py 가 다시 돌린 것이면, 앞 실행이 도중까지 해 둔 일을 되풀이하지 않게 알린다.
  retry="$HOME/.claude/state/routine-retry/$1"
  if [ -f "$retry" ]; then
    echo "재실행: 앞 실행($(cat "$retry"))이 도중에 실패해 다시 도는 것입니다. 시작하기 전에 앞 실행이 이미 남긴 결과(파일·메모·커밋·원장 기록·보드 카드·보낸 알림·부른 루틴)를 확인하고, 있는 것은 다시 만들지 말고 빠진 것만 이어서 하세요."
    rm -f "$retry"
  fi
fi
exit 0
