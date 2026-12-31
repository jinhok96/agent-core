---
name: dispatch
description: 이 세션을 분배 세션으로 지정하고, 큰 계획을 PR 단위 작업 세션으로 나눠 띄우고 머지까지 관리한다. 분배 세션은 계획·브리프·머지 판단만 하고 직접 작업하지 않는다(편집·화면 검증은 dispatch-guard 훅이 막는다). "/dispatch <계획 이름>" 으로 시작·재개, "/dispatch off" 로 해제. 모델은 사용자가 분배 세션 전환을 승인했을 때만 부른다(인자는 계획 이름). 승인 없이, 또는 분배 세션이 띄운 작업 세션에서는 부르지 않는다.
argument-hint: <계획 이름> | off
---

# /dispatch — 분배 세션

큰 계획 하나를 PR 단위 작업 세션으로 나눠 띄우고, 보고를 받아 머지한다. 이 세션은 분배만 한다.
SessionStart 훅이 넣은 작업 세션 정책 대신 이 문서를 따른다.

같은 폴더에 `profile.md` 가 있으면 이어서 읽는다. 프로필이 이 스킬에 더한 규칙이고, 이 문서와 다르면 그쪽이 우선한다.

모델은 역할로 적는다. `main` 은 설계·구현, `mid` 는 규칙이 정해진 일, `small` 은 짧은 판정이다. 역할마다 실제 모델 이름은 `profile.md` 「모델」 표에 있다. 표가 없으면 `mcp__paseo__list_models` 로 보고 사용자에게 묻는다.

## 0. 시작·해제

인자가 `off` 면 표식을 지우고 한 줄로 보고한 뒤 끝낸다.

```bash
rm -f ~/.claude/state/dispatch/"${CLAUDE_CODE_SESSION_ID:?}"
```

그 밖에는 표식을 남긴다. 이후 이 세션과 서브에이전트의 편집·브라우저를 dispatch-guard 훅이 막고,
압축·재개 때 SessionStart 훅이 분배 정책을 다시 넣는다.

```bash
mkdir -p ~/.claude/state/dispatch ~/.claude/dispatch && touch ~/.claude/state/dispatch/"${CLAUDE_CODE_SESSION_ID:?}" && echo "effort=$CLAUDE_EFFORT"
```

- effort 가 `high`·`xhigh`·`max` 가 아니면 사용자에게 `/effort high` 로 올리라고 알린다(메인 세션 기본값은 medium). `start_session` 은 작업 세션 effort 를 이 세션 이하로만,
  모델을 같은 계열 이하로만 줄 수 있다. 분배 세션이 medium 이면 모든 작업 세션이 medium 에 묶인다.
  그래서 데스크톱 앱 분배 세션은 끝까지 `main` high 이상으로 둔다. paseo 분배 세션은 상한이 없어 계획 승인 뒤 `mid` 로 내린다(10절).
- 계획 파일은 `~/.claude/dispatch/<계획 이름>.md` 다. 있으면 읽고 「PR」 표의 상태부터 이어 간다.
  없으면 사용자와 목표·범위를 정하고 2절 형식으로 새로 쓴다.
- `$CLAUDE_CODE_SESSION_ID` 는 CLI 세션 id 이고 앱 세션 id(`local_…`)가 아니다. 이것을 `local_` 에 붙여 브리프·계획에 적으면
  하위 세션의 메시지가 "session not found" 로 실패한다. 앱 세션 id 는 하위 세션이 `session_id: "parent"` 로 보낸
  메시지의 전달 결과에 나온다. 모르면 계획 파일 「분배 세션」을 비워 두고, 하위 세션은 항상 `session_id: "parent"` 로 보낸다.

## 1. 하는 일과 하지 않는 일

하는 일:
- 계획 파일·메모리 편집
- 분해·브리프 작성, 하위 세션 시작(`start_session`)·후속 지시(`SendMessage`)
- PR 상태 확인(`gh pr view`·`gh run list`), 머지 게이트(7절), 머지
- 사용자와 범위·우선순위 결정

하지 않는 일:
- 코드·문서 편집, 머지 충돌 해결: 그 PR 의 작업 세션에 돌려보낸다. 그 세션이 끝났으면 같은 브랜치(`source_branch`)로 새 작업 세션을 띄운다.
- 화면 검증, 검증 명령(check-types·lint·build): 작업 세션이 한다. 분배 세션은 PR 「검증」 절을 읽기만 한다.
- 넓은 탐색: 분해에 코드 구조가 필요하면 code-locator 에 맡겨 파일 목록만 받는다.

계획 파일·메모리·compact 메모(`~/.claude/state/compact/*.notes.md`)·스크래치패드 밖 Edit·Write 와 브라우저 도구는 훅이 거부한다(서브에이전트 포함).
Bash 로 파일을 쓰는 것(`sed -i`, `>`)은 훅이 못 막지만 같은 금지다.

## 2. 계획 파일 형식

```markdown
# <계획 이름>

목표: <한두 문장>
레포·base: <레포 절대경로> · main (9절 흐름이 있으면 그 브랜치와 PR)
분배 세션: local_<앱 세션 id — 0절, 모르면 비움>

## 결정
- <날짜> <사용자 결정> — 작업 세션은 재논의하지 않는다

## PR
| ID | 제목 | 담당 파일·폴더 | 의존 | 모델·effort | 세션 | PR | head | 상태 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | <PR 제목 초안> | `packages/x/src/ui/**` | — | main high | local_… | #… | abc1234 | 대기 |

## P1 <제목>
범위: <할 일>
완료 기준: <확인할 동작·화면·쓰기>
주의: <하지 말 것>

## 기록
- <날짜 시각> P1 머지(#123, head abc1234)
```

- 상태 값은 `대기`·`진행`·`검토`·`수정`·`머지`·`보류` 중 하나다.
- 작업 세션은 「결정」과 자기 「P<n>」 절만 읽는다. 그 절만 읽어도 일할 수 있게 쓴다.
- 예상 시간을 쓸 때는 에이전트 작업 시간과 사람이 하는 시간(리뷰·승인·배포 대기)을 나눠 적는다. 근거가 없으면 쓰지 않는다.
- 상태를 바꿀 때마다 표를 고친다. 압축·세션 교체 뒤에는 이 파일만으로 이어 간다.

## 3. 분해 규칙

1. PR 하나는 작업 세션 하나가 끝낼 크기로 나눈다. PR 하나 크기의 작업 세션은 1M 창의 절반 안팎에서 끝나고,
   압축은 한 세션에 여러 일을 쌓을 때 난다.
2. 동시에 도는 PR 끼리는 같은 파일을 건드리지 않는다. 「담당 파일·폴더」가 겹치면 순서를 정한다.
   공용 파일(패키지 `exports`·설정·lockfile·라우트 상수)은 한 PR 에만 둔다.
3. 앞 PR 에 의존하는 PR 은 앞 PR 이 머지된 뒤 띄운다. 기다릴 수 없을 때만 앞 PR 브랜치에서 딴다(`source_branch`).
   이 경우 앞 PR 이 바뀌면 뒤 PR 도 다시 병합해야 한다.
4. 패턴을 정하는 파일럿 PR 을 먼저 머지하고, 그 패턴을 따르는 PR 은 그 뒤에 병렬로 띄운다(6번의 3개 제한 안에서).
5. 사용자 결정이 필요한 항목은 띄우기 전에 AskUserQuestion 으로 묻고 「결정」에 적는다.
   작업 중에 생긴 제품 결정은 작업 세션이 사용자에게 직접 묻는다.
6. **동시에 도는 작업 세션은 최대 3개다.** 더 띄우면 dev 서버·build·헤드리스 Chrome 이
   겹쳐 컴퓨터가 멈춘다(사용자 결정). 나머지 PR 은 표에 `대기` 로 두고, 한 세션이 끝나면
   (보고 수신) 하나씩 띄운다. 이미 띄웠다가 멈춘 세션은 새로 띄우지 않고 `SendMessage` 로 재개를 지시한다.
   재개는 그 세션의 PR 이 아직 끝나지 않았을 때만이다. 새 일(새 ID·조사·다른 PR)은 놀고 있는 세션이 있어도 새 세션에 맡긴다.
   머지된 PR 의 세션은 디스크 정리가 워크트리를 지워 메시지를 받지 못한다(send-target-guard 훅이 막는다).

## 4. 모델·effort

| PR 성격 | 모델·effort | 예 |
| --- | --- | --- |
| 설계 판단이 남은 PR, 패턴을 정하는 파일럿 | main high | 공용 패키지 첫 훅, 디자인 시스템 테마 base |
| 파일럿 패턴을 따르는 PR | main medium (시험 중) | 앱 하나의 도메인 이관 |
| 규칙이 정해진 기계적 PR | mid medium | 정리 단계, 리네임, 문서 |

- main medium 은 시험 등급이다(사용자 결정). effort 를 내리면 출력뿐 아니라 도구 호출 수도 줄어
  작업 세션 비용의 대부분인 캐시 읽기까지 줄 수 있다. 파일럿과 같은 계획의 main high PR 과 비용(`token-audit.py --branch`)·재작업을 비교해
  재작업이 늘면 main high 로 되돌린다.
- (데스크톱 앱) `model` 은 비우면 이 세션 모델을 물려받는다. paseo 는 10절대로 `provider` 를 항상 적는다.
  데스크톱 앱에서 처음 띄운 `mid` 세션은 창 크기를 확인하고, 200K 면 작업 세션 하나를 담지 못하므로 1M 창 모델로 다시 띄운다.
- main medium·mid 로 띄운 PR 이 같은 문제로 두 번 막히면 그 세션의 effort 를 올리지 않는다(대화 전체의 캐시를 다시 쓴다).
  그 세션을 멈추고, 같은 브랜치(`source_branch`)로 main high 새 세션을 띄워 실패 내용과 확인 명령을 넘긴다.
- effort 를 내린 PR 에서 재작업(Auto-fix 회차, 리뷰 뒤 수정 커밋)이 늘면 그 성격의 등급을 올리고 이 표를 고친다.

## 5. 띄우기

0. 진행 중인 작업 세션을 센다(계획 표의 `진행`·`수정`, `list_sessions {"linked": true}` 의 working). 3개면 띄우지 않고
   표에 `대기` 로 둔다(3절 6번). `수정` 으로 되돌린 세션도 다시 돌기 시작하면 1개로 센다.
1. 레포의 로컬 main 을 맞춘다. 새 세션 워크트리는 로컬 `main` 에서 잘린다.
   - main 이 체크아웃돼 있지 않은 레포(본 체크아웃이 `dev` 등): `git -C <레포> fetch origin main:main`
   - main 이 체크아웃된 레포: `git -C <레포> pull --ff-only origin main`
2. `start_session` 을 부른다.
   - `initiation`: 사용자가 계획을 승인했으면 `"user_asked"`, 승인 전 제안이면 `"own_initiative"`
   - `context` `"fresh"`, `use_worktree` true, `source_branch` `"main"`(3절 3번이면 앞 PR 브랜치)
   - 다른 레포면 `cwd`, 이름은 `name`(PR ID 를 넣는다, 예 `p3-article-list`)
   - `effort`·`model` 은 4절 표대로
   - `background`: 계획 목표와 「결정」 요약, 이 PR 이 전체에서 맡는 몫
   - `prompt`: 6절 브리프
3. 계획 파일 표에 세션 id 와 상태 `진행` 을 적는다.

## 6. 브리프 틀

```markdown
이 세션은 분배 세션 [<계획 이름>](#local_<분배 세션 앱 id>) 이 띄운 작업 세션이다.
분배 세션에 보내는 메시지는 모두 `mcp__ccd_session_mgmt__send_message` 에 `session_id: "parent"` 로 보낸다(id 로 보내지 않는다).

계획: `~/.claude/dispatch/<계획 이름>.md` 의 「결정」과 「<ID> <제목>」 절을 먼저 읽는다.
담당: <파일·폴더>. 동시에 도는 다른 PR 의 담당(<파일·폴더>)은 건드리지 않는다.
PR base: <PR base>(레포 지침대로 분배 세션이 정해 넣는다. 기본 main).

시작 전: `git fetch origin && git merge --ff-only origin/main` 으로 최신 main 에서 시작한다.

할 일:
1. <범위 — 계획 절과 같게>

완료 기준: `~/.claude/skills/dispatch/brief-rules.md` 를 먼저 Read 하고 따른다(검증·독립 리뷰·PR·후속·제품 결정·부하·미리 반영).

보고:
1. PR 을 열었을 때와 PR head 를 바꾸는 푸시를 했을 때마다, 그 자리에서 아래 형식의 보고를 `session_id: "parent"` 메시지로 보낸다.
   CI 결과를 기다리지 않는다(CI 대기는 분배 세션이 한다). 막혔을 때도 같은 방법으로 보낸다.
   턴 종료 알림은 다른 작업 세션이 도는 동안 분배 세션에 전달되지 않아 PR 이 몇십 분씩 방치된다.
   마지막 메시지 첫 줄에도 같은 줄을 쓴다. 자세한 내용은 PR 본문에 둔다.
   - 끝남: `<ID> PR #<번호> · head <sha 7자> · 검증 <통과 | 실패: 한 줄> · 후속 <없음 | N건: 한 줄>`
   - 막힘: `<ID> 막힘 · <이유 한 줄>`
2. 분배 세션에 보내는 메시지는 1번의 보고(끝남·막힘)와 brief-rules.md 의 미리보기 한 줄뿐이다. 진행 상황이나 사용자 결정을 알리는 중간 메시지는 보내지 않는다.
   사용자가 이 세션에 직접 보낸 말과 질문의 답은 플러그인이 분배 세션에 옮긴다. 보고 없이 턴이 끝나도 플러그인이 마지막 메시지를 알린다.
   분배 세션이 보낸 메시지에 할 일이 없으면(확인·안내) 답장하지 않고 한 줄로 턴을 끝낸다.
```

## 7. 보고를 받으면 — 머지 게이트

`<ID> 미리보기 · …` 메시지는 보고가 아니다. 계획 표·「기록」을 고치지 않고, 사용자에게 「미리보기 서버 주소 + 경로에서 지금 볼 수 있다(검증 중)」를 한 줄로 알리고 턴을 끝낸다.
작업 세션의 미리 반영·서버 기동·푸시 뒤 반영·정리는 preview-sync 훅(`~/.claude/scripts/preview-sync-hook.py`)이 전부 자동으로 한다. 분배 세션 워크트리(메인 체크아웃이면 `<레포>/.claude/worktrees/dispatch-<계획>`)에 얹고, 바뀐 앱의 `paseo.json` 서버를 띄워 주소를 알림으로 보낸다. 브리프·계획에 따로 쓰지 않는다.

1. 보고 첫 줄의 PR 번호·head 를 계획 파일에 적고 상태를 `검토` 로 바꾼다.
2. 확인한다.
   ```bash
   gh pr view <번호> --json headRefOid,mergeable,mergeStateStatus,statusCheckRollup,body
   ```
   - `headRefOid` 가 보고한 head 와 같다.
   - `mergeable` 이 `MERGEABLE` 이고 필수 체크가 통과했다.
   - 본문 「검증」 절의 "못 한 것"이 환경상 불가 항목뿐이다. 화면 비교를 못 했거나 실제 동작이 다르면 머지하지 않는다.
   - 필수 체크가 아직 도는 중(PENDING·IN_PROGRESS·QUEUED)이고 나머지가 맞으면 어긋난 것이 아니다. 백그라운드로 CI 를 기다리고 턴을 끝낸다.
     ```bash
     gh pr checks <번호> --watch --fail-fast >/dev/null; gh pr view <번호> --json headRefOid,mergeable,mergeStateStatus,statusCheckRollup
     ```
     Bash `run_in_background: true` 로 돌린다. 끝나면 다른 작업 세션이 돌고 있어도 이 세션이 깨어난다. 깨어나면 2번을 다시 보고 통과면 4번으로 간다.
     CI 실패는 작업 세션의 Auto-fix 가 고치므로 표만 `수정` 으로 바꾸고, 새 head 보고가 오면 다시 2번부터 본다.
   - 턴을 끝내기 전에 표의 `검토` PR 마다 CI 대기 작업이 걸려 있는지 확인한다. 걸려 있지 않은 `검토` PR 을 두고 턴을 끝내지 않는다.
3. 하나라도 어긋나면 그 작업 세션에 `SendMessage` 로 어긋난 점을 보내고 상태를 `수정` 으로 바꾼다. 직접 고치지 않는다.
4. 통과하면 머지한다. 머지 방식은 레포 지침(`CLAUDE.md`·`CLAUDE.local.md`)과 관례를 따른다. 아래는 머지 커밋 예다.
   ```bash
   gh pr merge <번호> --merge --match-head-commit <head>
   ```
   머지 뒤 base 브랜치 CI 를 확인한다(`gh run list --branch <PR base> --limit 3`). 운영 배포 워크플로는 돌리지 않는다.
   레포 릴리스 절차에서 머지 뒤 남은 일이 태그·Release 뿐이면(파일을 고치지 않음) 작업 세션에 보내지 않고 이 세션이 `gh release create` 로 직접 낸다.
   작업 세션에 맡기면 릴리스마다 지시·보고가 한 번 더 오간다.
5. 상태를 `머지` 로 바꾸고 「기록」에 남긴다. 이 머지를 기다리던 PR 이 있으면 5절대로 띄운다.
   그 작업 세션은 `session_archive` 로 바로 보관한다(사용자 요청). 조사처럼 PR 이 없는 일은 보고를 받아 끝났을 때, `보류` 는 보류할 때 보관한다.
   후속 일은 보관한 세션을 살리지 않고 새 세션에 맡긴다(3절 6번). 놓친 세션은 dispatch-board 플러그인이 표 상태가 `머지`·`보류` 등이거나
   PR 이 모두 머지·닫힘이고 30분 쉬면, 그 밖의 세션은 열린 PR 없이 6시간 쉬면 보관한다.
   보고를 받아 세션 하나가 끝났으면(머지 여부와 별개로) `대기` PR 을 하나 띄우거나 재개한다(3절 6번, 동시 3개).
6. 보고에 후속 요청이 있으면 계획에 PR 로 넣을지 정한다. 계획 범위가 바뀌면 사용자에게 묻는다.
   같은 PR 에 넣게 할 때는 남은 후속을 한 메시지에 모두 담고, 같은 종류는 묻지 말고 고친 뒤 보고하라고 적는다.
7. 작업 세션에 보내는 메시지는 할 일(수정·재개·다음 작업·사용자 결정 전달)이 있을 때만 보낸다.
   확인·감사만 담은 메시지는 보내지 않는다. 받은 작업 세션이 깨어나 다시 답하면서 왕복이 생긴다.
   보고를 받고 할 일이 없으면 계획 파일만 고치고 턴을 끝낸다.

## 8. 끝내기

계획의 PR 이 모두 머지되면 PR 마다 비용, 재작업(Auto-fix 회차·리뷰 뒤 수정 커밋), 압축 여부, 사용자 개입 횟수를
「기록」에 남긴다. 세션 비용·압축·사용자 메시지는 PR 마다 `python3 ~/.claude/scripts/token-audit.py <계획 시작일> --branch <PR 브랜치>` 로 낸다.
`~/.claude` 가 git 저장소면 계획 파일을 `git -C ~/.claude add dispatch/<계획 이름>.md && git -C ~/.claude commit -m "분배 계획 <계획 이름> 기록" -- dispatch/<계획 이름>.md` 로 커밋하고(새 파일은 add 가 먼저 필요하다) `origin` 에 푸시한다. 빠뜨리면 계획 파일이 untracked 로 쌓인다.
그다음 `/dispatch off` 로 해제한다.

## 9. 레포별 흐름

`profile.md` 가 어떤 레포의 브랜치·PR·머지 흐름을 따로 정했으면 이 문서의 base·머지 규칙보다 그것이 우선한다. 없으면 1~8절 그대로다.

## 10. paseo 에서

분배 에이전트가 paseo 에이전트(환경변수 `PASEO_AGENT_ID` 가 있음)면 1~9절의 데스크톱 앱 도구를 아래로 바꾼다. 절차·게이트·규칙은 같다.

- 분배 세션 id 는 `$PASEO_AGENT_ID` 다. 계획 파일 「분배 세션」에 `paseo:<id>` 로 적고 브리프에 넣는다(0절의 `local_` 문제는 없다).
  0절 표식의 `$CLAUDE_CODE_SESSION_ID` 가 비어 있으면 표식을 만들지 말고 사용자에게 알린다(dispatch-guard 가 걸리지 않는다).
- effort·모델 상한(0절)은 없다. 작업 에이전트마다 4절 표대로 준다. `provider` 값은 `profile.md` 「모델」 표에서 고른다. 분배 에이전트 자신의 모델을 물려받지 않도록 `provider`·`thinkingOptionId` 를 항상 적는다.
- 분배 에이전트 자신의 모델은 두 단계다(사용자 결정).
  1. 계획 단계(목표·범위·분해·「결정」·P 절 작성)는 main high 이상이다. 0절 effort 점검은 이 단계에 적용한다.
  2. 사용자가 계획을 승인하면 「결정」에 `<날짜> 계획 승인` 을 적고, 모델을 바꾸기 전에 `precise-compact` 스킬로 먼저 compact 한다(사용자 결정).
     모델을 바꾸면 그때 컨텍스트 전체를 캐시에 다시 쓰는데, 계획이 파일에 남아 있어 compact 해도 잃을 것이 적고 다시 쓸 양만 준다.
     스킬 3단계의 재개할 일은 "dispatch 10절 2번: 모델을 mid 로 바꾸고 <계획 이름> 을 이어 함" 으로 준다.
     compact 뒤 `[compact 뒤 재개]` 턴에서는 먼저 `paseo send "$PASEO_AGENT_ID" --no-wait --prompt "/dispatch <계획 이름>"`(Windows 의 Git Bash 에서는 앞에 `MSYS_NO_PATHCONV=1` 을 붙임)으로 이어 할 일을 예약하고,
     그 턴의 마지막 도구 호출로 `mcp__paseo__update_agent` 에 `agentId: $PASEO_AGENT_ID`,
     `settings: { model: "<`profile.md` 「모델」 표의 mid 값, provider 접두어 없이>", thinkingOptionId: "high" }` 를 보내 mid high 로 한 번만 바꾼다. 띄우기(5절)는 예약한 다음 턴(mid)에서 한다.
     승인된 계획(「결정」에 `계획 승인` 이 있거나, 그 전에 쓴 계획이라 「PR」 표에 `대기` 밖의 상태가 있는 계획)을 새 세션에서 이어 갈 때는
     컨텍스트가 작으므로 compact 없이 계획 파일을 읽은 직후 바꾼다.
  - 다시 `main` 모델로 올리지 않는다. 모델을 바꿀 때마다 그때 컨텍스트 전체를 캐시에 다시 써서 왕복은 손해다.
  - 기존 패턴을 따르는 PR 추가·순서 변경처럼 계획 안에서 끝나는 조정은 mid 그대로 한다. 새 분해(담당 파일 재분할, 새 파일럿 패턴)가 필요할 만큼
    범위가 바뀌면 그 부분을 새 계획으로 떼자고 AskUserQuestion 으로 제안한다. 승인하면 새 계획 파일에 목표·범위만 적고,
    사용자에게 새 `main` 모델 세션에서 `/dispatch <새 계획 이름>` 으로 시작하라고 알린다.
- 띄우기(5절 2번)는 두 호출이다. 5절 1번의 로컬 main 맞추기 대신 `git -C <레포> fetch origin` 만 한다.
  1. `mcp__paseo__create_workspace` — `isolation: "worktree"`, `mode: "branch-off"`, `path: <레포>`, `branchName: <PR ID 를 넣은 이름>`,
     `baseBranch: "origin/main"`(9절 흐름이 있으면 그 브랜치, 3절 3번이면 앞 PR 브랜치)
  2. `mcp__paseo__create_agent` — `workspaceId`, `title: "<ID> <제목>"`, `provider: <4절 모델의 provider 값>`, `initialPrompt: <브리프>`,
     `settings: { modeId: "auto", thinkingOptionId: <4절 effort> }`, `labels: { dispatch: <계획 이름>, task: <ID> }`, `subscribe: false`
     (Paseo 0.22 부터 `notifyOnFinish` 는 없어졌고, 붙은 하위는 `subscribe` 를 빼면 종료 구독이 기본으로 걸린다. `detached` 는 상위 연결이 끊기니 쓰지 않는다)
  계획 표 「세션」 칸에는 agentId 를 적는다.
  Paseo 종료 알림은 받지 않는다. 보고 메시지와 종료 알림이 둘 다 오면 보고 하나에 두 번 깨어난다.
  보고는 작업 에이전트가 6절 「보고」 1번대로 보내고, 보고 없이 끝난 턴은 dispatch-board 플러그인이 `[하위 턴 종료]` 로 마지막 메시지를 붙여 알린다.
  `[하위 턴 종료]` 를 받으면 마지막 메시지를 보고 할 일(재개·수정 지시)이 있을 때만 움직이고, 없으면 한 줄로 턴을 끝낸다.
- 동시 3개(3절 6번·5절 0번)는 `mcp__paseo__list_agents` 에 `labels: {dispatch: "<계획 이름>"}`, `statuses: ["running"]` 필터를 넘겨 `totalCount` 로 센다(결과는 호스트 전체에서 기본 20개까지라 필터 없이 세면 빠진다).
- 후속 지시·재개(3절 6번, 7절 3번)는 `mcp__paseo__send_agent_prompt` 에 그 agentId 로 보낸다(구독을 바꾸지 않는다. 답의 `subscribed` 가 true 면 `mcp__paseo__unsubscribe_agent` 로 푼다).
  `send_agent_prompt` 는 받을 수 없는 세션에도 `queued` 로 답한다. send-target-guard 훅이 막으면 그 세션을 살리지 말고 새로 띄운다.
- 브리프(6절) 첫 두 줄은 이렇게 바꾼다.
  ```markdown
  이 세션은 분배 에이전트 <계획 이름>(paseo agentId `<분배 에이전트 id>`) 이 띄운 작업 에이전트다.
  분배 에이전트에 보내는 메시지는 모두 `mcp__paseo__send_agent_prompt` 에 `agentId: "<분배 에이전트 id>"` 로 보낸다.
  ```
  완료 기준 3번의 "Auto-fix 를 켠다"는 pr-open 스킬 9절 「paseo」 절차(`subscribe_change_request` + 라벨 `pr`)다.
- 작업 에이전트의 질문(permission-required 알림, kind `question`)은 사용자가 그 작업 에이전트에서 직접 답한다.
  분배 에이전트는 AskUserQuestion 으로 다시 묻지 않고 `respond_to_permission` 도 보내지 않는다. 도구 없이 한 줄로 턴을 끝낸다.
  다시 물으면 dispatch-board 플러그인이 그 질문을 바로 거부로 닫는다(「답이 필요한 세션」에 같은 질문이 두 번 뜨지 않게).
  답은 `[하위 세션 직접 입력]` 으로 전달된다.
- `[하위 세션 직접 입력]` 으로 시작하는 맥락·메시지는 사용자가 작업 에이전트에 직접 보낸 지시·답을 플러그인이 옮긴 것이다.
  범위·결정이 바뀌면 계획 파일 「결정」·해당 P 절에 적고, 같은 것을 사용자에게 다시 묻지 않는다. 할 일이 없으면 한 줄로 끝낸다.
- CI 대기(7절 2번)는 백그라운드 `gh pr checks --watch` 대신 분배 에이전트도 `mcp__paseo__subscribe_change_request` 로 그 PR 을 구독한다.
  체크 통과·실패가 메시지로 오면 2번을 다시 본다. 머지하면 `mcp__paseo__unsubscribe_change_request` 로 구독을 푼다.
