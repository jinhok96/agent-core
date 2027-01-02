# agent-core

코딩 에이전트 환경(지침·스킬·서브에이전트·스크립트·루틴·[Paseo](https://paseo.sh) 플러그인)의 공용 원본입니다.
회사·개인처럼 쓰는 곳에 따라 다른 것은 별도 프로필 레포에 두고, 설치할 때 둘을 합칩니다.
macOS 와 Windows(x64, WSL 없이)에 설치합니다.

| 위치 | 두는 것 |
|---|---|
| `agent/` | 어느 LLM 서비스에나 쓰는 지침·스킬·서브에이전트·스크립트·예약 루틴(`routines/`)·launchd 틀(`launchd/`)·Windows 작업 스케줄러 틀(`task-scheduler/`)·[훅](agent/hooks/README.md) |
| `adapters/<서비스>/` | 공통 원본을 그 서비스의 파일로 바꾸는 변환기와, 그 서비스에만 뜻이 있는 스킬·스크립트·launchd 와 작업 스케줄러 틀·모델 가이드(`model-guide/`). 지금은 `claude` 만 있습니다 |
| `paseo/` | Paseo 플러그인(옮기는 중). 형식은 [paseo/README.md](paseo/README.md) |
| `examples/profile/` | 프로필 예시. CI 가 이것만으로 설치되는지 확인합니다 |

- 새 컴퓨터에 설치하기: [docs/new-computer.md](docs/new-computer.md)
- Windows 컴퓨터에서 확인할 것: [docs/windows-check.md](docs/windows-check.md)
- 프로필의 규칙을 core 로 올리기: [docs/promote.md](docs/promote.md)
- 쓰던 환경을 바꾸고 되돌리기: [docs/cutover.md](docs/cutover.md)

## 프로필

| 파일 | 뜻 |
|---|---|
| `profile.json` | `core` 는 쓸 버전(커밋·태그), `models` 는 역할(`main`·`mid`·`small`·`review`)별 실제 모델, `overrides` 는 core 파일을 일부러 바꾸는 경로 |
| `forbidden.txt` | core 에 들어가면 안 되는 단어. 한 줄에 정규식 하나 |
| `instructions/` `skills/` `agents/` `scripts/` `routines/` | core 뒤에 붙거나 더해지는 것 |
| `skills/<core 스킬>/profile.md` | core 스킬에 더하는 규칙. core 스킬은 이 파일이 있으면 이어서 읽고, 서로 다르면 이 파일을 따릅니다 |
| `agents/profile.md` | 서브에이전트와 세션 정책의 근거(core `agents/README.md`)에 더하는 측정과 결정 기록 |
| `routines/<core 루틴>/profile.md` | `weekly-retro` 에 더하는 규칙. 회고가 스스로 고칩니다 |
| `providers/claude/settings.json` | core 설정에 합칠 값 |
| `providers/claude/model-guide/` | 모델 가이드에 더하는 작업 환경(`work-environment.md`)과 측정 기록. core 파일과 이름이 겹치면 멈춥니다 |
| `paseo/` | 이 프로필에만 있는 플러그인과, core 플러그인에 붙일 확장 |

`profile.json` 에는 다음도 둘 수 있습니다.

- `hooks`: 레포 이름·이슈 규칙처럼 훅이 쓰는 값. 칸은 [agent/hooks/README.md](agent/hooks/README.md) 에 있습니다
- `scripts`: 스크립트가 읽는 값. 설치하면 `~/.claude/scripts/config.json` 이 되고 모델 역할, core·프로필 폴더 위치, `paseo.data`(플러그인 데이터 위치)가 함께 들어갑니다. 모두 빼도 됩니다
  - `cleanupSkipOwners`: `disk-cleanup.sh` 가 건드리지 않을 레포 소유자 목록
  - `boardRepos`: 작업 보드 프로젝트 이름마다 카드에 적을 레포 표시
  - `notHuman`: `weekly-retro` 가 사람이 쓴 것으로 세지 않을 메시지의 정규식 목록
  - `usageTools`·`usageFeatures`·`usageDevSessions`: `paseo-usage-review` 가 더 셀 도구·기능과 개발 세션으로 볼 폴더. 형식은 `paseo-usage.py` 에 있습니다
- `launchdPrefix`: launchd 라벨과 Windows 작업 스케줄러의 작업 이름 앞에 붙일 이름(없으면 `agent-core`)
- `accounts`: 레포 소유자별 GitHub 계정. `[{ "owners": ["acme"], "login": "acme-bot", "name": "Acme Bot", "email": "bot@example.com" }]`
- `paseo`: 플러그인 데이터 위치(`data`)와 플러그인별 설정(`settings`)

기기마다 다른 값은 `~/.config/agent-core/config.json` 에 둡니다. `profiles` 는 이 기기에 있는 프로필 폴더 목록이고, `paseo` 는 프로필의 `paseo` 위에 얹습니다.

## 설치

새 컴퓨터는 `bootstrap` 하나로 준비합니다. 그 뒤에는 프로필을 고칠 때마다 `plan` 으로 보고 `apply` 합니다.

```bash
node bin/agent-core.mjs plan --profile ../my-profile
node bin/agent-core.mjs apply --profile ../my-profile
node bin/agent-core.mjs pin --profile ../my-profile    # 프로필이 쓰는 core 버전 올리기
```

| 설치 위치 | 내용 |
|---|---|
| `~/.claude` | 지침·스킬·서브에이전트·스크립트·루틴(`scheduled-tasks/`)·모델 가이드·설정·훅. 훅은 `apply` 가 빌드하므로 [Rust](https://rustup.rs) 가 있어야 합니다 |
| `~/.local/share/agent-core/paseo/<id>` | 조립한 플러그인. `paseo plugin install <폴더>` 로 등록합니다 |
| `~/.local/share/agent-core/launchd/<라벨>.plist` | 이 기기의 경로를 채운 launchd 작업(macOS). 아래처럼 직접 등록합니다 |
| `~/.local/share/agent-core/task-scheduler/<라벨>.xml` | 이 기기의 경로를 채운 작업 스케줄러 작업(Windows). 아래처럼 직접 등록합니다 |
| `~/.local/share/agent-core/bin/gh` | 계정을 골라 주는 `gh` 래퍼(Windows 는 `gh.exe` 와 `paseo.exe`·`python3.exe` 같은 도우미). 이 `bin` 폴더를 `PATH` 맨 앞에 넣으면 켜집니다(`bootstrap` 이 넣습니다) |

시험할 때는 `--home <임시 폴더>` 를 줍니다. 홈 대신 그 폴더에 설치하고 기기 설정도 거기서 읽습니다.

`apply` 는 자신이 만든 파일만 바꾸고 지웁니다. 직접 고친 파일이나 원래 있던 파일이 있으면 아무것도 쓰지 않고 멈춥니다. `--backup <새 폴더>` 를 주면 사본을 남기고 덮으며, `restore <폴더>` 로 설치 전으로 되돌립니다.

`settings.json` 은 Claude Code 와 다른 앱도 고치므로 파일이 아니라 칸(배열은 원소)마다 견줍니다. core 와 프로필이 넣은 것만 바꾸거나 지우고 나머지는 남깁니다.
넣은 값을 누가 고쳤으면 `settings.json (theme)` 처럼 그 자리를 알리고 멈춥니다. 그러면 프로필의 `providers/claude/settings.json` 에 다음처럼 적습니다.

- 고친 값을 쓰려면 그 값을 적습니다. 배열은 core 것에 이어 붙으므로, 원소를 고치거나 빼려면 `{"permissions": {"allow": {"$set": ["Bash(npx eslint *)"]}}}` 처럼 `$set` 으로 통째로 바꿉니다.
- core 의 값을 쓰지 않으려면 `null` 로 적습니다. 지난 설치가 넣은 것은 지우고, 누가 고친 값은 남깁니다.

## 예약 작업

`apply` 는 파일만 만들고 아무것도 등록하지 않습니다.

- **루틴**: `~/.claude/scheduled-tasks/<이름>/SKILL.md` 를 읽히는 Paseo 예약(`paseo schedule create`)을 만듭니다. `community-briefing` 은 먼저 `npm ci --prefix ~/.claude/scheduled-tasks/community-briefing` 을, `weekly-retro` 는 `python3 -m pip install --user pyyaml` 을 한 번 돌립니다(Windows 는 Git Bash 에서).
- **launchd**(macOS): 아래에서 라벨을 바꿔 등록합니다. 같은 일을 하는 옛 작업이 있으면 먼저 `launchctl bootout gui/$(id -u)/<옛 라벨>` 로 내립니다. `paseo-debug-guard` 는 빌드가 필요해 `~/.claude/scripts/paseo-debug-guard/install.sh` 가 등록까지 합니다.

```bash
cp ~/.local/share/agent-core/launchd/<라벨>.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<라벨>.plist
```

- **작업 스케줄러**(Windows): PowerShell 에서 라벨을 바꿔 등록합니다. 관리자 권한은 필요 없습니다. 정의가 바뀌면 같은 명령을 다시 돌리고(`/f` 가 덮어씁니다), `schtasks /delete /tn "<라벨>"` 로 지웁니다. 로그인해 있는 동안 콘솔 창 없이 돌고, 로그는 `~/.local/share/agent-core/logs/` 에 남습니다.

```powershell
schtasks /create /f /tn "<라벨>" /xml "$HOME\.local\share\agent-core\task-scheduler\<라벨>.xml"
schtasks /run /tn "<라벨>"      # 한 번 바로 돌려 보기
schtasks /query /tn "<라벨>" /v /fo list    # 마지막 실행 시간과 결과
```

라벨은 `task-scheduler` 폴더의 파일 이름에서 `.xml` 을 뺀 것입니다(`<launchdPrefix>.routine-catchup`, `<launchdPrefix>.paseo-auto-update`, `<launchdPrefix>.paseo-debug-guard`).

`paseo-debug-guard` 는 계속 도는 작업이라 작업을 지워도 도는 것은 남습니다. 지운 뒤 Git Bash 에서 아래를 돌립니다. 사용자 환경 변수 `PASEO_ELECTRON_FLAGS` 는 남으므로, 포트를 닫으려면 그것도 지웁니다.

```bash
~/.claude/scripts/paseo-debug-guard/guard.sh stop
```

| 작업 | 하는 일 |
|---|---|
| `routine-catchup` | 잠자기·네트워크 끊김으로 밀리거나 실패한 루틴을 다시 돌립니다 |
| `paseo-debug-guard` | Paseo 앱이 디버깅 포트 없이 열리면 포트를 붙여 다시 엽니다. `ab-browser` 플러그인이 이 포트를 씁니다. Windows 에서는 사용자 환경 변수 `PASEO_ELECTRON_FLAGS` 도 넣고, 끝난 앱의 포트를 다른 프로세스가 물려받아 잡고 있으면 풉니다. 켠 지 1분이 넘은 앱은 닫지 않습니다 |
| `paseo-auto-update` | Claude Code 와, 쓰지 않는 동안의 Paseo 앱을 새 버전으로 올리고, 새 버전·새 모델을 점검하는 세션을 엽니다. Windows 에서 npm 으로 설치한 Claude Code 는 도는 세션이 없을 때만 올립니다. Paseo 를 모든 사용자용으로 설치했으면 관리자 승인이 필요해 올리지 않습니다 |

## GitHub 계정

회사와 개인처럼 계정이 여럿인 기기에서 레포마다 맞는 계정만 쓰게 합니다. 기준은 `profiles` 에 적은 모든 프로필의 `accounts` 이고, `bootstrap` 이 아래를 모두 켭니다. `accounts` 를 고치면 다시 돌립니다.

- **git 설정**: remote 주소의 소유자로 작성자와 push 계정을 고릅니다. 토큰은 쓸 때마다 `gh` 에서 받고 저장하지 않습니다. 한 레포에 두 계정의 remote 가 함께 있으면(개인 fork 와 회사 upstream 등) 나중에 적힌 계정이 이기므로, 그 레포에만 `git config user.name`·`user.email` 을 직접 적습니다.

- **`gh` 래퍼**: `-R`, `--owner`·`--org`, 명령에 적은 레포·주소, 지금 폴더의 remote 순서로 소유자를 찾아 그 계정의 토큰을 `GH_TOKEN` 으로 넣습니다. 활성 계정은 바꾸지 않고 토큰을 저장하거나 출력하지 않습니다. Paseo 플러그인도 설치된 이 래퍼로 `gh` 를 부릅니다. 모르는 소유자, `gh auth`, 이미 `GH_TOKEN` 이 있는 호출은 그대로 넘깁니다. 그 계정으로 로그인돼 있지 않으면 다른 계정으로 부르지 않고 멈춥니다.
- **git 훅**: 커밋과 푸시 때 작성자·커미터·태그를 만든 사람이 그 계정과 다르면 막습니다. 손으로 켜려면 프로필 레포에서 아래를 돌립니다.

```bash
git -C ../my-profile config core.hooksPath "$PWD/.githooks/profile"
```

git 은 이 폴더가 없어도 알리지 않고 훅을 건너뜁니다. core 체크아웃을 옮기면 `bootstrap` 을 다시 돌립니다.

## core 를 고칠 때

처음 한 번 `git config core.hooksPath .githooks` 로 훅을 켜고, `~/.config/agent-core/config.json` 에 `{"profiles": ["<프로필 폴더>"]}` 를 적습니다. core 레포 소유자의 계정이 그 프로필들의 `accounts` 에 있어야 커밋할 수 있습니다.
커밋과 푸시 때 그 프로필들의 금지어와 공통 규칙(절대 경로·이메일·토큰)을 검사하고, 푸시할 때는 지나간 커밋까지 봅니다.
