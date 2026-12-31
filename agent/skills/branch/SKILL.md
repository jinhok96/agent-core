---
name: branch
description: 작업 브랜치·워크트리·로컬 서버 실행 설정을 세팅한다. 항상 `origin/main` 에서 새 브랜치를 따 `.claude/worktrees/<이름>` 워크트리를 만들고 `.claude/launch.json` 에 워크트리 서버 항목을 넣는다. "/branch", "브랜치 따줘", "작업 브랜치 세팅", "워크트리 만들어줘" 같은 요청에 쓴다.
---

# /branch — 작업 브랜치 세팅

같은 폴더에 `profile.md` 가 있으면 이어서 읽는다. 프로필이 이 스킬에 더한 규칙이고, 이 문서와 다르면 그쪽이 우선한다.

흐름: `origin/main` → 작업 브랜치 분기 → 워크트리 작업 → 작업 브랜치 커밋 → 레포 지침의 base 로 PR(기본 main).
이 스킬은 앞의 세 단계(브랜치·워크트리·로컬 실행 설정)까지만 한다. 커밋·푸시·PR 은 하지 않는다.

## 원칙

- 브랜치 이름은 묻지 않고 직접 정한다. 그 밖에 꼭 물어야 할 선택만 `AskUserQuestion` 으로 받는다.
- 세션은 워크트리로 옮기지 않는다(`EnterWorktree` 안 씀). 이후 편집·검사는 워크트리 절대경로로 하고,
  사용자에게 주는 git 명령은 전부 `git -C <워크트리 절대경로> ...` 형식으로 낸다
  (사용자 터미널은 원본 레포 루트에서 돈다).
- 원본 레포 작업 트리의 브랜치는 바꾸지 않는다(checkout·pull·reset 금지).

## Paseo 에서

Paseo 세션이고(`$PASEO_AGENT_ID` 가 있음) 레포 `origin/main` 에 `paseo.json` 이 있으면 이 스킬 대신
`mcp__paseo__create_workspace`(isolation `worktree`, baseBranch `origin/main`)로 워크스페이스를 만든다.
Paseo 가 `.worktreeinclude` 로 env·개인 설정 파일을 복사하고 `worktree.setup` 으로 의존성을 설치한다.
서버는 launch.json 대신 `paseo.json` 의 `scripts` 서비스를 `mcp__paseo__start_workspace_script` 로 띄운다
(포트는 Paseo 가 워크트리마다 따로 주므로 본 체크아웃 서버와 동시에 띄울 수 있다. 주소는 `mcp__paseo__list_workspace_scripts`).

## 0. 준비

```bash
ROOT=$(git worktree list --porcelain | head -1 | sed 's/^worktree //')   # 워크트리 안에서 불려도 원본 레포
git -C "$ROOT" fetch origin --prune
```

## 1. 브랜치 이름

작업 내용은 스킬 인자(`/branch 목록 무한스크롤`)나 대화 맥락에서 가져온다.
둘 다 없으면 어떤 작업인지 `AskUserQuestion` 으로 묻는다(레포 상태에서 짐작되는 후보를 선택지로 준다).
이름은 묻지 않고 직접 하나 정한다(사용자가 인자로 이름을 주면 그것을 쓴다).
- 형식: `<유형>/<kebab-case>` — 유형은 `feat` / `fix` / `refactor` / `chore`. 영문 소문자, 3~4단어 이내.
- 이미 있는 이름(`git -C "$ROOT" show-ref refs/heads/<b> refs/remotes/origin/<b>`)은 쓰지 않고 다른 이름을 고른다.

## 2. 워크트리 생성

이름(`<slug>`)은 브랜치의 마지막 `/` 뒤(`feat/article-list` → `article-list`).
```bash
git -C "$ROOT" worktree add --no-track -b <브랜치> "$ROOT/.claude/worktrees/<slug>" origin/main
```
`--no-track` 필수 — 없으면 새 브랜치가 `origin/main` 을 추적해 push 가 main 으로 갈 수 있다.

## 3. 워크트리 실행 준비

1. 무시된 env 파일 복사 — 원본의 `.env*` 를 같은 상대경로로 `cp` 한다. **내용은 열지 않는다.**
   ```bash
   git -C "$ROOT" ls-files --others --ignored --exclude-standard -- '.env*' '**/.env*'
   ```
2. `$ROOT/.claude/settings.local.json` 이 있으면 워크트리의 같은 경로로 `cp` 한다. 개인 권한·훅(레포 `CLAUDE.local.md` 에
   적힌 개인 훅 등)이 여기 있고, 워크트리 세션은 워크트리의 파일만 읽는다.
3. `pnpm-lock.yaml` 이 있으면 워크트리 루트에서 `pnpm install --frozen-lockfile` (백그라운드 실행).

## 4. launch.json

원본 레포 `$ROOT/.claude/launch.json` 을 고친다(preview 는 워크트리가 아니라 원본의 launch.json 을 읽는다). 파일이 없으면 이 단계는 건너뛴다.

1. `runtimeArgs` 에 `.claude/worktrees/` 가 들어간 기존 항목은 지우고 새 항목 하나로 교체한다(워크트리 항목은 항상 1개).
2. 새 항목은 그 레포의 주 앱 항목을 복제해 `--filter <패키지>` 를 `-C <워크트리>/<앱 경로>` 로 바꾼 것. 포트는 원래 값 그대로.
   이름은 원래 항목 이름의 환경 부분을 `<slug>` 로 바꾼다(`web-dev` → `web-<slug>`). 레포 `CLAUDE.local.md` 에 항목 형식이 있으면 그것을 따른다.
   ```json
   {
     "name": "web-<slug>",
     "runtimeExecutable": "pnpm",
     "runtimeArgs": ["-C", "<ROOT>/.claude/worktrees/<slug>/apps/web", "dev"],
     "port": 3000
   }
   ```
   포트가 같으므로 본 체크아웃 서버와 동시에 못 띄운다.
3. launch.json 이 git 추적 파일이면 로컬에서만 변경을 숨긴다:
   ```bash
   git -C "$ROOT" ls-files --error-unmatch .claude/launch.json && git -C "$ROOT" update-index --skip-worktree .claude/launch.json
   ```
   공용 항목을 고쳐 커밋할 때나 pull 이 launch.json 때문에 막힐 때는 `--no-skip-worktree` 로 풀고(워크트리 항목은 빼고) 다시 건다.

## 5. 보고

짧게:
- 브랜치 · 워크트리 절대경로 · launch.json 항목 이름
- 첫 푸시 명령(한 줄 bash 블록): `git -C <워크트리> push -u origin <브랜치>`
- pnpm install 이 아직 도는 중이면 그 사실
