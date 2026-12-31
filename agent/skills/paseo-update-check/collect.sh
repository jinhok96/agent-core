#!/usr/bin/env bash
# Paseo 두 버전 사이 변경 중 우리 플러그인에 닿는 것만 모은다.
# 사용: collect.sh [<from> [<to>]]   (기본 from = 마지막으로 맞춘 버전, to = 최신 릴리스)
# PASEO_PLUGINS 는 플러그인 레포(core) 경로다. 맞춘 버전은 PASEO_VERSION 파일이 있으면 그것, 없으면 루트 package.json 의 SDK 버전이다.
# 출력: 출력 폴더 경로 한 줄. 폴더 안 SUMMARY.txt 부터 읽는다.
set -euo pipefail

REPO=getpaseo/paseo
PLUGINS=${PASEO_PLUGINS:?플러그인 레포 경로를 넣습니다}
SRC=~/.cache/paseo-src
APP_RES=/Applications/Paseo.app/Contents/Resources
app_version() { defaults read "$APP_RES/../Info.plist" CFBundleShortVersionString 2>/dev/null || echo ?; }
if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
  command -v jq >/dev/null || { echo "jq 가 없습니다. winget install jqlang.jq 로 설치합니다" >&2; exit 1; }
  jq() { command jq -b "$@"; }  # CR 을 붙이지 않게 한다
  app_version() { powershell -NoProfile -Command '(Get-Item "$env:LOCALAPPDATA\Programs\Paseo\Paseo.exe" -ErrorAction Stop).VersionInfo.ProductVersion' 2>/dev/null | tr -d '\r' | grep . || echo ?; }
fi

from=${1:-$(cat "$PLUGINS/PASEO_VERSION" 2>/dev/null || jq -er '.devDependencies["@getpaseo/plugin"]' "$PLUGINS/package.json")}
to=${2:-$(gh api "repos/$REPO/releases/latest" --jq .tag_name)}
from=${from#v}; to=${to#v}
out=$(mktemp -d /tmp/paseo-update-XXXX)
[[ $OSTYPE == msys* || $OSTYPE == cygwin* ]] && out=$(cygpath -m "$out")  # 파일을 읽는 도구는 Git Bash 의 /tmp 를 모른다

# 1. 릴리스 노트(from 초과 ~ to 이하)
gh api "repos/$REPO/releases" --paginate --jq '.[] | select(.draft|not) | "\(.tag_name)"' \
  | sed 's/^v//' | sort -V | awk -v f="$from" -v t="$to" '
    function cmp(a,b,  x,y,i,n){n=split(a,x,".");split(b,y,".");for(i=1;i<=3;i++){if(x[i]+0<y[i]+0)return -1;if(x[i]+0>y[i]+0)return 1}return 0}
    cmp($0,f)>0 && cmp($0,t)<=0' > "$out/versions.txt"
: > "$out/release-notes.md"
while read -r v; do
  gh api "repos/$REPO/releases/tags/v$v" --jq .body >> "$out/release-notes.md"
  echo >> "$out/release-notes.md"
done < "$out/versions.txt"

# 2. 소스 diff (전체 클론. blob:none 부분 클론은 넓은 git grep 이 blob 을 하나씩 받다 실패한다)
if [ ! -d "$SRC/.git" ]; then
  git clone -q --no-checkout "https://github.com/$REPO.git" "$SRC"
fi
git -C "$SRC" fetch -q --tags origin
diff_paths() { git -C "$SRC" diff "v$from" "v$to" -- "$@"; }
stat_paths() { git -C "$SRC" diff --stat=200 "v$from" "v$to" -- "$@"; }

diff_paths packages/plugin/src ':(exclude)*.test.ts'      > "$out/sdk.diff"          # 플러그인 SDK 계약
diff_paths public-docs/plugins ':(exclude)*.zh-CN.md' docs/plugins.md > "$out/plugin-docs.diff"
diff_paths docs/design.md                                  > "$out/design.diff"       # dispatch-board 가 따르는 디자인 규칙
diff_paths plugins/claude-usage-source                     > "$out/claude-usage-source.diff"  # claude-usage-labels 가 복사한 원본
diff_paths packages/app/src/usage ':(exclude)*.test.ts'    > "$out/app-usage.diff"    # 사이드바 사용량 표시
stat_paths packages/cli/src                                > "$out/cli.stat"          # session-keeper 가 부르는 CLI
stat_paths plugin-examples                                 > "$out/plugin-examples.stat"

# 3. 우리 쪽 접점
{
  echo "## @getpaseo/plugin 에서 가져다 쓰는 것"
  grep -rhoE --include='*.ts' --include='*.tsx' --exclude-dir=node_modules \
    'import (type )?\{[^}]*\} from "@getpaseo/plugin[^"]*"' "$PLUGINS" \
    | sed -E 's/import (type )?\{([^}]*)\} from "([^"]*)"/\3:\2/' \
    | awk -F: '{n=split($2,a,",");for(i=1;i<=n;i++){x=a[i];gsub(/^ +| +$|type /,"",x);sub(/ as .*/,"",x);if(x!="")print $1" "x}}' \
    | sort -u | awk '{m[$1]=m[$1]" "$2} END{for(k in m)print k":"m[k]}' | sort
  echo; echo "## 등록하는 hook·기여"
  grep -rhoE --include='*.ts' --include='*.tsx' --exclude-dir=node_modules \
    '(addHook|before|on)\("[a-z_.]+"|(add[A-Z][A-Za-z]+|register[A-Z][A-Za-z]+|define[A-Z][A-Za-z]+)\(' "$PLUGINS" | sort | uniq -c | sort -rn
  echo; echo "## 부르는 paseo CLI"
  grep -rhoE --include='*.ts' --exclude-dir=node_modules 'PASEO, \[[^]]*' "$PLUGINS" | sort -u || true
} > "$out/touchpoints.txt"

# 4. 요약
{
  echo "from=$from to=$to"
  echo "설치된 앱: $(app_version) / 데몬 CLI: $(paseo --version 2>/dev/null || echo ?)"
  echo "릴리스: $(tr '\n' ' ' < "$out/versions.txt")"
  for f in sdk.diff plugin-docs.diff design.diff claude-usage-source.diff app-usage.diff; do
    printf '%-26s %s줄\n' "$f" "$(wc -l < "$out/$f" | tr -d ' ')"
  done
  printf '%-26s %s\n' cli.stat "$(tail -1 "$out/cli.stat")"
  printf '%-26s %s\n' plugin-examples.stat "$(tail -1 "$out/plugin-examples.stat")"
  echo "SDK npm 최신: $(npm view @getpaseo/plugin version 2>/dev/null || echo ?)"
  echo "플러그인별 SDK 버전:"
  for p in "$PLUGINS"/package.json "$PLUGINS"/*/package.json; do
    grep -q '"@getpaseo/plugin"' "$p" 2>/dev/null || continue
    printf '  %s %s\n' "$(basename "$(dirname "$p")")" "$(grep -oE '"@getpaseo/plugin": *"[^"]+"' "$p" | sed 's/.*: *//')"
  done
} > "$out/SUMMARY.txt"

echo "$out"
