# agent-core

코딩 에이전트 환경(지침·스킬·서브에이전트·스크립트·[Paseo](https://paseo.sh) 플러그인)의 공용 원본입니다.
회사·개인처럼 쓰는 곳에 따라 다른 것은 별도 프로필 레포에 두고, 설치할 때 둘을 합칩니다.

| 위치 | 두는 것 |
|---|---|
| `agent/` | 어느 LLM 서비스에나 쓰는 지침·스킬·서브에이전트·스크립트 |
| `adapters/<서비스>/` | 공통 원본을 그 서비스의 파일로 바꾸는 변환기. 지금은 `claude` 만 있습니다 |
| `paseo/` | Paseo 플러그인(옮기는 중) |
| `examples/profile/` | 프로필 예시. CI 가 이것만으로 설치되는지 확인합니다 |

## 프로필

| 파일 | 뜻 |
|---|---|
| `profile.json` | `core` 는 쓸 버전(커밋·태그), `models` 는 역할(`main`·`small`·`review`)별 실제 모델, `overrides` 는 core 파일을 일부러 바꾸는 경로 |
| `forbidden.txt` | core 에 들어가면 안 되는 단어. 한 줄에 정규식 하나 |
| `instructions/` `skills/` `agents/` `scripts/` | core 뒤에 붙거나 더해지는 것 |
| `providers/claude/settings.json` | core 설정에 합칠 값 |

```bash
node bin/agent-core.mjs plan --profile ../my-profile
```

`apply` 는 자신이 만든 파일만 바꾸고 지웁니다. 직접 고친 파일이나 원래 있던 파일이 있으면 아무것도 쓰지 않고 멈춥니다.

## core 를 고칠 때

처음 한 번 `git config core.hooksPath .githooks` 로 훅을 켜고, `~/.config/agent-core/config.json` 에 `{"profiles": ["<프로필 폴더>"]}` 를 적습니다.
커밋과 푸시 때 그 프로필들의 금지어와 공통 규칙(절대 경로·이메일·토큰)을 검사하고, 푸시할 때는 지나간 커밋까지 봅니다.
