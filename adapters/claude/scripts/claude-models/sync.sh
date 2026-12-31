#!/bin/bash
# 새 Claude 모델을 따라간다. scripts/paseo-auto-update/update.sh 가 Claude CLI 를 올린 바로 뒤에 매시간 부른다.
#
# 1. CLI 별칭(opus·sonnet·haiku·fable)이 가리키는 실제 모델 ID 를 알아내 state/claude-models.json 에 적는다.
#    dispatch-board 플러그인(server/latest-model.ts)이 이 파일을 보고 모든 새 Paseo 세션을 그 ID 로 연다.
# 2. Paseo 설정의 프로필·표시 모델을 최신 Opus 로 맞춘다. Paseo 가 그 모델을 아직 모르면 다음에 다시 본다.
# 3. 모델이 model-guide/VERSION(마지막으로 환경을 맞춘 모델)과 다르면 claude-update-check 세션을 한 번 띄운다.
#    fable 은 기본으로 쓰지 않아 보지 않는다.
#
# DRY_RUN=1 이면 무엇이 바뀔지만 적는다.
set -uo pipefail
OLD_PATH=$PATH
here=$(cd "$(dirname "$0")" && pwd)
models() { python3 "$here/models.py" "$@"; }
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"
within30() { perl -e 'alarm 30; exec @ARGV' "$@"; }
if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
  # 도구가 설치된 자리가 기기마다 달라 있던 PATH 를 이어 쓴다. 맨 앞의 폴더에 paseo 가 있다.
  export PATH="$HOME/.local/share/agent-core/bin:$HOME/.local/bin:/usr/bin:$OLD_PATH"
  within30() { timeout 30 "$@"; }  # perl 의 alarm 은 Windows 프로그램을 끝내지 못한다
fi
STATE="$HOME/.claude/state/claude-models.json"
REVIEWED="$HOME/.claude/model-guide/VERSION"
CORE=$(models core "$HOME/.claude/scripts/config.json")  # 고칠 원본이 있는 agent-core 레포
CONFIG="$HOME/.paseo/config.json"
MARK_DIR="$HOME/.cache/claude-models"
DRY_RUN=${DRY_RUN:-0}
log() { echo "$(date '+%F %T') [claude-models] $*"; }

# 받는 주소를 막아 두고 시작 정보(init)만 읽는다. 요청이 나가지 않아 요금도 사용량 창도 건드리지 않는다.
resolve() {
  (cd /tmp && ANTHROPIC_BASE_URL=http://127.0.0.1:9 CLAUDE_CODE_MAX_RETRIES=0 within30 \
    claude -p --model "$1" --setting-sources "" --strict-mcp-config --tools "" --no-session-persistence \
    --output-format stream-json --verbose x </dev/null 2>/dev/null) |
    models init | head -1
}

# ---- 1. 별칭 → ID ----
ids=()
for family in opus sonnet haiku fable; do
  id=$(resolve "$family")
  if ! [[ "$id" =~ ^claude-$family-[0-9]+(-[0-9]+)*$ ]]; then
    log "$family 별칭을 읽지 못함(${id:-응답 없음}), 이번에는 아무것도 바꾸지 않음"
    exit 0
  fi
  ids+=("$id")
done
change=$(models change "$STATE" "${ids[@]}")
if [ -n "$change" ]; then
  log "모델: $change"
  if [ "$DRY_RUN" != 1 ]; then
    mkdir -p "$(dirname "$STATE")"
    models state "$(date '+%F %T')" "${ids[@]}" > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"
  fi
fi
opus=${ids[0]}

# ---- 2. Paseo 프로필·표시 모델 ----
label=$(paseo provider models claude --json 2>/dev/null | models label "$opus")
if [ -n "$label" ]; then
  want=$(models paseo "$CONFIG" "$opus" "$label")
  if [ -n "$want" ]; then
    { read -r profiles; read -r shown; } <<<"$want"
    log "Paseo 프로필·표시 모델을 $opus($label) 로 바꿈"
    if [ "$DRY_RUN" != 1 ]; then
      paseo daemon config set daemon.agentProfiles "$profiles" >/dev/null &&
        paseo daemon config set agents.providers.claude.shownModels "$shown" >/dev/null &&
        paseo reload >/dev/null || log "Paseo 설정 바꾸기 실패"
    fi
  fi
fi

# ---- 3. 환경 맞추기 세션 ----
now="${ids[0]} ${ids[1]} ${ids[2]}"
reviewed=$(cat "$REVIEWED" 2>/dev/null)
[ "$now" = "$reviewed" ] && exit 0
mark="$MARK_DIR/checked-${now// /_}"
[ -e "$mark" ] && exit 0
# 밤 요청이 Claude 5시간 사용량 창을 열면 낮의 초기화 시각이 어긋난다(update.sh 2절과 같은 이유).
hour=$((10#$(date +%H)))
if [ "$hour" -lt 8 ] || [ "$hour" -ge 18 ]; then
  log "기준 [$reviewed] → 지금 [$now]: 맞추기 세션은 08~18시에 띄움"
  exit 0
fi
if [ "$DRY_RUN" = 1 ]; then
  log "[DRY_RUN] 기준 [$reviewed] → 지금 [$now]: 맞추기 세션을 띄울 차례"
  exit 0
fi
prompt="새 Claude 모델이 나왔습니다. 기준 모델 [$reviewed] 에서 지금 모델 [$now] 로 바뀌었고, 새 세션은 이미 새 모델로 열립니다. claude-update-check 스킬을 읽고 처음부터 끝까지 진행해 전역 클로드 환경을 새 모델에 맞게 고친 뒤 무엇이 바뀌었는지 보고해 주세요. 이 세션은 자동 작업(~/.claude/scripts/claude-models/sync.sh)이 띄웠습니다."
if (cd "$CORE" && paseo run --no-wait --cwd "$CORE" --provider claude/opus --mode auto --thinking high \
      --title "새 Claude 모델에 환경 맞추기" --label "claude-update-check=$opus" "$prompt" >/dev/null); then
  mkdir -p "$MARK_DIR" && touch "$mark"
  log "맞추기 세션 띄움: [$reviewed] → [$now]"
else
  log "맞추기 세션 띄우기 실패, 다음에 다시 봄"
fi
