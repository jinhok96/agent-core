#!/usr/bin/env bash
# pnpm 워크스페이스 검증 묶음 실행기. 패키지마다 check-types·lint·test 를 모두 동시에 돌리고 원래 순서대로 한 줄씩 판정한다.
#
# 사용법(레포 루트나 워크트리 안 어디서든):
#   ~/.claude/scripts/verify.sh <패키지> [<패키지>...] [-- <스크립트>...]
#   예) verify.sh web
#       verify.sh . -- check-types lint build   (`.` 또는 루트 package.json 의 name 은 레포 루트 스크립트)
#       verify.sh admin @acme/core -- check-types lint
# 스크립트 기본값은 check-types lint test 이고, 패키지에 정의되지 않은 스크립트는 건너뛴다(SKIP).
# build 는 나머지가 끝난 뒤 한 번에 하나씩 돌린다. 여러 앱 build 처럼 오래 걸리면 Bash run_in_background 로 부르고 다른 일을 한다.
# 단, -- 뒤에 직접 적은 스크립트가 없거나 한 패키지에서 하나도 돌지 않으면 FAIL 이다(건너뛰고 통과로 보이는 것을 막는다).
#
# 출력: 단계마다 `PASS|FAIL|SKIP <패키지> <스크립트>`. 실패면 로그 경로와 에러 줄(최대 15줄)을 붙인다.
# 마지막 줄은 `verify: 통과 N · 실패 M · 건너뜀 K`. 하나라도 실패하면 종료 코드 1.
# 같은 코드면 같은 출력을 낸다(시간·난수를 찍지 않는다). 전체 로그는 $TMPDIR/verify/<워크트리 경로 해시>/ 에 남는다.
set -uo pipefail

pkgs=()
scripts=()
seen_sep=0
for a in "$@"; do
  if [ "$a" = "--" ]; then seen_sep=1; continue; fi
  if [ $seen_sep -eq 1 ]; then scripts+=("$a"); else pkgs+=("$a"); fi
done
[ ${#pkgs[@]} -eq 0 ] && { echo "사용법: verify.sh <패키지>... [-- <스크립트>...]" >&2; exit 2; }
explicit=1
[ ${#scripts[@]} -eq 0 ] && { scripts=(check-types lint test); explicit=0; }

root=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "git 저장소 안에서 실행하세요" >&2; exit 2; }
cd "$root" || exit 2
# 워크트리마다 폴더를 나눠, 다른 세션이 같은 패키지를 동시에 검증해도 로그·종료 코드 파일이 겹치지 않게 한다.
tmp=${TMPDIR:-/tmp}
[[ $OSTYPE == msys* || $OSTYPE == cygwin* ]] && tmp=$(cygpath -m "$tmp")  # 파일을 읽는 도구는 Git Bash 의 /tmp 를 모른다
logdir="$tmp/verify/$(printf '%s' "$root" | cksum | cut -d' ' -f1)"
mkdir -p "$logdir"

# 패키지 이름 -> 정의된 스크립트 목록
has_script() {
  node -e '
    const fs=require("fs"),path=require("path");
    const [name,script]=process.argv.slice(1);
    if (name===".") {
      const j=JSON.parse(fs.readFileSync("package.json","utf8"));
      process.exit(j.scripts && j.scripts[script] ? 0 : 1);
    }
    for (const top of ["apps","packages"]) {
      if (!fs.existsSync(top)) continue;
      for (const d of fs.readdirSync(top)) {
        const p=path.join(top,d,"package.json");
        if (!fs.existsSync(p)) continue;
        const j=JSON.parse(fs.readFileSync(p,"utf8"));
        if (j.name===name) process.exit(j.scripts && j.scripts[script] ? 0 : 1);
      }
    }
    process.exit(3);
  ' "$1" "$2"
}

# 루트 패키지 이름으로 적어도 `.` 로 본다
rootname=$(node -p 'try { require("./package.json").name ?? "" } catch { "" }')
for i in "${!pkgs[@]}"; do [ -n "$rootname" ] && [ "${pkgs[$i]}" = "$rootname" ] && pkgs[$i]=.; done

# 패키지 -> 로그 파일 이름 앞부분
slug() { [ "$1" = . ] && echo root || printf '%s' "$1" | tr '/@' '__'; }

pass=0; fail=0; skip=0
run_one() {
  local log="$logdir/$(slug "$1")-$2.log" cmd
  if [ "$1" = . ]; then cmd=(pnpm run "$2"); else cmd=(pnpm --filter "$1" "$2"); fi
  "${cmd[@]}" > "$log" 2>&1; echo $? > "$log.rc"
}
# 1단계: build 를 뺀 작업을 모두 동시에 띄우고, 메모리를 많이 쓰는 build 는 그 뒤 하나씩 돌린다
for p in "${pkgs[@]}"; do for s in "${scripts[@]}"; do
  if [ "$s" != build ] && has_script "$p" "$s"; then run_one "$p" "$s" & fi
done; done
wait
case " ${scripts[*]} " in *" build "*)
  for p in "${pkgs[@]}"; do has_script "$p" build && run_one "$p" build; done ;;
esac
# 2단계: 원래 순서대로 판정을 찍는다
for p in "${pkgs[@]}"; do
  ran=0
  for s in "${scripts[@]}"; do
    has_script "$p" "$s"; r=$?
    if [ $r -eq 3 ]; then echo "FAIL $p (패키지 없음)"; fail=$((fail+1)); ran=1; break; fi
    if [ $r -ne 0 ] && [ $explicit -eq 1 ]; then echo "FAIL $p $s (스크립트 없음)"; fail=$((fail+1)); continue; fi
    if [ $r -ne 0 ]; then echo "SKIP $p $s"; skip=$((skip+1)); continue; fi
    ran=1
    log="$logdir/$(slug "$p")-$s.log"
    if [ "$(cat "$log.rc")" = 0 ]; then
      echo "PASS $p $s"; pass=$((pass+1))
    else
      echo "FAIL $p $s  로그: $log"; fail=$((fail+1))
      grep -E 'error|Error|✗|×|FAIL|failed' "$log" | grep -vE 'ELIFECYCLE|ERR_PNPM_RECURSIVE|Command failed with exit code' | head -15 | sed 's/^/  /'
    fi
  done
  [ $ran -eq 0 ] && [ $explicit -eq 0 ] && { echo "FAIL $p (돌릴 스크립트 없음: ${scripts[*]})"; fail=$((fail+1)); }
done
echo "verify: 통과 $pass · 실패 $fail · 건너뜀 $skip"
[ $fail -eq 0 ]
