#!/bin/bash
# Paseo 자동 업데이트 + 업데이트 후 paseo-update-check 세션 띄우기. launchd 가 1시간마다 부른다.
#
# 0. Claude CLI(npm @anthropic-ai/claude-code) 가 latest 보다 낮으면 바로 올린다.
#    이어서 scripts/claude-models/sync.sh 로 새 모델이 나왔는지 본다.
# 1. 새 릴리스가 있고 앱이 이미 내려받아 뒀으면, 아무 세션도 돌고 있지 않고 사용자가 30분 이상 자리를 비웠을 때만
#    Paseo 를 종료한다. 앱은 종료할 때 내려받은 업데이트를 설치한다. 그다음 앱을 다시 연다.
#    앱을 끄면 데몬도 멈추므로, 조건이 안 맞으면 아무것도 하지 않고 다음 실행을 기다린다.
# 2. 설치된 버전이 플러그인 기준 버전(agent-core package.json 의 @getpaseo/plugin)보다 새로우면 paseo-update-check 세션을 한 번 띄운다.
#    (손으로 업데이트한 경우도 여기서 잡는다.) 체크 세션은 08~18시에만 띄운다(밤에 사용량 창을 열지 않게).
#
# DRY_RUN=1 이면 판정만 기록하고 앱을 끄거나 세션을 띄우지 않는다.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"

APP=/Applications/Paseo.app
CORE=$(jq -r .core "$HOME/.claude/scripts/config.json")  # agent-core 레포
PENDING="$HOME/Library/Caches/@getpaseodesktop-updater/pending"
MARK_DIR="$HOME/.cache/paseo-auto-update"
IDLE_MIN=30
DRY_RUN=${DRY_RUN:-0}

log() { echo "$(date '+%F %T') $*"; }
installed() { defaults read "$APP/Contents/Info.plist" CFBundleShortVersionString; }
# $1 이 $2 보다 새 버전이면 참
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; }
running_agents() {
  paseo ls -g --json 2>/dev/null | python3 -c 'import json,sys; print(sum(1 for a in json.load(sys.stdin) if a.get("status") == "running"))'
}
wait_daemon() {
  for _ in $(seq 60); do paseo ls -g --json >/dev/null 2>&1 && return 0; sleep 3; done
  return 1
}

# ---- 0. Claude CLI 업데이트 ----
# Paseo 는 npm 전역 설치본(/opt/homebrew/bin/claude)을 stream-json 으로 띄우므로 CLI 자체 자동 업데이트가 돌지 않는다.
# 실행 중인 세션은 이미 읽어 둔 바이너리로 계속 돌고, 새 세션부터 새 버전을 쓴다.
claude_cur=$(claude --version 2>/dev/null | awk '{print $1}')
claude_latest=$(npm view @anthropic-ai/claude-code dist-tags.latest 2>/dev/null)
if [ -z "$claude_cur" ] || [ -z "$claude_latest" ]; then
  log "Claude CLI 버전 조회 실패(설치 ${claude_cur:-?}, 최신 ${claude_latest:-?})"
elif newer "$claude_latest" "$claude_cur"; then
  if [ "$DRY_RUN" = 1 ]; then
    log "[DRY_RUN] Claude CLI $claude_cur → $claude_latest 설치할 차례"
  elif npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@$claude_latest" >/dev/null 2>&1; then
    log "Claude CLI 업데이트: $claude_cur → $(claude --version 2>/dev/null | awk '{print $1}')"
  else
    log "Claude CLI $claude_latest 설치 실패"
  fi
fi

# 새 CLI 가 새 모델을 가리키면 새 세션·Paseo 설정·전역 환경을 그 모델에 맞춘다.
DRY_RUN="$DRY_RUN" "$HOME/.claude/scripts/claude-models/sync.sh"

cur=$(installed)
reviewed=$(jq -r '.devDependencies["@getpaseo/plugin"]' "$CORE/package.json") && [ -n "$reviewed" ] || { log "기준 버전 조회 실패($CORE)"; exit 0; }
latest=$(gh api repos/getpaseo/paseo/releases/latest --jq .tag_name 2>/dev/null) || { log "최신 릴리스 조회 실패"; exit 0; }
latest=${latest#v}

# ---- 1. 업데이트 ----
if newer "$latest" "$cur"; then
  idle_s=$(ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}')
  running=$(running_agents)
  if ! ls "$PENDING" 2>/dev/null | grep -qF -- "$latest"; then
    log "새 버전 $latest (설치 $cur): 앱이 아직 내려받지 않음, 다음에 다시 봄"
  elif [ "${running:-x}" != 0 ]; then
    log "새 버전 $latest: 실행 중인 세션 ${running:-조회 실패}개, 다음에 다시 봄"
  elif ! [ "$idle_s" -ge 0 ] 2>/dev/null; then
    log "새 버전 $latest: 무입력 시간 조회 실패, 다음에 다시 봄"
  elif [ "$idle_s" -lt $((IDLE_MIN * 60)) ]; then
    log "새 버전 $latest: 사용자 활동 중(무입력 $((idle_s / 60))분), 다음에 다시 봄"
  elif ! osascript -e 'tell application "Paseo" to get version' >/dev/null 2>&1; then
    log "새 버전 $latest: Paseo 에 Apple Events 를 보낼 수 없음(자동화 권한 확인 필요)"
  elif [ "$DRY_RUN" = 1 ]; then
    log "[DRY_RUN] 새 버전 $latest: 조건 충족, Paseo 를 종료하고 다시 열 차례"
  else
    log "새 버전 $latest: Paseo 종료(설치 $cur)"
    osascript -e 'tell application "Paseo" to quit'
    for _ in $(seq 60); do pgrep -x Paseo >/dev/null || break; sleep 3; done
    if pgrep -x Paseo >/dev/null; then
      log "Paseo 가 3분 안에 종료되지 않음, 중단"
      exit 0
    fi
    # 종료 뒤 설치기가 앱을 교체할 때까지 기다린다.
    for _ in $(seq 40); do [ "$(installed)" != "$cur" ] && break; sleep 3; done
    open -a "$APP" --args --remote-debugging-port=9333  # Paseo 플러그인 ab-browser 의 네이티브 탭이 쓰는 CDP 포트
    wait_daemon || log "데몬이 3분 안에 응답하지 않음"
    log "다시 열림: 설치 버전 $(installed)"
  fi
fi

# ---- 2. 업데이트 후 체크 세션 ----
cur=$(installed)
if newer "$cur" "$reviewed"; then
  mkdir -p "$MARK_DIR"
  mark="$MARK_DIR/checked-$cur"
  if [ -e "$mark" ]; then exit 0; fi
  # 체크 세션은 08~18시에만 띄운다. 밤 요청이 5시간 사용량 창을 열면 낮의 초기화 시각이 어긋난다.
  hour=$((10#$(date +%H)))
  if [ "$hour" -lt 8 ] || [ "$hour" -ge 18 ]; then
    log "기준 $reviewed → 설치 $cur: 체크 세션은 08~18시에 띄움, 다음에 다시 봄"
    exit 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    log "[DRY_RUN] 기준 $reviewed → 설치 $cur: 체크 세션을 띄울 차례"
    exit 0
  fi
  wait_daemon || { log "데몬 응답 없음, 체크 세션은 다음에"; exit 0; }
  prompt="Paseo 가 $reviewed 에서 $cur 로 업데이트됐습니다. paseo-update-check 스킬을 from=$reviewed to=$cur 로 실행해 먼저 무엇이 바뀌었는지 패치노트를 보고하고, 그다음 우리 플러그인에 닿는 변경을 보고하고, 반영할 항목은 AskUserQuestion 으로 물어 주세요. 이 세션은 자동 업데이트 작업(~/.claude/scripts/paseo-auto-update/update.sh)이 띄웠습니다."
  if (cd "$CORE" && paseo run --no-wait --cwd "$CORE" --provider claude/opus --mode auto \
        --title "Paseo $cur 업데이트 체크" --label "paseo-update-check=$cur" "$prompt" >/dev/null); then
    touch "$mark"
    log "체크 세션 띄움: $reviewed → $cur"
  else
    log "체크 세션 띄우기 실패"
  fi
fi
