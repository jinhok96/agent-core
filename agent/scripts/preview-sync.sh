#!/usr/bin/env bash
# 작업 세션 워크트리에서 고친 내용을 사용자가 보는 서버의 워크트리에 커밋 없이 미리 얹는다(검증 전에 HMR 로 보이게).
#
#   preview-sync.sh apply <확인 워크트리> <ID>   # 작업 세션 워크트리 안에서 실행. 고칠 때마다 다시 부르면 이전 미리보기를 바꿔 얹는다
#   preview-sync.sh drop  <확인 워크트리> <ID>   # 푸시 뒤, 확인 워크트리에 origin 을 병합하기 전에 걷어 낸다
#   preview-sync.sh pushed <확인 워크트리> <ID> <커밋>  # 푸시 뒤: 미리보기를 걷고 확인 워크트리에 그 커밋을 합침
# 분배 작업 세션에서는 PostToolUse 훅(preview-sync-hook.py)이 이 명령들을 자동으로 부른다.
#
# 얹는 것: 이 워크트리(커밋 안 한 변경·새 파일 포함)와 확인 워크트리 HEAD 의 merge-base 에서 이 워크트리까지의 차이.
# 패치는 ~/.claude/state/preview-sync/<ID>.patch 에 두고, 걷을 때 그 패치만 거꾸로 적용하므로 다른 세션의 미리보기·변경은 건드리지 않는다.
# 종료 코드: 0 성공(차이 없음 포함) · 2 확인 워크트리에 깨끗이 얹히지 않음 · 3 package.json·lockfile 변경(설치가 필요해 미리보기 안 함) · 4 합치기 실패(pushed)
set -euo pipefail

cmd=${1:?apply|drop} target=${2:?확인 워크트리 경로} id=${3:?ID}
dir="$HOME/.claude/state/preview-sync"
old="$dir/$id.patch"
mkdir -p "$dir"

if [[ $cmd == drop ]]; then
  [[ -f $old ]] || { echo "preview-sync: $id 미리보기 없음"; exit 0; }
  git -C "$target" apply -R "$old" || { echo "preview-sync: $id 되돌리기 실패 — $target 에서 그 파일이 바뀜. 패치: $old" >&2; exit 2; }
  rm "$old"
  echo "preview-sync: $id 걷음"
  exit 0
fi
if [[ $cmd == pushed ]]; then
  sha=${4:?커밋}
  # 미리보기를 걷고 그 커밋을 합친다(fast-forward 가 되면 fast-forward, 병렬 작업으로 갈라졌으면 로컬 merge 커밋).
  # 합치지 못하면 미리보기를 다시 얹어 화면에서 변경이 사라지지 않게 한다.
  if [[ -f $old ]]; then
    git -C "$target" apply -R "$old" || { echo "preview-sync: $id 되돌리기 실패 — $target 에서 그 파일이 바뀜. 패치: $old" >&2; exit 2; }
  fi
  if ! git -C "$target" merge -q --no-edit "$sha"; then
    git -C "$target" merge --abort 2>/dev/null || true
    [[ -f $old ]] && git -C "$target" apply "$old"
    echo "preview-sync: $target 에 ${sha:0:7} 를 합치지 못함" >&2
    exit 4
  fi
  rm -f "$old"
  echo "preview-sync: $id 걷고 $target 에 ${sha:0:7} 를 합침"
  exit 0
fi
[[ $cmd == apply ]] || { echo "사용법: preview-sync.sh apply|drop|pushed <확인 워크트리> <ID> [커밋]" >&2; exit 1; }

base=$(git merge-base HEAD "$(git -C "$target" rev-parse HEAD)")
new=$(mktemp) idx=$(mktemp)
trap 'rm -f "$new" "$idx"' EXIT
# 새 파일까지 담으려고 임시 index 에 모두 add 한다(이 워크트리의 진짜 index 는 건드리지 않는다).
cp -p "$(git rev-parse --git-path index)" "$idx"  # -p: mtime 을 지켜야 같은 초에 바뀐 파일을 놓치지 않는다
GIT_INDEX_FILE=$idx git add -A
GIT_INDEX_FILE=$idx git diff --cached --binary "$base" >"$new"

if GIT_INDEX_FILE=$idx git diff --cached --name-only "$base" | grep -qE '(^|/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$'; then
  echo "preview-sync: package.json·lockfile 이 바뀌어 미리보기를 건너뜀(푸시 뒤 반영)" >&2
  exit 3
fi

if [[ -f $old ]] && cmp -s "$new" "$old"; then
  echo "preview-sync: $id 변경 없음"
  exit 0
fi
if [[ -f $old ]]; then
  git -C "$target" apply -R "$old" || { echo "preview-sync: 이전 미리보기 되돌리기 실패 — $target 에서 그 파일이 바뀜" >&2; exit 2; }
  rm "$old"
fi
[[ -s $new ]] || { echo "preview-sync: 얹을 차이 없음"; exit 0; }
git -C "$target" apply --check "$new" 2>/dev/null || { echo "preview-sync: $target 에 깨끗이 얹히지 않아 건너뜀(푸시 뒤 반영)" >&2; exit 2; }
git -C "$target" apply "$new"
cp "$new" "$old"
echo "preview-sync: $id 얹음 ($(grep -c '^diff --git' "$old")개 파일) → $target"
