#!/bin/sh
# Stop 훅: git 저장소로 만든 Claude 메모리 폴더(~/.claude/projects/*/memory)의 변경을 자동 커밋한다.
# 로컬 전용이다. 원격을 두지 않고 푸시하지 않는다. 되돌리기는 git -C <메모리 폴더> log/show 로 한다.
for g in "$HOME"/.claude/projects/*/memory/.git; do
  [ -d "$g" ] || continue
  m=${g%/.git}
  [ -n "$(git -C "$m" status --porcelain)" ] || continue
  git -C "$m" -c core.hooksPath=/dev/null add -A
  git -C "$m" -c core.hooksPath=/dev/null commit -qm "스냅샷 $(date '+%F %T')"
done
