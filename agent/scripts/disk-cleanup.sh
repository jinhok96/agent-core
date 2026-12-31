#!/bin/bash
# 로컬 용량 정리: 머지된 워크트리·보관된 세션 워크트리 삭제 + 오래된 빌드 캐시(.turbo·.next·Docker 캐시·이미지)·ui-diff 결과물(14일)·Docker 업데이트 잔여물 삭제 + 패키지 캐시 비우기.
# 루틴 disk-cleanup(지시는 ~/.claude/scheduled-tasks/disk-cleanup/SKILL.md)이 실행한다. 로그: ~/Library/Logs/disk-cleanup.log (Windows 는 ~/.claude/state/disk-cleanup.log)
#
# 워크트리는 아래 조건을 모두 만족할 때만 지운다(GitHub 에서 다시 받을 수 있는 것만).
#   - 그 브랜치의 PR 이 머지됐고, 같은 브랜치로 열린 PR 이 없다
#   - 미커밋 변경이 없다 (git worktree remove 를 --force 없이 쓰므로 git 도 한 번 더 막는다)
#   - 원격에 없는 커밋이 없다
#   - 그 안에서 실행 중인 프로세스가 없다
# 머지 여부와 별개로, paseo 워크트리는 에이전트가 모두 보관됐고 그 상위 세션도 살아 있지 않으면 미커밋·미푸시·사용 중 조건만 보고 지운다
# (아래 「paseo 워크트리」 단계). 도는 프로세스는 버려진 헤드리스 크롬(바로 아래 단계) 말고는 끄지 않는다.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"
shopt -s nullglob
here=$(cd "$(dirname "$0")" && pwd)
read_json() { python3 "$here/disk-cleanup.py" "$@"; }

# 맨 앞은 레포 소유자에 맞는 계정으로 부르는 gh 래퍼다. 없으면 gh 는 활성 계정만 써서 다른 계정의 비공개 레포를 읽지 못한다.
OLD_PATH=$PATH
export PATH="$HOME/.local/share/agent-core/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
home=$HOME log="$HOME/Library/Logs/disk-cleanup.log" windows=
avail() { df -k /System/Volumes/Data | awk 'NR==2{print $4}'; }
in_use() { printf '%s\n' "$busy" | grep -qF -- "$1"; }
remove_worktree() { git -C "$1" worktree remove "$2"; }
if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
  windows=1
  # 도구가 설치된 자리가 기기마다 달라 있던 PATH 를 이어 쓴다. /usr/bin 이 앞이어야 find·sort 가 Windows 의 다른 명령으로 풀리지 않는다.
  export PATH="$HOME/.local/share/agent-core/bin:$HOME/.local/bin:/usr/bin:$OLD_PATH"
  home=$(cygpath -m "$HOME") log="$HOME/.claude/state/disk-cleanup.log"  # git 과 Paseo 는 경로를 C:/… 로 낸다
  mkdir -p "$HOME/.claude/state"
  shopt -s nocasematch
  avail() { df -k --output=avail "$HOME" | tail -1; }
  in_use() { printf '%s\n' "$busy" | grep -qiF -- "$1"; }
  # git 은 junction(pnpm 의 node_modules)과 그것이 든 폴더를 남기고 성공으로 끝난다. rm 은 가리키는 곳을 두고 링크만 지우므로 남은 것을 마저 지운다.
  remove_worktree() { git -C "$1" worktree remove "$2" && rm -rf "$2"; }
fi
exec >>"$log" 2>&1

before=$(avail)
echo "=== $(date '+%F %T') 시작 (여유 $((before / 1024 / 1024))GB)"

if [ -n "$windows" ]; then
  no_procs() { echo "프로세스를 조회하지 못해 아무것도 지우지 않음"; exit 1; }
  procs=$(win-procs) || no_procs
  # 버려진 헤드리스 크롬을 끈다. 판정과 먼저 하는 까닭은 아래 macOS 쪽과 같다. /T 는 자식이 적어 둔 부모 번호만 보고 남의 프로세스까지 끌 수 있어 쓰지 않는다.
  orphans=0
  while IFS=$'\t' read -r pid etime folder; do
    taskkill //F //PID "$pid" >/dev/null 2>&1 || { echo "헤드리스 크롬을 끄지 못함($etime): $folder"; continue; }
    orphans=$((orphans + 1)) && echo "헤드리스 크롬 종료($etime): $folder"
  done < <(read_json orphans <<<"$procs")
  [ $orphans -gt 0 ] && { sleep 3; procs=$(win-procs) || no_procs; }
  # 작업 폴더를 읽을 수 없는 프로세스(관리자 권한 등)도 있어 명령줄에 나온 경로까지 쓰는 중으로 본다.
  busy=$(read_json busy <<<"$procs")
  [ -n "$busy" ] || { echo "프로세스 목록을 읽지 못해 아무것도 지우지 않음"; exit 1; }
else
  # 스크립트가 --remote-debugging-port 로 띄운 헤드리스 크롬은 스크립트가 닫지 않고 끝나면 혼자 남아 메모리를 붙잡고, 그만큼 스왑이 디스크를 쓴다.
  # 띄운 프로세스가 없고(부모가 1) 하루가 넘었고 포트에 접속한 곳이 없는 것만 끈다. lsof 가 읽지 못하면 LISTEN 도 안 나와 남는다.
  # agent-browser 의 크롬은 명령 사이에 접속이 없어도 쓰는 중이라 뺀다. 버려진 크롬의 작업 폴더를 쓰는 중으로 잡지 않게 워크트리보다 먼저 한다.
  orphans=0
  while read -r pid ppid etime command; do
    [[ $ppid == 1 && $etime == *-* && $command == *--remote-debugging-port=* && $command != *agent-browser* ]] || continue
    [[ $command == *chrome-headless-shell* || $command == *--headless* ]] || continue
    tcp=$(lsof -nP -a -p "$pid" -iTCP -FT 2>/dev/null)
    [[ $tcp == *TST=LISTEN* && $tcp != *TST=ESTABLISHED* ]] || continue
    cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
    kill "$pid" && orphans=$((orphans + 1)) && echo "헤드리스 크롬 종료($etime): $cwd"
  done < <(ps -axww -o pid=,ppid=,etime=,command=)
  [ $orphans -gt 0 ] && sleep 3
  busy=$(lsof -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
fi

# 머지됐고 같은 이름으로 열린 PR 이 없는 브랜치 이름들.
merged_branches() {
  (cd "$1" && gh pr list --state all --limit 1000 --json headRefName,state \
    -q 'group_by(.headRefName)[] | select(any(.state == "MERGED") and (any(.state == "OPEN") | not)) | .[0].headRefName')
}

# 새벽에는 GitHub 연결이 수십 초 거부될 때가 있다. 그대로 넘기면 워크트리가 쌓이므로 이어질 때까지 기다린다. 레포를 모두 합쳐 5분까지만 기다린다.
net_wait=300
wait_github() {
  while [ $net_wait -gt 0 ]; do
    curl -s -o /dev/null -m 5 https://api.github.com/ && return 0
    sleep 10
    net_wait=$((net_wait - 10))
  done
  return 1
}

# gh 로 조회할 수 없는 소유자는 프로필이 뺀다(profile.json 의 scripts.cleanupSkipOwners).
skip_owners=$(read_json skip-owners "$here/config.json" 2>/dev/null)

for repo in "$home"/repos/*/; do
  repo=${repo%/}
  [ ! -L "$repo" ] && [ -d "$repo/.git" ] || continue
  owner=$(git -C "$repo" remote get-url origin 2>/dev/null)
  owner=${owner#*github.com[:/]} owner=${owner%%/*}
  [ -n "$owner" ] && printf '%s\n' "$skip_owners" | grep -qxF -- "$owner" && continue
  merged=$(merged_branches "$repo" 2>/dev/null) || { wait_github && merged=$(merged_branches "$repo"); } || { echo "gh 실패, 건너뜀: $repo"; continue; }

  git -C "$repo" worktree list --porcelain | awk '/^worktree /{print substr($0, 10)}' | while read -r wt; do
    [[ "$wt" == "$repo" ]] && continue
    # paseo 워크트리는 머지됐어도 세션이 살아 있을 수 있어 아래 보관 판정 루프만 지운다.
    [[ "$wt" == "$home/.paseo/worktrees/"* ]] && continue
    br=$(git -C "$wt" rev-parse --abbrev-ref HEAD 2>/dev/null) || continue
    printf '%s\n' "$merged" | grep -qxF -- "$br" || continue
    [ -z "$(git -C "$wt" status --porcelain)" ] || { echo "건너뜀(미커밋): $wt"; continue; }
    [ "$(git -C "$wt" rev-list HEAD --not --remotes | wc -l)" -eq 0 ] || { echo "건너뜀(미푸시): $wt"; continue; }
    in_use "$wt" && { echo "건너뜀(사용 중): $wt"; continue; }
    remove_worktree "$repo" "$wt" && echo "삭제: $wt"
  done
  git -C "$repo" worktree prune
done

# paseo 워크트리(~/.paseo/worktrees)는 거기서 돌던 에이전트가 모두 보관(archive)됐으면 머지 여부와 상관없이 지운다.
# 살아 있는(보관 안 된) 에이전트나 그 상위 세션이 하나라도 있거나, 에이전트가 하나도 없거나, 사용 중이거나, 미커밋·미푸시가 있으면 남긴다.
if agents=$(paseo ls -a -g --json 2>/dev/null) && [ -n "$agents" ]; then
  for wt in "$home"/.paseo/worktrees/*/*/; do
    wt=${wt%/}
    [ ! -L "$wt" ] || continue
    counts=$(printf '%s\n' "$agents" | read_json sessions "$wt" "~${wt#"$home"}")
    read -r total live <<<"$counts"
    [ "${total:-0}" -gt 0 ] && [ "${live:-1}" -eq 0 ] || continue
    [ -z "$(git -C "$wt" status --porcelain 2>/dev/null)" ] || { echo "건너뜀(미커밋): $wt"; continue; }
    [ "$(git -C "$wt" rev-list HEAD --not --remotes 2>/dev/null | wc -l)" -eq 0 ] || { echo "건너뜀(미푸시): $wt"; continue; }
    in_use "$wt" && { echo "건너뜀(사용 중): $wt"; continue; }
    repo=$(dirname "$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir)")
    remove_worktree "$repo" "$wt" && echo "삭제(보관된 세션): $wt"
  done
else
  echo "paseo 조회 실패, 보관된 세션 워크트리 정리 건너뜀"
fi

# 빌드 캐시는 4일 이상 쓰지 않은 것만 지운다(Turbopack dev 캐시는 아래 예외). 매일 작업하는 레포의 캐시는 남겨 아침 첫 빌드가 느려지지 않게 한다.
# 레포 원본·.claude 워크트리(~/repos)와 paseo 워크트리(~/.paseo/worktrees)가 대상이다.
cache_roots=("$home/repos" "$home/.paseo/worktrees")
find "${cache_roots[@]}" -type d -name node_modules -prune -o -type d -path '*/.turbo/cache' -print | while read -r d; do
  n=$(find "$d" -type f -mtime +3 -print -delete | wc -l | tr -d ' ')
  [ "$n" -gt 0 ] && echo "turbo 캐시 ${n}개 삭제: $d"
done
find "${cache_roots[@]}" -type d -name node_modules -prune -o -type d -name .next -print -prune | while read -r d; do
  if [ -n "$(find "$d" -type f -mtime -4 -print -quit)" ]; then
    # 최근에 썼어도 Turbopack dev 캐시(.next/dev)는 dev 서버를 띄워 둔 만큼 끝없이 커진다. dev 서버가 꺼져 있고 2GB 를 넘으면 지운다.
    [ -d "$d/dev" ] || continue
    [ "$(du -sk "$d/dev" | cut -f1)" -gt $((2 * 1024 * 1024)) ] || continue
    in_use "$(dirname "$d")" && { echo "건너뜀(dev 서버 실행 중, $(du -sh "$d/dev" | cut -f1)): $d/dev"; continue; }
    rm -rf "$d/dev" && echo "Turbopack dev 캐시 삭제(2GB 초과): $d/dev"
    continue
  fi
  # 요청이 없어 4일간 안 바뀌었어도 dev 서버·next start 가 쓰는 중일 수 있다.
  in_use "$(dirname "$d")" && { echo "건너뜀(서버 실행 중): $d"; continue; }
  rm -rf "$d" && echo "캐시 삭제: $d"
done

# Chrome 은 실행할 때마다 앱 전체를 TMPDIR 옆 X 폴더에 복제(code_sign_clone)하고, 비정상 종료되면 남긴다. 업데이트 뒤에는 옛 버전 용량을 그대로 붙잡는다.
# 하루 넘은 복제본 중 지금 어떤 프로세스도 열고 있지 않은 것만 지운다.
clone_root="${TMPDIR:-/tmp}"; clone_root="${clone_root%/}"; clone_root="$(dirname "$clone_root")/X/com.google.Chrome.code_sign_clone"
if [ -d "$clone_root" ]; then
  opened=$(lsof -Fn 2>/dev/null | sed -n 's/^n//p' | grep -oE 'code_sign_clone/code_sign_clone\.[^/]+' | sort -u)
  n=0
  while read -r c; do
    printf '%s\n' "$opened" | grep -qxF -- "code_sign_clone/$(basename "$c")" && continue
    rm -rf "$c" && n=$((n + 1))
  done < <(find "$clone_root" -maxdepth 1 -type d -name 'code_sign_clone.*' -mmin +2880)
  [ "$n" -gt 0 ] && echo "Chrome 복제본 ${n}개 삭제"
fi

# ui-diff 결과물은 2주(14일)까지만 보관한다. ~/.paseo/*ui-diff* 폴더의 하위 항목과 ui-diff 가 임시로 만든 TMPDIR 의 ui-diff-* 폴더가 대상이다.
# 출력 폴더를 다른 곳으로 지정해 만든 결과물은 알 수 없어 지우지 않는다.
for d in "$HOME"/.paseo/*ui-diff*/; do
  d=${d%/}
  [ ! -L "$d" ] || continue
  find "$d" -mindepth 1 -maxdepth 1 -mtime +14 -print -exec rm -rf {} + | sed 's/^/ui-diff 보관 만료 삭제: /'
done
# Windows 는 /tmp 도 같은 폴더라 ui-diff 스킬이 띄운 「전」 워크트리가 여기 있다. 워크트리가 든 폴더는 남긴다.
find "${TMPDIR:-/tmp}" -maxdepth 1 -type d -name 'ui-diff-*' -mtime +14 | while read -r d; do
  [ -n "$windows" ] && [ -n "$(find "$d" -maxdepth 2 -name .git)" ] && continue
  rm -rf "$d" && echo "ui-diff 임시 폴더 삭제: $d"
done

# Docker 가 켜져 있을 때만 4일 넘게 안 쓴 빌드 캐시와 이미지를 지운다. 컨테이너가 쓰는 이미지는 docker 가 지우지 않는다.
# 볼륨은 이름 없는(익명) 볼륨 중 어떤 컨테이너도 안 쓰는 것만 지운다(docker volume prune 기본 동작). 이름 있는 볼륨은 건드리지 않는다.
docker=/Applications/Docker.app/Contents/Resources/bin/docker
[ -n "$windows" ] && docker=$(command -v docker)
if [ -x "$docker" ] && "$docker" info >/dev/null 2>&1; then
  "$docker" builder prune -f --filter until=96h | tail -1
  "$docker" image prune -a -f --filter until=96h | tail -1
  "$docker" volume prune -f | tail -1
else
  echo "Docker 꺼짐, 빌드 캐시 정리 건너뜀"
fi

# Docker Desktop 이 받아 둔 업데이트 파일(.dmg 와 설치 준비 폴더)은 4일 넘게 남은 것만 지운다. 받는 중인 업데이트를 건드리지 않기 위해서다.
# TMPDIR/com.docker.install 은 마운트된 디스크 이미지라 지울 수 없고 용량도 쓰지 않아 대상에서 뺀다.
find "${TMPDIR:-/tmp}/DockerDesktopUpdates" -maxdepth 1 -type f -name '*.dmg' -mtime +3 -print -delete 2>/dev/null | sed 's/^/Docker 업데이트 파일 삭제: /'
find "$HOME/Library/Application Support/com.docker.install" -maxdepth 1 -name in_progress -mtime +3 -print -exec rm -rf {} + 2>/dev/null | sed 's/^/Docker 설치 잔여물 삭제: /'

# 홈의 package.json(packageManager) 때문에 yarn 이 막히고, / 에서는 pnpm 이 임시 파일을 못 써서 TMPDIR 에서 실행한다.
cd "${TMPDIR:-/tmp}"
npm cache clean --force
if command -v yarn >/dev/null; then yarn cache clean; fi
pnpm store prune

after=$(avail)
echo "=== $(date '+%F %T') 완료: $(( (after - before) / 1024 ))MB 확보 (여유 $((after / 1024 / 1024))GB)"
