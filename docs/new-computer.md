# 새 컴퓨터에 설치하기

`bootstrap` 이 프로필 받기, GitHub 계정 분리, 설치, Paseo 플러그인 등록까지 합니다. 다시 돌려도 된 것은 건너뛰므로 중간에 멈추면 고치고 같은 명령을 다시 돌립니다.

## 1. 직접 할 것

비밀번호와 토큰은 사용자가 직접 넣습니다. `bootstrap` 은 토큰을 묻거나 저장하거나 출력하지 않습니다.

1. git 2.36 이상, [Node.js](https://nodejs.org) 22.18 이상, [gh](https://cli.github.com), [Rust](https://rustup.rs), 쓰는 LLM 서비스의 CLI, [Paseo](https://paseo.sh) 를 설치하고 LLM 서비스와 Paseo 를 한 번 켜 로그인합니다.
2. 프로필에 적힌 GitHub 계정마다 로그인합니다. 「Authenticate Git with your GitHub credentials?」에는 **No** 를 고릅니다. git 이 쓸 계정은 `bootstrap` 이 레포마다 정합니다.

   ```bash
   gh auth login --hostname github.com --git-protocol https --web
   ```

### Windows

WSL 없이 Windows(x64)에 바로 설치합니다. ARM64 는 대상이 아닙니다. 설치를 마친 뒤 [Windows 확인 목록](windows-check.md)을 따라 봅니다.

| 준비물 | 이유와 주의 |
|---|---|
| [Git for Windows](https://git-scm.com/download/win) | 훅과 셸 스크립트를 함께 설치되는 Git Bash 로 돌립니다 |
| [Node.js](https://nodejs.org) 22.18 이상 | 설치 명령, 스크립트, 플러그인 빌드 |
| [Python 3](https://www.python.org/downloads/windows) | 훅과 스크립트. `python3` 이라는 이름이 없으면 `apply` 가 만듭니다 |
| [Rust](https://rustup.rs) 와 Visual Studio C++ Build Tools | `rustup` 설치 프로그램이 Build Tools 를 묻습니다. 없으면 훅과 `gh` 래퍼 빌드가 `link.exe` 를 찾지 못해 멈춥니다 |
| 사용자 범위로 설치한 gh | 아래 설명 |
| [Claude Code](https://code.claude.com/docs/en/setup) | 설치한 뒤 한 번 켜 로그인합니다 |
| [Paseo](https://paseo.sh/download) 데스크톱 앱 | 설치할 때 **현재 사용자용**을 고릅니다(모든 사용자용은 자동 업데이트가 올리지 않습니다). 켜서 로그인하고, 설정의 「통합」에서 「명령줄」(Paseo CLI)을 설치합니다. CLI 는 `%USERPROFILE%\.local\bin\paseo.cmd` 에 생기며 플러그인 등록에 씁니다 |
| [agent-browser](https://github.com/vercel-labs/agent-browser) | 같이 보는 브라우저 탭과 화면 확인 스크립트. `npm install -g agent-browser` 뒤 `agent-browser install` |

`jq` 는 필요 없습니다. Docker 는 쓸 때만 설치합니다.

Windows 는 시스템 `PATH` 를 사용자 `PATH` 보다 먼저 봅니다. gh 를 MSI 로 설치하면 시스템 `PATH` 에 들어가 cmd 와 PowerShell 에서 `gh` 래퍼보다 먼저 잡히고, 레포와 다른 계정으로 부를 수 있습니다. 그래서 PowerShell 에서 사용자 범위로 설치합니다.

```powershell
winget install --id GitHub.cli --scope user
```

MSI 로 이미 설치했으면 `winget uninstall --id GitHub.cli` 로 지우고 다시 설치합니다. `bootstrap` 이 마지막에 어느 gh 가 잡히는지 보고, 래퍼가 아니면 「남은 일」에 적습니다.

환경 변수 `HOME` 을 직접 만들어 두었고 사용자 폴더와 다르면 `bootstrap` 이 멈춥니다. 지운 뒤 새 터미널에서 돌립니다.

## 2. 설치

도구를 설치한 뒤 새 터미널을 열고, Paseo 앱을 켠 채로 돌립니다. Windows 에서는 `gh auth login` 은 **PowerShell** 에서(Git Bash 의 기본 창에서는 gh 가 묻는 질문에 답하지 못할 수 있습니다), 아래 명령은 **Git Bash** 에서 돌립니다(PowerShell 은 `~` 를 그대로 넘깁니다). `bootstrap` 이 다시 로그인하라고 알릴 때도 PowerShell 에서 합니다.

```bash
git clone https://github.com/<소유자>/agent-core.git ~/repos/agent-core
node ~/repos/agent-core/bin/agent-core.mjs bootstrap --profile <소유자>/<프로필 레포>
```

- 프로필은 core 옆 폴더에 받습니다. 이미 받아 둔 폴더를 적어도 됩니다. 레포 소유자가 조직이면 `--login <계정>` 으로 받을 계정을 줍니다.
- core 와 프로필 폴더의 자리를 정한 뒤 돌립니다. 옮기면 `bootstrap` 을 다시 돌립니다.
- `~/.claude` 에 직접 만든 지침이나 설정이 이미 있으면 덮지 않고 멈춥니다. 필요한 내용을 프로필로 옮긴 뒤 `--backup <새 폴더>` 를 붙이면 사본을 남기고 덮습니다. 설치한 뒤에 멈췄으면 `--backup` 을 빼고 다시 돌립니다. 처음 만든 사본이 되돌릴 사본입니다.

| 만드는 것 | 내용 |
|---|---|
| `~/.config/agent-core/config.json` | 이 기기에 있는 프로필 목록 |
| `~/.config/git/agent-core/` 와 `~/.gitconfig` 끝의 `include` 한 줄 | 레포 소유자마다 작성자와 push 계정. 토큰은 쓸 때마다 `gh` 에서 받습니다 |
| 프로필·core 레포의 `core.hooksPath` | 커밋·푸시 때 계정과 금지어 검사 |
| `~/.claude`, `~/.local/share/agent-core` | `apply` 의 결과 |
| (Windows) 사용자 환경 변수 `Path` 의 맨 앞 | cmd·PowerShell 과 새로 뜨는 프로그램이 `gh` 래퍼와 `python3` 을 찾음. Paseo 는 다시 켜야 받습니다 |
| 셸 설정(`.zprofile`·`.zshrc`, bash 면 `.bash_profile` 이나 `.profile` 과 `.bashrc`, Windows 면 Git Bash 의 같은 파일)의 `agent-core` 구간 | `gh` 래퍼를 `PATH` 맨 앞에 둠 |
| Paseo 플러그인 등록 | 데몬이 떠 있을 때만. 같은 이름이 다른 폴더로 등록돼 있으면 그대로 둡니다 |

git 의 기본 작성자(`user.name`·`user.email`)는 정하지 않습니다. 프로필의 `accounts` 에 없는 소유자의 레포에서는 git 이 작성자를 물어 계정이 섞이지 않습니다. 새 레포는 remote 를 먼저 달고 커밋합니다.

### Windows 에서 설치한 뒤

1. Paseo 를 완전히 종료했다가 다시 켭니다. 그래야 바뀐 `PATH` 를 받습니다.
2. 같이 보는 브라우저 탭을 쓰려면 예약 작업 `paseo-debug-guard` 를 등록하고 Paseo 를 다시 켭니다. 앱이 늘 디버깅 포트를 열고 뜨게 합니다. 등록하지 않으면 아래를 한 번 돌립니다. 포트가 열린 동안에는 이 컴퓨터의 다른 프로그램이 Paseo 앱을 조작할 수 있습니다.

   ```powershell
   setx PASEO_ELECTRON_FLAGS "--remote-debugging-port=9333 --remote-allow-origins=paseo://app"
   ```

3. 예약 작업은 `apply` 만으로 돌지 않습니다. 쓸 것만 [README 「예약 작업」](../README.md#예약-작업)의 `schtasks` 명령으로 등록합니다.

## 3. 확인

```bash
gh repo view --json nameWithOwner                 # 새 셸, 프로필 폴더에서. 맞는 계정이면 보입니다
git -C ~/repos/<프로필 레포> config user.email    # 그 프로필 계정의 이메일
paseo plugin ls                                   # 모두 running
```

모두 `disabled` 면 Paseo 의 플러그인 전체 스위치가 꺼진 것입니다(처음 설치한 Paseo 의 기본값). `paseo daemon config set pluginsEnabled true` 로 켭니다.

Windows 는 PowerShell 에서도 `(Get-Command gh).Source` 가 `…\.local\share\agent-core\bin\gh.exe` 인지 봅니다.

- LLM 서비스의 새 세션을 열어 지침과 스킬이 보이는지 봅니다.
- 예약 작업은 등록하지 않습니다. 쓸 것만 [README 「예약 작업」](../README.md#예약-작업)대로 등록합니다.
- 다른 기기에서 이 컴퓨터로 접속하면 `~/.config/agent-core/config.json` 의 `paseo.settings` 에 이 기기의 주소를 적습니다([paseo/README.md](../paseo/README.md) 「데이터와 설정」).

설치를 먼저 시험하려면 `--home <빈 폴더>` 를 붙입니다. git·gh·셸 설정과 플러그인 등록까지 모두 그 폴더를 홈으로 봅니다. 프로필 레포도 그 안의 `repos/` 에 받고, 폴더 밖 레포의 git 설정은 바꾸지 않습니다. Windows 의 사용자 `Path` 도 바꾸지 않습니다.

## 4. 컴퓨터 유즈 (선택, macOS)

[LCU](https://github.com/amontlabs/lcu) 는 ChatGPT 데스크톱 앱에 든 컴퓨터 유즈 런타임을 Claude Code 에서 쓰게 하는 오픈소스입니다. OpenAI 가 만든 것이 아닙니다. 등록에 기기마다 다른 절대 경로가 들어가고 업데이트도 LCU 가 관리하므로 `apply` 로 설치하지 않습니다.

| 운영체제 | 상태 |
|---|---|
| macOS (Apple Silicon) | 아래대로 설치합니다 |
| Windows | LCU 가 정식으로 지원하면 추가합니다. 0.18.1 은 후보 단계이고 릴리스에 설치 파일이 없습니다 |

1. [ChatGPT 데스크톱 앱](https://chatgpt.com/download/)을 `/Applications` 에 설치합니다. 로그인하지 않아도 됩니다.
2. [최신 릴리스](https://github.com/amontlabs/lcu/releases/latest)의 `darwin-arm64.tar.gz` 와 `.sha256` 을 빈 폴더에 받아 설치합니다. `~/.claude/settings.json` 에 훅과 차단 규칙, `~/.claude.json` 에 MCP 서버, `~/.claude/skills` 에 `lcu-approve` 가 더해집니다. `apply` 는 `settings.json` 에 더해진 항목을 지우지 않습니다.

   ```bash
   shasum -a 256 -c lcu-*-darwin-arm64.tar.gz.sha256   # OK 가 나와야 합니다
   tar -xzf lcu-*-darwin-arm64.tar.gz
   cd lcu-*-darwin-arm64/
   ./scripts/install.sh --agent claude-code --no-chrome --no-audio --yes
   ```

3. 조작할 앱을 하나씩 허용합니다. Paseo 는 LCU 의 허용 창을 띄우지 못하고 바로 거절하므로(Paseo 0.23.2) 미리 해 둡니다. Touch ID 나 비밀번호로 승인하고, 취소할 때까지 이 기기의 모든 LCU 세션에 적용됩니다.

   ```bash
   ~/.local/share/lcu/current/bin/lcu apps allow TextEdit
   ~/.local/share/lcu/current/bin/lcu apps                  # 허용한 앱
   ~/.local/share/lcu/current/bin/lcu apps revoke TextEdit  # 취소
   ```

4. 새 세션에서 LCU 로 TextEdit 빈 문서의 스크린샷을 찍게 합니다. 처음에는 macOS 권한이 없어 멈춥니다. 시스템 설정의 「개인정보 보호 및 보안」에서 **서로 다른 앱**에 켭니다.

   | 권한 | 켤 앱 |
   |---|---|
   | 손쉬운 사용 | ChatGPT Computer Use |
   | 화면 및 시스템 오디오 녹음 | ChatGPT (본체) |

   켠 뒤에도 `Computer Use permissions are not granted` 가 나오면 `pkill -x SkyComputerUseService` 로 서비스를 끄고 다시 부릅니다. 다음 호출 때 새로 뜹니다.

- 화면을 읽으면 그 창에 보이는 것이 모델로 갑니다. 「열기」 창이면 파일 이름도 들어갑니다. 필요한 앱만 허용합니다.
- ChatGPT 앱이 업데이트되면 깨질 수 있습니다. `~/.local/share/lcu/current/bin/lcu doctor` 로 보고, 같은 경로의 `lcu update` 로 올립니다.
- 지울 때는 [LCU 의 제거 절차](https://github.com/amontlabs/lcu/blob/main/docs/INSTALLATION.md#uninstall)를 따릅니다.
