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

WSL 없이 Windows 에 바로 설치합니다. 위의 것에 더해 아래가 필요합니다.

| 준비물 | 이유 |
|---|---|
| [Git for Windows](https://git-scm.com/download/win) | 훅과 셸 스크립트를 함께 설치되는 Git Bash 로 돌립니다 |
| [Python 3](https://www.python.org/downloads/windows) | 훅과 스크립트. `python3` 이라는 이름이 없으면 `apply` 가 만듭니다 |
| Rust 의 Visual Studio C++ Build Tools | `rustup` 설치 프로그램이 묻습니다. 없으면 훅과 `gh` 래퍼 빌드가 `link.exe` 를 찾지 못해 멈춥니다 |
| 사용자 범위로 설치한 gh | 아래 설명 |

Windows 는 시스템 `PATH` 를 사용자 `PATH` 보다 먼저 봅니다. gh 를 MSI 로 설치하면 시스템 `PATH` 에 들어가 cmd 와 PowerShell 에서 `gh` 래퍼보다 먼저 잡히고, 레포와 다른 계정으로 부를 수 있습니다. 그래서 사용자 범위로 설치합니다.

```powershell
winget install --id GitHub.cli --scope user
```

MSI 로 이미 설치했으면 `winget uninstall --id GitHub.cli` 로 지우고 다시 설치합니다. `bootstrap` 이 마지막에 어느 gh 가 잡히는지 보고, 래퍼가 아니면 「남은 일」에 적습니다.

## 2. 설치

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

## 3. 확인

```bash
gh repo view --json nameWithOwner                 # 새 셸, 프로필 폴더에서. 맞는 계정이면 보입니다
git -C ~/repos/<프로필 레포> config user.email    # 그 프로필 계정의 이메일
paseo plugin ls                                   # 모두 running
```

- LLM 서비스의 새 세션을 열어 지침과 스킬이 보이는지 봅니다.
- 예약 작업은 등록하지 않습니다. 쓸 것만 [README 「예약 작업」](../README.md#예약-작업)대로 등록합니다.
- 다른 기기에서 이 컴퓨터로 접속하면 `~/.config/agent-core/config.json` 의 `paseo.settings` 에 이 기기의 주소를 적습니다([paseo/README.md](../paseo/README.md) 「데이터와 설정」).

설치를 먼저 시험하려면 `--home <빈 폴더>` 를 붙입니다. git·gh·셸 설정과 플러그인 등록까지 모두 그 폴더를 홈으로 봅니다. 프로필 레포도 그 안의 `repos/` 에 받고, 폴더 밖 레포의 git 설정은 바꾸지 않습니다. Windows 의 사용자 `Path` 도 바꾸지 않습니다.
