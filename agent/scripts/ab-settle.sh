#!/bin/bash
# agent-browser 뒤 `sleep N` 대신, 화면이 조용해질 때까지(DOM 변화·새 리소스 로드가 QUIET ms 동안 없음) 최대 N초만 기다린다.
# 훅 ab-settle(agent/hooks/src/before_tool.rs)이 Bash 명령에서 agent-browser 명령 바로 뒤의 `sleep N` 을 이 스크립트로 바꾼다.
#
# 쓰기: ab-settle.sh <최대 초> [--session <이름>] [--config <설정 파일>]
# sleep 처럼 항상 0 으로 끝난다. 열린 세션이 없거나 상한에 닿으면 sleep N 과 같이 끝까지 기다린 셈이 된다.
# 실행마다 ~/.claude/state/ab-settle.jsonl 에 한 줄(최대·실제 기다린 ms·결과)을 남긴다.
set -u
max=${1:?쓰기: ab-settle.sh <최대 초> [--session <이름>] [--config <설정 파일>]}
shift
quiet=${AB_SETTLE_QUIET_MS:-1500}
now() { perl -MTime::HiRes=time -e 'printf "%d", time*1000'; }
start=$(now)
limit=$(awk -v s="$max" 'BEGIN { printf "%d", s * 1000 }')
name=${AGENT_BROWSER_SESSION:-default}
[ "${1:-}" = --session ] && name=${2:-$name}

log() {
  mkdir -p ~/.claude/state
  printf '{"at":"%s","session":"%s","max_ms":%d,"waited_ms":%d,"outcome":"%s"}\n' \
    "$(date -u +%FT%TZ)" "$name" "$limit" "$(($(now) - start))" "$1" >>~/.claude/state/ab-settle.jsonl
}

# 열리지 않은 세션에 eval·wait 를 부르면 새 브라우저가 떠서 먼저 확인한다. 현재 세션 줄은 "→ " 로 시작한다.
if ! agent-browser session list 2>/dev/null | sed 's/^→ //; s/^  //' | grep -qxF -- "$name"; then
  sleep "$max"
  log no-session
  exit 0
fi

# 진행 중인 fetch·XHR 가 있으면 기다린다(~/.agent-browser/config.json 의 initScripts 로 넣는 ab-inflight.js 가 센다). 없으면 느린 API 를 기다리던 sleep 보다 일찍 끝나 결과가 달라진다.
# 인라인 style 변화(캐러셀·애니메이션)는 세지 않는다. 이것까지 세면 캐러셀이 있는 화면은 매번 상한까지 기다린다.
# 이번 호출(nonce)의 첫 확인에서 조용한 시간을 0 으로 돌려, 앞 호출 때의 DOM 변화는 세지 않는다.
nonce=$$-$RANDOM
expr="(()=>{let w=window.__abSettle;if(!w){w=window.__abSettle={};new MutationObserver(ms=>{if(ms.some(m=>m.attributeName!=='style'))w.t=performance.now()}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true})}const r=performance.getEntriesByType('resource').length;if(w.n!=='$nonce'||w.r!==r){w.n='$nonce';w.r=r;w.t=performance.now()}return document.readyState==='complete'&&!(window.__abInflight>0)&&performance.now()-w.t>$quiet})()"
while :; do
  left=$((limit - ($(now) - start)))
  if ((left <= 0)); then
    log timeout
    exit 0
  fi
  if agent-browser "$@" wait --fn "$expr" --timeout "$left" >/dev/null 2>&1; then
    log settled
    exit 0
  fi
  # 기다리는 사이 문서가 바뀌면(이동) wait 가 일찍 실패한다. 시간이 남았으면 다시 기다린다.
  if (($(now) - start < limit - 200)); then
    sleep 0.2
  else
    log timeout
    exit 0
  fi
done
