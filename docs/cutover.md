# 쓰던 환경을 agent-core 로 바꾸기

macOS 절차입니다. Windows 새 설치는 [new-computer.md](new-computer.md) 를 봅니다.

직접 관리하던 `~/.claude` 와 Paseo 플러그인이 있는 컴퓨터를 agent-core 설치본으로 바꾸고, 문제가 있으면 되돌리는 절차입니다.
쓰고 있는 환경 한 대를 이 순서로 바꿨습니다. 되돌리기는 옛 레포를 복제한 임시 폴더에서만 시험했습니다. 이 컴퓨터에만 있는 값은 프로필의 문서에 적습니다.

아래에서 `ac` 는 `node ~/repos/agent-core/bin/agent-core.mjs`, `P` 는 프로필 폴더, `T` 는 빈 임시 폴더, `B` 는 사본을 둘 새 폴더입니다. `B` 에는 지침과 설정이 그대로 들어가므로 레포 밖에 둡니다.

## 1. 미리 할 것(도는 세션에 영향 없음)

1. 옮긴 뒤 원본에 생긴 변경을 core 나 프로필에 넣습니다. 옮길 때 적어 둔 원본 커밋부터 `git log -p <커밋>..` 로 봅니다. 프로필의 규칙과 설정(`directRepos`·`sharedTrees`·`editInPlace`)이 옛 플러그인 레포를 고칠 곳으로 가리키면 함께 고칩니다.
2. `ac pin --profile P` 로 core 버전을 올리고 프로필을 커밋합니다.
3. 기기 설정에 이 기기의 값을 적습니다(`dispatch-board`·`ab-browser`·`file-preview` 의 `paseo.settings.<플러그인>.remoteHost` 등).
4. 지금 설정의 사본에 설치해 봅니다.

   ```bash
   mkdir -p T/.claude && cd ~/.claude && git ls-files -z | rsync -a --from0 --files-from=- . T/.claude/
   cp settings.json T/.claude/
   ac plan  --profile P --home T              # 「막힘」이 덮일 파일
   ac apply --profile P --home T --backup T/backup
   diff -r ~/.claude T/.claude | less         # 다른 점을 모두 설명할 수 있어야 합니다
   ```

5. `T/.claude/settings.json` 의 `hooks` 를 봅니다. 배열은 합쳐지므로 **옛 훅이 새 훅과 함께 두 번 돕니다.** 옛 설정에만 있어야 할 줄을 적어 둡니다.
6. 설치하지 않는 옛 파일을 봅니다. `apply` 는 자신이 만들지 않은 파일을 지우지 않으므로 옛 스킬·에이전트·루틴은 남아서 계속 읽힙니다. 지울 것과 둘 것을 정합니다.

   ```bash
   comm -23 <(cd ~/.claude && git -c core.quotePath=false ls-files | sort) \
            <(node -p 'const m=JSON.parse(fs.readFileSync(process.argv[1]));[...Object.keys(m.files),...Object.keys(m.shared)].sort().join("\n")' T/.claude/.agent-core.json | sort) \
     | grep -vE '^(dispatch|retro)/|^\.gitignore$' > T/old.txt; wc -l T/old.txt   # 남길 기록 폴더를 더 적습니다
   ```

7. 임시 폴더에서 되돌려 봅니다: `ac restore T/backup`. 되돌린 폴더가 4번에서 복사한 것과 같아야 합니다.

## 2. 전환

도는 세션은 다음 도구 호출부터 새 훅을 씁니다. **시각을 사용자에게 확인받고**, 도는 세션이 끝났거나 멈춘 때에 합니다.

1. 되돌릴 자리를 남깁니다. 옛 레포 둘에서 `git status --short` 를 보고, 기록 폴더 밖에 커밋하지 않은 변경이 있으면 멈추고 그 변경을 만든 세션이 커밋하게 합니다. 남겨 두면 4번과 되돌리기에서 잃습니다. 비었으면 태그(`before-agent-core`)를 답니다. 이력을 다시 쓸 일이 있으면 태그보다 먼저 합니다. `~/.paseo/config.json` 과 등록 목록(`paseo plugin ls --json`), 등록한 launchd plist, `~/.gitconfig` 를 `B` 옆에 복사합니다. 옛 레포는 지우지 않습니다.
2. `settings.json` 에서 1-5 에 적어 둔 옛 훅 줄을 지웁니다. 되돌릴 때 쓸 원본은 1번의 커밋에 있습니다.
3. `ac apply --profile P --backup B` 로 설치합니다. 훅 바이너리는 다 만든 뒤 한 번에 바뀝니다.
4. 옛 파일을 지웁니다. 옛 레포의 이력에 남아 있습니다. 목록은 1-6 의 명령에서 `T/.claude` 를 `~/.claude` 로 바꿔 **방금 설치한 기록으로 다시 만들고**, 1-6 때와 개수가 같은지 봅니다. `.agent-core.json` 을 읽지 못하면 설치한 파일까지 모두 목록에 들어갑니다. 이어서 `~/.claude` 레포가 기록만 추적하게 합니다. 그대로 두면 설치본이 늘 고친 파일로 보여 세션이 설치본을 커밋합니다.

   ```bash
   cd ~/.claude && tr '\n' '\0' < T/old.txt | xargs -0 rm
   git config --unset core.hooksPath                                       # 지운 폴더의 훅을 쓰고 있었을 때만
   printf '%s\n' '# 지침·스킬·훅은 agent-core 설치본이라 추적하지 않는다.' '/*' '!/.gitignore' '!/dispatch/' '!/retro/' '/retro/runs/*/excerpts/' '.DS_Store' > .gitignore
   git rm -rq --cached -- . ':!dispatch' ':!retro' ':!.gitignore'          # 파일은 그대로 둡니다. 남길 기록 폴더를 더 적습니다
   git status --short | grep -v '^D '                                     # 무시하던 파일이 새로 드러나면 그것을 무시하는 줄을 .gitignore 에 더합니다
   git add .gitignore && git commit -m "설치본을 추적에서 뺌"                # 다른 세션이 스테이징한 것이 없을 때
   ```

   에이전트 세션에서 하면 `git-guard` 가 경로 없는 커밋을 막습니다. 스테이지에 이 변경만 있는지 보고, 사용자가 전환을 승인했으면 명령 맨 앞에 `GIT_GUARD_OK=1` 을 붙입니다.

5. 새 세션 하나를 열어 지침·스킬·훅을 확인합니다. 문제가 있으면 여기서 되돌립니다.
6. 플러그인을 바꿉니다. 같은 이름은 다시 등록할 수 없어 먼저 뺍니다. 데이터(`~/.paseo/plugin-data`)는 남고 `required` 표시는 풀립니다.

   ```bash
   paseo plugin remove <id>          # 새 설치본에 있는 것마다
   ac bootstrap --profile P          # 빠진 플러그인 등록, 계정 분리, gh 래퍼
   paseo plugin require <id>         # 전에 required 였던 것만
   ```

7. launchd 작업은 옛 라벨을 내리고 새 plist 를 올립니다([README 「예약 작업」](../README.md#예약-작업)). 샌드박스 안의 세션에서는 `launchctl bootout` 만 되고 `bootstrap` 은 `Bootstrap failed: 5` 로 실패해 작업이 내려간 채 남으므로, 둘 다 샌드박스 밖 터미널에서 합니다. 루틴 예약은 프롬프트의 경로가 같으면 그대로 둡니다.
8. 옛 플러그인 레포를 가리키는 것을 core 로 돌립니다: 작업 보드의 프로젝트(「프로젝트」 화면에서 메인 레포 core, 서브 레포 프로필), 그 폴더에서 도는 루틴(`paseo schedule update <id> --cwd <core>`). 옛 레포의 `AGENTS.md` 첫 줄에 「더 쓰지 않는다」와 새 자리를 적습니다.

## 3. 확인

| 볼 것 | 방법 |
|---|---|
| 설치본이 그대로인지 | `ac plan --profile P` 가 쓰기·지우기·막힘 0 |
| 훅 | 새 세션에 정책 글이 한 번만 들어오고, 시크릿 파일 읽기가 막히고, `~/.claude/state/hook-failures.jsonl` 에 새 줄이 없음 |
| 스킬 | 새 세션에서 옮긴 스킬을 하나씩 불러 봄 |
| 플러그인 | `paseo plugin ls` 가 모두 running, 앱과 휴대폰에서 화면을 열어 봄 |
| 계정 | 계정마다 레포 하나씩에서 `git config user.email` 과 `gh repo view` |
| 고친 것이 갈 곳 | 새 세션에 규칙을 하나 고치게 하면 `~/.claude` 가 아니라 프로필이 바뀜 |

## 4. 되돌리기

전환한 순서의 반대로 합니다. 전환 전에 한 번 시험합니다.

1. `paseo plugin remove <id>` 뒤 옛 폴더로 `paseo plugin install <옛 폴더>`, 전에 required 였던 것은 `paseo plugin require <id>`.
2. launchd 는 새 라벨을 내리고 복사해 둔 plist 를 올립니다. 2-7 처럼 샌드박스 밖 터미널에서 합니다.
3. `ac restore B`. 덮거나 지운 파일과 훅 바이너리가 설치 전으로 돌아가고, 되돌리기 직전 모습은 `B/after` 에 남습니다. 사본을 여러 번 만들었으면(2-6 의 `bootstrap` 도 하나 만듭니다) 최근 것부터 되돌립니다. 전환한 뒤 서비스가 `settings.json` 에 더한 값도 거기 있습니다.
4. 2-2 와 2-4 에서 지운 것과 추적에서 뺀 것은 옛 레포에서 되살립니다: `git -C ~/.claude restore --source before-agent-core --staged --worktree -- . ':!dispatch' ':!retro'`. 전환한 뒤 쌓인 기록은 그대로 남습니다. `git -C ~/.claude commit -m "설치본 추적을 되돌림"` 으로 커밋합니다(에이전트 세션이면 2-4 처럼 `GIT_GUARD_OK=1`). 2-4 에서 끈 `core.hooksPath` 와 2-8 의 프로젝트·루틴·`AGENTS.md` 안내도 되돌립니다.
5. 계정 분리와 `gh` 래퍼는 둬도 됩니다. 빼려면 `~/.gitconfig` 의 `include` 한 줄과 셸 설정의 `agent-core` 구간을 지웁니다. 전환하면서 손으로 넣은 계정 설정을 지웠으면 그것도 함께 되살립니다. 빠뜨리면 전역 기본 작성자로 커밋됩니다.
6. `git -C ~/.claude diff before-agent-core -- . ':!dispatch' ':!retro'` 가 비었는지 봅니다. `hooks/src`·`hooks/target` 의 빈 폴더와 빌드 결과는 지워도 됩니다.
