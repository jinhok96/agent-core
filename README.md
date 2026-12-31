# agent-core

코딩 에이전트 환경(지침·스킬·서브에이전트·스크립트·[Paseo](https://paseo.sh) 플러그인)의 공용 원본입니다.
회사·개인처럼 쓰는 곳에 따라 다른 것은 별도 프로필 레포에 두고, 설치할 때 둘을 합칩니다.

| 위치 | 두는 것 |
|---|---|
| `agent/` | 어느 LLM 서비스에나 쓰는 지침·스킬·서브에이전트·스크립트·[훅](agent/hooks/README.md) |
| `adapters/<서비스>/` | 공통 원본을 그 서비스의 파일로 바꾸는 변환기와, 그 서비스에만 뜻이 있는 스킬(`skills/`). 지금은 `claude` 만 있습니다 |
| `paseo/` | Paseo 플러그인(옮기는 중). 형식은 [paseo/README.md](paseo/README.md) |
| `examples/profile/` | 프로필 예시. CI 가 이것만으로 설치되는지 확인합니다 |

## 프로필

| 파일 | 뜻 |
|---|---|
| `profile.json` | `core` 는 쓸 버전(커밋·태그), `models` 는 역할(`main`·`mid`·`small`·`review`)별 실제 모델, `overrides` 는 core 파일을 일부러 바꾸는 경로 |
| `forbidden.txt` | core 에 들어가면 안 되는 단어. 한 줄에 정규식 하나 |
| `instructions/` `skills/` `agents/` `scripts/` | core 뒤에 붙거나 더해지는 것 |
| `skills/<core 스킬>/profile.md` | core 스킬에 더하는 규칙. core 스킬은 이 파일이 있으면 이어서 읽고, 서로 다르면 이 파일을 따릅니다 |
| `providers/claude/settings.json` | core 설정에 합칠 값 |
| `paseo/` | 이 프로필에만 있는 플러그인과, core 플러그인에 붙일 확장 |

`profile.json` 에는 다음도 둘 수 있습니다.

- `hooks`: 레포 이름·이슈 규칙처럼 훅이 쓰는 값. 칸은 [agent/hooks/README.md](agent/hooks/README.md) 에 있습니다
- `accounts`: 레포 소유자별 GitHub 계정. `[{ "owners": ["acme"], "login": "acme-bot", "name": "Acme Bot", "email": "bot@example.com" }]`
- `paseo`: 플러그인 데이터 위치(`data`)와 플러그인별 설정(`settings`)

기기마다 다른 값은 `~/.config/agent-core/config.json` 에 둡니다. `profiles` 는 이 기기에 있는 프로필 폴더 목록이고, `paseo` 는 프로필의 `paseo` 위에 얹습니다.

## 설치

```bash
node bin/agent-core.mjs plan --profile ../my-profile
```

| 설치 위치 | 내용 |
|---|---|
| `~/.claude` | 지침·스킬·서브에이전트·스크립트·설정·훅. 훅은 `apply` 가 빌드하므로 [Rust](https://rustup.rs) 가 있어야 합니다 |
| `~/.local/share/agent-core/paseo/<id>` | 조립한 플러그인. `paseo plugin install <폴더>` 로 등록합니다 |
| `~/.local/share/agent-core/bin/gh` | 계정을 골라 주는 `gh` 래퍼. 이 `bin` 폴더를 `PATH` 맨 앞에 넣으면 켜집니다 |

시험할 때는 `--home <임시 폴더>` 를 줍니다. 홈 대신 그 폴더에 설치하고 기기 설정도 거기서 읽습니다.

`apply` 는 자신이 만든 파일만 바꾸고 지웁니다. 직접 고친 파일이나 원래 있던 파일이 있으면 아무것도 쓰지 않고 멈춥니다.

`settings.json` 은 Claude Code 와 다른 앱도 고치므로 파일이 아니라 칸(배열은 원소)마다 견줍니다. core 와 프로필이 넣은 것만 바꾸거나 지우고 나머지는 남깁니다.
넣은 값을 누가 고쳤으면 `settings.json (theme)` 처럼 그 자리를 알리고 멈춥니다. 그러면 프로필의 `providers/claude/settings.json` 에 다음처럼 적습니다.

- 고친 값을 쓰려면 그 값을 적습니다. 배열은 core 것에 이어 붙으므로, 원소를 고치거나 빼려면 `{"permissions": {"allow": {"$set": ["Bash(npx eslint *)"]}}}` 처럼 `$set` 으로 통째로 바꿉니다.
- core 의 값을 쓰지 않으려면 `null` 로 적습니다. 지난 설치가 넣은 것은 지우고, 누가 고친 값은 남깁니다.

## GitHub 계정

회사와 개인처럼 계정이 여럿인 기기에서 레포마다 맞는 계정만 쓰게 합니다. 기준은 `profiles` 에 적은 모든 프로필의 `accounts` 입니다.

- **`gh` 래퍼**: `-R`, `--owner`·`--org`, 명령에 적은 레포·주소, 지금 폴더의 remote 순서로 소유자를 찾아 그 계정의 토큰을 `GH_TOKEN` 으로 넣습니다. 활성 계정은 바꾸지 않고 토큰을 저장하거나 출력하지 않습니다. 모르는 소유자, `gh auth`, 이미 `GH_TOKEN` 이 있는 호출은 그대로 넘깁니다. 그 계정으로 로그인돼 있지 않으면 다른 계정으로 부르지 않고 멈춥니다.
- **git 훅**: 커밋과 푸시 때 작성자·커미터·태그를 만든 사람이 그 계정과 다르면 막습니다. core 는 아래 `.githooks` 에 들어 있고, 프로필 레포는 한 번 켭니다.

```bash
git -C ../my-profile config core.hooksPath "$PWD/.githooks/profile"
```

git 은 이 폴더가 없어도 알리지 않고 훅을 건너뜁니다. core 체크아웃을 옮기면 다시 켭니다.

## core 를 고칠 때

처음 한 번 `git config core.hooksPath .githooks` 로 훅을 켜고, `~/.config/agent-core/config.json` 에 `{"profiles": ["<프로필 폴더>"]}` 를 적습니다. core 레포 소유자의 계정이 그 프로필들의 `accounts` 에 있어야 커밋할 수 있습니다.
커밋과 푸시 때 그 프로필들의 금지어와 공통 규칙(절대 경로·이메일·토큰)을 검사하고, 푸시할 때는 지나간 커밋까지 봅니다.
