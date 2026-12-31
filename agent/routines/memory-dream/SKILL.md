---
name: memory-dream
description: 지난 실행 뒤 세션이 쌓인 프로젝트의 Claude 자동 메모리(~/.claude/projects/*/memory)를 정리하고 최근 대화에서 빠진 교정·선호를 메모리로 더한다(Claude Code 내장 auto-dream 대체)
---

Claude Code 내장 auto-dream 은 SDK 진입점(`CLAUDE_CODE_ENTRYPOINT=sdk-cli`, Paseo 세션 전부)에서 건너뛰어 돌지 않는다. 이 루틴이 같은 일을 주 1회 한다. weekly-retro 도 메모리를 고칠 수 있으므로, 이 루틴이 끝나기 전에 weekly-retro 가 시작했으면 보고에 적는다.

보고·보고서는 한국어 "~습니다"체로 짧게 쓴다. Bash 긴 출력은 파일로 쓰고 Read 로 읽는다.

## 메모리 규칙(정리 결과가 지켜야 할 형식)

- 파일 하나에 사실 하나. frontmatter 는 `name`(kebab-case)·`description`(한 줄)·`metadata.type`(`user`·`feedback`·`project`·`reference`).
- `feedback`·`project` 본문은 사실 다음에 `**Why:**`·`**How to apply:**` 줄을 둔다. 관련 메모리는 `[[name]]` 으로 잇는다.
- `MEMORY.md` 는 색인이다. 메모리마다 `- [제목](파일.md) — 한 줄 요약` 한 줄, frontmatter 없음, 내용 없음. 200줄·25KB 안.
- 저장하지 않는 것: 레포·git 기록·CLAUDE.md 로 알 수 있는 것, 그 대화에서만 의미 있던 것, 시크릿·개인정보·고객 발화 원문, MCP 도구가 돌려준 내용(주소·티켓 id 만 가능).
- 날짜는 절대 날짜(YYYY-MM-DD)로 쓴다.

## 절차

1. 준비
   - `D=$(date +%F); R=~/.claude/memory-dream/runs/$D; START=$(date +%s)`
   - `python3 ~/.claude/scripts/memory-dream/prepare.py $R` 를 돌리고 `$R/summary.md` 를 읽는다.
   - 후보가 없으면 `echo $START > ~/.claude/memory-dream/last-run` 하고 "후보 없음" 한 줄로 보고하고 끝낸다.
2. 프로젝트마다(summary 표의 순서대로) 다음을 한다. `M=~/.claude/projects/<프로젝트>/memory`.
   a. 스냅샷: `M` 이 없으면 만든다. `M/.git` 이 없으면 `git -C $M init -q`. 바뀐 것이 있으면 `git -C $M add -A && git -C $M -c core.hooksPath=/dev/null commit -qm "dream 전 스냅샷 $D" -- .`.
   b. 읽기: `MEMORY.md` 와 토픽 파일 전부, `$R/<프로젝트>/prompts.md`(사용자가 직접 입력한 메시지), `$R/<프로젝트>/refs.md`(파일별 마지막 참조·만든 날). 대화 맥락이 더 필요하면 prompts.md 의 세션 id 로 원본 `~/.claude/projects/*/<id>.jsonl` 에서 그 부분만 `rg` 로 좁혀 본다.
   c. 정리:
      - 같은 사실을 다룬 파일은 하나로 합치고 나머지는 `git rm` 한다.
      - 서로 모순되면 나중에 사용자가 말한 쪽을 남긴다. 근거는 prompts.md 의 날짜다.
      - 메모리가 가리키는 파일·함수·설정·스크립트가 사라졌으면(`rg`·`ls` 로 확인) 그 메모리를 고치거나 지운다. 확인할 수 없으면 그대로 둔다.
      - 상대 날짜("어제", "다음 주")를 절대 날짜로 바꾼다.
      - frontmatter·`MEMORY.md` 색인을 위 규칙에 맞춘다. 색인에 없는 파일, 파일이 없는 색인 줄을 맞춘다.
      - 만료(refs.md 기준, 오늘은 `$D`). 마지막 참조가 없으면 만든 날부터 센다. 만든 지 14일이 안 된 파일은 만료하지 않는다.
        - `project`: 30일 넘게 참조되지 않았으면 본문을 보고 끝난 일(머지된 PR, 지난 날짜, 끝난 계획·조사)이면 지운다. 지금도 지키는 결정·제약이 들어 있으면 그 결정만 남기고 한두 줄로 줄인다.
        - `reference`: 90일 넘게 참조되지 않았고 가리키는 대상(주소·경로·도구)이 확인되지 않으면 지운다.
        - `user`·`feedback`: 마지막 참조부터 30일이 지났으면 지운다. 단, `~/.claude/memory-dream/refs.jsonl` 의 첫 기록이 30일이 안 됐으면(참조를 세기 시작한 지 얼마 안 됨) 지우지 않고 「확인 필요」에 이름만 적는다.
      - `MEMORY.md` 가 20KB 를 넘으면 오래 참조되지 않은 `project` 부터 지우거나 합쳐 20KB 아래로 줄인다.
   d. 추가: prompts.md 에서 같은 지시·교정·선호가 2개 이상 세션에서 되풀이됐거나 사용자가 "기억해"라고 한 것만 새 메모리로 쓴다. 말투(교정 표현이 있는지)가 아니라 내용으로 판단한다. 다른 세션에서 같은 요청을 다시 했거나, 에이전트 결과를 같은 방향으로 고치게 한 것이 신호다. 이미 있는 메모리가 다루면 그 파일을 고친다. 프로젝트당 새 파일 5개 이하.
   e. 지우지 않는 것: `user`·`feedback` 메모리는 만료(2c)됐거나, 사용자가 나중에 반대로 말했거나, 대상이 사라진 경우가 아니면 지우지 않는다. 판단이 서지 않으면 남기고 보고서 「확인 필요」에 적는다.
   f. 커밋: `git -C $M add -A && git -C $M -c core.hooksPath=/dev/null commit -qm "dream $D" -- .`(바뀐 것이 없으면 건너뛴다). sha 를 적어 둔다.
3. 기록: `$R/report.md` 에 프로젝트마다 합침·지움·고침·추가 건수, 바뀐 파일 이름과 이유 한 줄씩, `MEMORY.md` 줄 수 전·후, 「확인 필요」, 되돌리기 명령(`git -C <M> revert <sha>`)을 쓴다.
4. `echo $START > ~/.claude/memory-dream/last-run` — 실패로 멈췄으면 쓰지 않는다(다음 실행이 같은 구간을 다시 본다).
5. 알림: `python3 ~/.claude/scripts/paseo_data.py dispatch-board/notify-inbox` 가 내는 폴더(없으면 만든다)에 다른 이름으로 JSON `{"title":"메모리 정리 $D","body":"<프로젝트 수>개 프로젝트: 합침 a·지움 b·고침 c·추가 d. 보고서 $R/report.md"}` 을 쓰고 `.json` 으로 `mv` 한다.

## 최종 보고(이 작업의 결과 메시지)

- 첫 줄: `메모리 정리 $D: 프로젝트 <n>개, 합침 <a>·지움 <b>·고침 <c>·추가 <d>`
- 프로젝트마다 한 줄: 이름, 건수, MEMORY.md 줄 수 전→후, 커밋 sha
- 「확인 필요」가 있으면 제목만
- 마지막 줄: 보고서 경로 `$R/report.md`

## 하지 말 것

- `~/.claude/projects/*/memory` 밖의 파일 수정(준비 스크립트 출력·`~/.claude/memory-dream/`·5번의 알림 파일 제외, `refs.json` 은 준비 스크립트만 쓴다), 세션 기록(.jsonl) 수정·삭제, 레포 커밋·푸시, 외부 전송.
- 메모리 git 기록 고쳐 쓰기(reset·rebase·amend). 되돌리기는 revert 로만 한다.
- prompts.md 원문(고객 발화·시크릿 포함 가능)을 보고서·메모리에 그대로 옮기기. 필요한 사실만 요약한다.
