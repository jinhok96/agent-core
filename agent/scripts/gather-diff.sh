#!/bin/bash
# 브랜치(또는 이미 머지된 PR)의 실제 변경 범위를 한 번에 뽑는다.
# 분기점·커밋·변경 파일 목록 + 파일별 읽기 깊이 태그를 출력한다.
#
# Usage:
#   gather-diff.sh <base-branch>       # 현재 브랜치 vs base
#   gather-diff.sh -m <merge-sha>      # 이미 머지된 PR의 원래 브랜치 범위
#
# 로컬 base가 stale이면 이미 머지된 남의 작업까지 범위에 섞이므로
# origin/<base>가 있으면 그것을 우선 사용한다.
set -eo pipefail

if [ "$1" = "-m" ]; then
  MERGE="${2:?머지 커밋 SHA를 넘겨주세요 (예: gather-diff.sh -m 1a2b3c4d)}"
  if ! git rev-parse --verify --quiet "$MERGE^2" >/dev/null; then
    echo "## error: '$MERGE'는 머지 커밋이 아닙니다(부모가 1개)." >&2
    echo "         -m은 PR 머지 커밋에만 씁니다. 일반 브랜치는 'gather-diff.sh <base>'를 쓰세요." >&2
    exit 1
  fi
  if [ -n "$(git rev-parse --verify --quiet "$MERGE^3" || true)" ]; then
    echo "## warning: octopus 머지입니다(부모 3개 이상). ^2만 계산하므로 나머지 부모의 변경은 빠집니다." >&2
    echo >&2
  fi
  P1=$(git rev-parse "$MERGE^1")
  P2=$(git rev-parse "$MERGE^2")   # 머지된 브랜치 tip
  FROM=$(git merge-base "$P1" "$P2")
  TO="$P2"
  echo "## mode: merged PR"
  echo "merge:      $(git log -1 --format='%h %ad %s' --date=short "$MERGE")"
  echo "merge-base: $FROM"
  echo "branch tip: $TO"
  echo
  echo "주의: <merge>^1..<merge>^2(two-dot)는 중간에 머지한 base 변경까지 섞여 부호가 뒤집힌"
  echo "     항목이 나옵니다. 아래 범위($FROM..$TO)만 이 브랜치의 작업입니다."
else
  BASE="${1:?base 브랜치를 인자로 넘겨주세요 (예: gather-diff.sh main)}"
  REF="$BASE"
  if git rev-parse --verify --quiet "origin/$BASE" >/dev/null; then
    REF="origin/$BASE"
    LOCAL_MB=$(git merge-base "$BASE" HEAD 2>/dev/null || true)
    REMOTE_MB=$(git merge-base "origin/$BASE" HEAD)
    if [ -n "$LOCAL_MB" ] && [ "$LOCAL_MB" != "$REMOTE_MB" ]; then
      echo "## warning: 로컬 '$BASE'가 stale합니다 (merge-base 불일치). origin/$BASE 기준으로 계산합니다."
      echo
    fi
  fi
  FROM=$(git merge-base "$REF" HEAD)
  TO="HEAD"
  echo "## mode: branch vs $REF"
  echo "merge-base: $FROM ($(git log -1 --format='%ad %s' --date=short "$FROM"))"
fi

echo
echo "## commits ($FROM..$TO, 머지 커밋 제외)"
git log --oneline --no-merges "$FROM".."$TO"

echo
echo "## changed files"
git diff --stat "$FROM".."$TO"

echo
echo "## 읽기 깊이 태그 (added/deleted)"
echo "# [전체 Read] = 신규 코드 있음 → 구조·네이밍·패턴 판단 필요"
echo "# [diff만]    = 추가 라인 0(순수 삭제)·바이너리 → 전체 통독 금지"
echo "# [삭제위주?] = 삭제가 추가를 압도(추가<60 && 삭제>=2*추가) → diff를 먼저 보고,"
echo "#               남은 + 라인이 orphan import 정리 수준이면 통독 생략."
echo "#               단, 남은 + 라인에 새 로직이 있으면 통독한다(태그는 힌트일 뿐)."
echo "# 경로는 --no-renames 기준이라 그대로 Read/git show에 쓸 수 있습니다."
echo "# (리네임은 삭제+추가 2줄로 나뉩니다. 리네임 여부는 위 changed files 섹션에서 확인하세요.)"
git -c core.quotepath=false diff --numstat --no-renames "$FROM".."$TO" | while read -r ADD DEL PATHSPEC; do
  if [ "$ADD" = "-" ] || [ "$ADD" = "0" ]; then
    TAG="[diff만]   "
  elif [ "$ADD" -lt 60 ] && [ "$DEL" -ge $((ADD * 2)) ]; then
    TAG="[삭제위주?]"
  else
    TAG="[전체 Read]"
  fi
  printf '%s +%-5s -%-5s %s\n' "$TAG" "$ADD" "$DEL" "$PATHSPEC"
done
