---
name: weekly-retro
description: 지난 한 주 세션 기록에서 비효율 패턴을 찾아 로컬 Claude 개인 설정을 고치고(주 3건 이하), 반복 검증을 스크립트로 바꾸며, 지난 변경의 효과를 원장으로 판정
---

지난 한 주의 Claude Code 세션 기록을 돌아보고 로컬 Claude(개인 범위)를 개선한다. 방법·범위·원칙의 정본은 이 폴더의 `METHOD.md` 다. 시작하자마자 그 파일을 전부 읽고 그대로 따른다. 이 폴더에 `profile.md` 가 있으면 이어서 읽는다. 서로 다르면 `profile.md`, `METHOD.md`, 이 프롬프트 순서로 따른다(`profile.md` 는 회고가 스스로 고치는 문서다).

C·P 는 `~/.claude/scripts/config.json` 의 `core`·`profile` 값(공용 원본 레포와 프로필 폴더)이다.

보고·원장·보고서는 한국어 "~습니다"체로 짧게 쓴다(원장 항목은 METHOD 형식). Bash 긴 출력(10,000자 초과)은 앞 2KB 미리보기만 오므로 결과는 파일로 쓰고 Read 로 읽는다.

## 절차

1. 준비
   - `git -C P status --short`(`~/.claude` 가 git 저장소이면 거기도) — 미커밋 변경은 커밋하지 않고 그대로 둔다(다른 세션 변경은 커밋하지 않는다). 남아 있다는 것 자체가 그 변경을 만든 세션이 커밋을 빠뜨린 문제 신호다. 파일마다 수정 시각과 그 경로를 쓴 세션(`grep -rl --include='*.jsonl' -e '"file_path":"<절대경로>"' ~/.claude/projects`)을 찾아 보고서 「관찰」에 적고, 2주 이상 반복되면 변경 후보로 삼는다. `~/.claude` 의 회고 커밋은 경로를 지정하고, 미커밋 변경이 섞인 파일을 고치면 HEAD 에 내 hunk 만 얹은 blob 을 `git update-index --cacheinfo` 로 올려 커밋한다.
   - 구간과 주차: `END=$(date -v-mon -v-1d +%F); START=$(date -v-mon -v-8d +%F); WEEK=$(date -v-mon -v-2d +%G-W%V)`(이번 주 월요일 기준이라 며칠 늦게 돌아도 같은 주차가 된다). Windows 의 `date` 에는 `-v` 가 없어 `MON=$(date -d "-$(($(date +%u) - 1)) days" +%F); END=$(date -d "$MON -1 day" +%F); START=$(date -d "$MON -8 days" +%F); WEEK=$(date -d "$MON -2 days" +%G-W%V)` 로 구한다. 출력 폴더 `R=~/.claude/retro/runs/$WEEK`.
   - 같은 주차 보고서 `retro/weeks/$WEEK.md` 가 이미 있으면 이번 주 회고는 끝난 것이다. 그 사실만 보고하고 멈춘다.
2. 추출(기계)
   - `node ~/.claude/scripts/weekly-retro/signals.mjs $START $END $R`
   - `python3 ~/.claude/scripts/weekly-retro/config-health.py $R` — signals.json 의 사용 횟수를 쓰므로 signals 다음에 돌린다.
   - `claude --version > $R/version.txt`
   - `python3 ~/.claude/scripts/token-audit.py $START $END > $R/token-audit.txt 2>&1`
   - `python3 ~/.claude/scripts/weekly-retro/outcome-metrics.py $START $END $R` — 결과·효율 지표(머지 PR·리드타임·재작업·350K 초과 비용·첫 턴 캐시 쓰기·큰 도구 결과·훅 실패). 숫자는 이 출력(`$R/outcome-metrics.md`)에서만 옮기고 직접 세지 않는다.
   - METHOD 「지표 표 열」의 상시 로드 줄 수를 센다.
   - `paseo schedule ls > $R/schedules.txt 2>&1` — 루틴 주기와 비교해 실행 누락을 본다.
3. 이전 기록 읽기: `retro/LEDGER.md`, `retro/metrics.md`, `retro/routines.md`, 가장 최근 `retro/weeks/*.md` 하나.
4. 지난 변경 판정: LEDGER 「진행 중」 항목마다 지표를 이번 주 `signals.json`·`token-audit.txt` 에서 읽어 「판정 이력」에 한 줄 더하고 METHOD 「판단 원칙」 6·7 로 유지·수정·롤백을 정한다. 원장에 「설치 전」인 항목은 그 PR 이 머지됐는지 먼저 보고, 머지됐는데 설치되지 않았으면 METHOD 「적용」 3의 `pull`·`apply` 를 하고 설치한 날을 적는다. 아직 열려 있으면 판정하지 않고 최종 보고에서 다시 묻는다. 롤백은 METHOD 「적용」의 워크트리 W 에서 `git -C W revert <그 항목 커밋 sha>` 로 하고(충돌하면 손으로 되돌린다) 이번 주 PR 에 넣는다. 메모리·CLAUDE.local.md 변경은 백업본으로 되돌린다.
5. 분석: `$R/summary.md` 를 읽고, 마찰 점수 상위 세션과 정정·중단이 있는 세션의 `$R/excerpts/<id>.md` 를 최대 15개 읽는다. 필요하면 원본 기록(`~/.claude/projects/<프로젝트>/<id>.jsonl`)의 해당 구간만 좁혀 본다. 2개 이상 세션에서 반복된 원인만 변경 후보로 삼고, 한 번뿐인 것은 LEDGER 「관찰(미적용)」에 적는다. `summary.md` 「거부 상위」·「훅 소요」·「확장 사용」과 `$R/config-health.md` 는 METHOD 「신호 해석」대로 읽는다.
5-1. 루틴 점검: METHOD 「루틴 점검」대로 `summary.md` 「루틴 실행」·`token-audit.txt` 「루틴」에 나온 루틴마다 그 루틴의 `scheduled-tasks/<이름>/SKILL.md` 와 발췌(루틴별 최대 3개, 5단계의 15개와 별도)를 읽고 결과 정확도와 토큰 효율의 문제를 찾는다.
6. 결정론 검증: METHOD 「결정론 검증」대로 반복 검증·수작업 확인 절차를 스크립트로 바꿀 수 있는지 본다. 만들면 이번 주 실제 기록의 명령으로 두 번 돌려 출력이 같은지, 기존 수동 판정과 같은지 확인한 뒤 개인 범위에 연결한다.
7. 적용: 새 변경은 최대 3건(5·6 합산). 루틴 개선(5-1)은 루틴마다 최대 1건이고 3건 한도와 따로 센다. 변경마다 지표·기대값을 먼저 정하고, 고치는 파일은 개인 범위만이다(METHOD 「범위」). 설치본이나 P 의 원본 체크아웃이 아니라 METHOD 「적용」의 워크트리 W 에서 고친다. 훅을 고치거나 추가하면 샘플 입력으로 직접 실행해 정상 작업을 막지 않는지, 훅이 실패해도 세션이 멈추지 않는지 확인한다. 상시 로드 컨텍스트는 늘리지 않는 쪽을 우선한다. 지침 파일을 쓰거나 고치면 METHOD 「지침 문구 기준」을 따르고, 커밋 전에 그 끝의 prompt-audit 감사를 한 번 돌린다.
8. 기록
   - `retro/metrics.md` 에 이번 주 한 줄을 더한다.
   - `retro/routines.md` 에 루틴마다 이번 주 한 줄을 더한다(METHOD 「루틴 점검」 열).
   - `retro/LEDGER.md` 에 새 항목·판정 이력을 쓴다. 「변경」의 커밋 sha 는 9단계에서 변경 커밋을 먼저 한 뒤 채운다.
   - `retro/weeks/$WEEK.md` 에 보고서를 쓴다: 지표 변화(지난주 대비), 지난 변경 판정, 이번 주 변경, 루틴 점검(루틴마다 실행 수·실행당 비용·찾은 문제), 설정 점검(`config-health.md` 의 정의 오류·미사용·없는 경로와 Claude Code 버전 변화), 관찰, 제안(core 나 레포에 커밋되는 파일이 필요한 개선 — 무엇을·어디에·왜·근거 세션), 회고 방법 자체에 대한 메모.
9. 커밋과 PR(W 와, git 저장소일 때의 `~/.claude` 만)
   - W 에서 변경 1건마다 커밋 1개: `회고 $WEEK R<번호>: <제목>`. 롤백도 커밋 1개. 푸시하고 `회고 $WEEK` PR 하나를 연다(`pr-open` 스킬). P 에서 고친 것이 없으면 PR 을 열지 않는다.
   - `~/.claude` 가 git 저장소이면 마지막에 원장·지표·보고서·runs 를 `회고 $WEEK 기록` 으로 커밋한다. 푸시는 지침이 허락할 때만 한다.
   - 그 밖의 레포에서는 아무것도 커밋·푸시하지 않는다.

## 최종 보고(이 작업의 결과 메시지)

- 첫 줄: `주간 회고 $WEEK: 변경 <n>건(루틴 <r>건 별도), 롤백 <m>건, 제안 <k>건`
- 지표: 정정률·중단·auto mode 거부·훅 차단·비용·검증 실행 수·상시 로드 줄 수의 지난주 대비 변화(첫 주는 기준값만)
- 이번 주 변경: 항목마다 한 줄(무엇을, 기대 지표, 커밋 sha)과 PR 주소
- 판정: 지난 변경마다 한 줄
- 루틴: 루틴마다 한 줄(실행 수/누락, 실행당 비용 지난주 대비, 찾은 문제 또는 "문제 없음")
- 제안(core·팀): 제목 한 줄씩(본문은 보고서 파일)
- 마지막 줄: 보고서 경로 `~/.claude/retro/weeks/$WEEK.md`
- PR 이 열려 있으면 보고에 이어 머지하고 설치할지 묻는다(질문 도구). 승인하면 METHOD 「적용」 3을 하고 원장에 설치한 날을 적어 커밋한다.

## 보고 뒤 후속 요청

최종 보고를 낸 뒤에는 이 세션 컨텍스트가 커서 턴마다 그만큼을 다시 읽으므로 비용이 크다.
사용자가 보고 뒤에 파일 수정·훅 작성·커밋 같은 구현을 요청하면 먼저 `precise-compact` 를 하고(재개할 일에 요청, 근거 세션 id·수치, 고칠 파일 경로를 적는다) 이 세션에서 이어 한다.
보고 내용에 대한 질문 답변과 원장·보고서 문구 수정은 compact 없이 바로 한다.

## 하지 말 것

- METHOD 「범위」 밖의 파일 수정, 권한·보안 설정 완화, 9단계에 적은 것 밖의 커밋·푸시, 승인 없는 머지·`apply`, 외부 전송, 세션 기록 삭제.
- 발췌에서 본 시크릿·개인정보를 기록에 옮기기.
- 근거 없이(세션 id·수치 없이) 변경하기, 한 주에 새 변경 4건 이상.
- 막히면 우회하지 말고 막힌 지점과 이유를 보고서와 최종 보고에 적고 멈춘다.