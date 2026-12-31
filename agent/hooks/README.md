# 훅

에이전트가 도구를 부르기 전, 사용자 입력을 받을 때, 턴을 끝낼 때, 세션을 시작할 때 끼어드는 판정입니다.
판정(`agent/hooks`)은 공통 사건 `Event` 를 받아 `Verdict` 를 돌려주는 Rust 라이브러리이고, 서비스의 입력·출력 형식과 도구 이름(`Host`)은 `adapters/<서비스>/hooks` 가 바꿉니다.

## 하는 일

| 사건 | 훅 |
|---|---|
| 도구 실행 전(`before_tool.rs`) | weekly-budget(평일 주간 사용량 98%에서 멈춤), secret-guard(`.env`·AWS 자격증명·개인키 내용을 화면에 내는 호출), dispatch-guard(분배 세션의 편집·화면 검증), paseo-src-redirect, git-guard(force push·`--no-verify`·경로 없는 커밋 등), worktree-guard(`~/repos` 원본 체크아웃 편집), send-target-guard(받을 수 없는 세션), worktree-label(라벨 없이 워크트리 만들기), browser-guard, drawn-question, look-question, wait-guard, verify-guard, ab-reopen, ab-settle. memory-ref 와 routine-asked 는 기록만 합니다 |
| 사용자 입력(`prompt.rs`) | weekly-budget, 답변 문체 안내, tool-hints(입력에 단서가 있으면 Paseo 도구를 알림), child-inbox(하위 세션에 직접 보낸 입력) |
| 턴 끝(`turn_end.rs`) | ask-guard(결정·제안·남은 일을 글로만 남김), korean-guard, autofix-guard(PR 을 열고 구독하지 않음) |
| 세션 시작(`session_start.rs`) | 작업 세션·분배 세션 정책(`policy/`) |

규칙마다의 범위와 까닭은 각 함수 위 주석에 있습니다. 도구 실행 전에는 첫 거부 하나만 내고, 턴 끝에는 막는 이유를 이어 붙입니다.

## Windows

Git Bash 로 돌립니다. 경로는 판정하기 전에 `C:/a/b` 한 모양으로 바꿔(`src/winpath.rs`) `C:\a\b`, `/c/a/b`, 대소문자가 다른 것을 같은 파일로 봅니다. 경로를 견주는 코드는 `/` 로 직접 자르지 않고 `util.rs` 의 `resolve`·`strip_dir`·`same_name`·`path_regex` 를 씁니다.

## 프로필 설정

레포 이름·이슈 규칙처럼 쓰는 곳마다 다른 값은 `profile.json` 의 `hooks` 로 받습니다. 없으면 그 규칙만 빠지고, secret-guard 를 비롯한 나머지는 그대로 동작합니다.

| 이름 | 뜻 |
|---|---|
| `sharedTrees` | 여러 세션이 한 작업 트리를 같이 쓰는 폴더. 경로 없는 `git commit` 을 막습니다. 서비스 설정 폴더(`~/.claude`)는 늘 듭니다 |
| `editInPlace` | 원본 체크아웃에서 바로 고쳐도 되는 레포(`~/repos` 아래 이름) |
| `routineLabels` | 이 라벨이 있으면 루틴 세션으로 봅니다. `paseo.schedule-id` 는 늘 듭니다 |
| `componentNames` | 디자인 시스템 컴포넌트 이름의 정규식 |
| `worktreeLabels` | `[{ repos, label, reason }]`. 이름이 `repos` 정규식에 맞는 레포에 `label` 없는 Paseo 최상위 세션이 워크트리를 만들면 `reason` 으로 막습니다. `{repo}`·`{agent}` 를 채웁니다 |
| `hints` | `[{ name, pattern, tools }]`. 입력이 `pattern` 에 맞으면 Paseo 도구 `tools` 를 알립니다. `name` 이 core 의 것과 같으면 바꿉니다 |

정규식은 Rust `regex` 문법입니다. `apply` 가 모르는 이름과 틀린 정규식을 잡아 실패합니다. 예시는 `examples/profile/profile.json` 입니다.

## 실패해도 세션을 막지 않습니다

훅이 panic 하면 그 훅만, 제한 시간을 넘기면 전체를 통과시킵니다. 바이너리가 없거나 감싼 스크립트가 실패해도 통과시킵니다.
어느 경우든 서비스 설정 폴더의 `state/hook-failures.jsonl` 에 남습니다.

## 빌드와 확인

`apply` 가 소스를 `~/.claude/hooks/src` 에 두고 그 자리에서 빌드하므로 [Rust](https://rustup.rs) 가 있어야 합니다. 소스가 바뀌었을 때만 다시 빌드합니다.

```bash
npm run test:hooks
# 고치기 전 바이너리와 같은 판정을 내는지. --transcripts 에 세션 기록 폴더를 주면 실제 입력으로도 견줍니다.
node test/hooks/compare.mjs --old <전 바이너리> --new target/release/claude-hooks --profile <프로필>
```
