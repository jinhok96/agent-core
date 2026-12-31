#!/bin/bash
# Paseo 자동 업데이트 + 업데이트 후 paseo-update-check 세션 띄우기. launchd(Windows 는 작업 스케줄러)가 1시간마다 부른다.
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
OLD_PATH=$PATH
here=$(cd "$(dirname "$0")" && pwd)
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"

APP=/Applications/Paseo.app
PENDING="$HOME/Library/Caches/@getpaseodesktop-updater/pending"
MARK_DIR="$HOME/.cache/paseo-auto-update"
IDLE_MIN=${IDLE_MIN:-30}
DRY_RUN=${DRY_RUN:-0}

log() { echo "$(date '+%F %T') $*"; }
# json <파일> <칸>... 의 값
json() { python3 -c 'import functools, json, sys; sys.stdout.write(functools.reduce(lambda value, key: value[key], sys.argv[2:], json.load(open(sys.argv[1], encoding="utf-8"))))' "$@" 2>/dev/null; }
installed() { defaults read "$APP/Contents/Info.plist" CFBundleShortVersionString; }
install_claude() { npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@$1"; }
idle_seconds() { ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}'; }
# 닫을 수 없으면 이유를 낸다
cannot_quit() { osascript -e 'tell application "Paseo" to get version' >/dev/null 2>&1 || echo "Paseo 에 Apple Events 를 보낼 수 없음(자동화 권한 확인 필요)"; }
quit_app() { osascript -e 'tell application "Paseo" to quit'; }
app_running() { pgrep -x Paseo >/dev/null; }
open_app() { open -a "$APP" --args --remote-debugging-port=9333; }  # Paseo 플러그인 ab-browser 의 네이티브 탭이 쓰는 CDP 포트
# $1 이 $2 보다 새 버전이면 참
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; }
running_agents() {
  paseo ls -g --json 2>/dev/null | python3 -c 'import json,sys; sys.stdout.write(str(sum(1 for a in json.load(sys.stdin) if a.get("status") == "running")))'
}
if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
  # 도구가 설치된 자리가 기기마다 달라 있던 PATH 를 이어 쓴다. 맨 앞의 폴더에 paseo·python3·gh 래퍼가 있다.
  export PATH="$HOME/.local/share/agent-core/bin:$HOME/.local/bin:/usr/bin:$OLD_PATH"
  export PYTHONUTF8=1
  PENDING="$LOCALAPPDATA/@getpaseodesktop-updater/pending"
  app() { python3 "$here/windows_app.py" "$@"; }
  installed() { app version 2>/dev/null; }  # 설치기가 도는 동안에는 기록이 잠깐 없다
  install_claude() {
    # 네이티브 설치본은 도는 중인 실행 파일을 옆으로 치우고 바꾼다. npm 은 그러지 못해, 도는 중에 올리면 claude 명령이 사라질 수 있다.
    if [[ $(command -v claude) == "$HOME/.local/bin/"* ]]; then claude update
    elif [ "$(win-procs --name claude)" = "[]" ]; then npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@$1"
    else return 1; fi
  }
  idle_seconds() { app idle; }
  # 닫은 뒤에 쓸 조회가 하나라도 안 되면 닫지 않는다.
  cannot_quit() {
    local windows
    if ! app own; then echo "모든 사용자용으로 설치돼 관리자 승인 창이 뜸, 앱에서 직접 업데이트해야 함"
    elif ! windows=$(app windows) || [ -z "$windows" ]; then echo "떠 있는 Paseo 창을 찾지 못함"
    elif [[ $(win-procs --pid "$windows") != "[{"* ]]; then echo "Paseo 프로세스를 조회하지 못함"
    elif [[ $(app installing) != no ]]; then echo "업데이트 설치기가 도는지 알 수 없거나 이미 도는 중"; fi
  }
  # 닫기 전에 다시 열 자리를 남긴다. 열지 못하고 끝나면 다음 실행이 이것을 보고 연다.
  REOPEN="$MARK_DIR/reopen"
  closed=
  quit_app() { mkdir -p "$MARK_DIR" && app exe > "$REOPEN" && closed=$(app close); }
  app_running() { [ -z "$closed" ] || [ "$(win-procs --pid "$closed")" != "[]" ]; }
  open_app() {
    # 설치기가 파일을 바꾸는 중에 열지 않는다. 도는지 알아내지 못해도 도는 것으로 본다.
    for _ in $(seq 160); do [[ $(app installing) == no ]] && break; sleep 3; done
    if [[ $(app installing) != no ]]; then log "설치가 끝났는지 알 수 없어 앱을 열지 않음, 다음에 다시 엶"; exit 0; fi
    # 탐색기가 열게 해 이 작업의 환경 변수를 물려주지 않는다. 디버깅 포트는 사용자 환경 변수 PASEO_ELECTRON_FLAGS 가 연다.
    explorer.exe "$(<"$REOPEN")"
    rm -f "$REOPEN"
  }
  if [ -s "$REOPEN" ] && [ "$DRY_RUN" != 1 ]; then
    if [ -n "$(app windows)" ]; then rm -f "$REOPEN"
    else log "지난 업데이트 뒤 열지 못한 앱을 엶"; (open_app); fi  # 이번에도 못 열면 아래 일은 이어 한다
  fi
fi
CORE=$(json "$HOME/.claude/scripts/config.json" core)  # agent-core 레포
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
  elif install_claude "$claude_latest" >/dev/null 2>&1; then
    log "Claude CLI 업데이트: $claude_cur → $(claude --version 2>/dev/null | awk '{print $1}')"
  else
    log "Claude CLI $claude_latest 설치 실패"
  fi
fi

# 새 CLI 가 새 모델을 가리키면 새 세션·Paseo 설정·전역 환경을 그 모델에 맞춘다.
DRY_RUN="$DRY_RUN" "$HOME/.claude/scripts/claude-models/sync.sh"

cur=$(installed)
reviewed=$(json "$CORE/package.json" devDependencies @getpaseo/plugin) && [ -n "$reviewed" ] || { log "기준 버전 조회 실패($CORE)"; exit 0; }
latest=$(gh api repos/getpaseo/paseo/releases/latest --jq .tag_name 2>/dev/null) || { log "최신 릴리스 조회 실패"; exit 0; }
latest=${latest#v}

# ---- 1. 업데이트 ----
if newer "$latest" "$cur"; then
  idle_s=$(idle_seconds)
  running=$(running_agents)
  if ! ls "$PENDING" 2>/dev/null | grep -qF -- "$latest"; then
    log "새 버전 $latest (설치 $cur): 앱이 아직 내려받지 않음, 다음에 다시 봄"
  elif [ "${running:-x}" != 0 ]; then
    log "새 버전 $latest: 실행 중인 세션 ${running:-조회 실패}개, 다음에 다시 봄"
  elif ! [ "$idle_s" -ge 0 ] 2>/dev/null; then
    log "새 버전 $latest: 무입력 시간 조회 실패, 다음에 다시 봄"
  elif [ "$idle_s" -lt $((IDLE_MIN * 60)) ]; then
    log "새 버전 $latest: 사용자 활동 중(무입력 $((idle_s / 60))분), 다음에 다시 봄"
  elif reason=$(cannot_quit) && [ -n "$reason" ]; then
    log "새 버전 $latest: $reason"
  elif [ "$DRY_RUN" = 1 ]; then
    log "[DRY_RUN] 새 버전 $latest: 조건 충족, Paseo 를 종료하고 다시 열 차례"
  else
    log "새 버전 $latest: Paseo 종료(설치 $cur)"
    quit_app
    for _ in $(seq 60); do app_running || break; sleep 3; done
    if app_running; then
      log "Paseo 가 3분 안에 종료되지 않음, 중단"
      exit 0
    fi
    # 종료 뒤 설치기가 앱을 교체할 때까지 기다린다.
    for _ in $(seq 40); do [ "$(installed)" != "$cur" ] && break; sleep 3; done
    open_app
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
