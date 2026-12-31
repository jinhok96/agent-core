#!/bin/bash
# 공식 가이드 원문(.md)을 한 폴더에 모으고 그 경로를 출력한다.
# 사용: collect.sh [모델 ID...]   (기본: ~/.claude/state/claude-models.json 의 opus·sonnet·haiku)
# 폴더의 INDEX.txt 에 파일마다 주소·크기를 적고, 받지 못한 문서는 「없음」으로 적는다(모델마다 있는 문서가 다르다).
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/bin:/bin:$PATH"
STATE="$HOME/.claude/state/claude-models.json"
if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
  command -v jq >/dev/null || { echo "jq 가 없습니다. winget install jqlang.jq 로 설치합니다" >&2; exit 1; }
  jq() { command jq -b "$@"; }  # CR 을 붙이지 않게 한다
fi
[ $# -gt 0 ] || set -- $(jq -r '.models | .opus, .sonnet, .haiku' "$STATE")
[ $# -gt 0 ] || { echo "모델 ID 가 없습니다" >&2; exit 1; }

out=$(mktemp -d "${TMPDIR:-/tmp}/claude-docs.XXXXXX")
[[ $OSTYPE == msys* || $OSTYPE == cygwin* ]] && out=$(cygpath -m "$out")  # 파일을 읽는 도구는 Git Bash 의 /tmp 를 모른다
P=https://platform.claude.com/docs/en
C=https://code.claude.com/docs/en
urls=()
for id in "$@"; do
  slug=${id#claude-}
  urls+=("$P/build-with-claude/prompt-engineering/prompting-claude-$slug" "$P/models/$slug/whats-new-$slug" "$P/models/$slug/migration-guide")
done
urls+=("$P/build-with-claude/prompt-engineering/claude-prompting-best-practices" "$P/build-with-claude/effort"
  "$P/about-claude/models/optimizing-for-cost-and-intelligence"
  "$C/best-practices" "$C/model-config" "$C/memory" "$C/skills" "$C/sub-agents" "$C/costs")

fetch() {
  local url=$1 name
  name=$(echo "${url#https://}" | sed -E 's#^(platform|code)\.claude\.com/docs/en/##; s#/#_#g').md
  # 없는 주소가 HTML 200 으로 오기도 해 첫 줄도 본다.
  if curl -fsSL --max-time 30 --retry 2 -o "$out/$name" "$url.md" 2>/dev/null && ! head -c 200 "$out/$name" | grep -qi '<!doctype\|<html'; then
    echo "$name  $(wc -c < "$out/$name" | tr -d ' ')B  $url"
  else
    rm -f "$out/$name"; echo "없음  $url"
  fi
}
export -f fetch; export out
printf '%s\n' "${urls[@]}" | xargs -P 6 -I{} bash -c 'fetch "$1"' _ {} | sort > "$out/INDEX.txt"
echo "$out"
