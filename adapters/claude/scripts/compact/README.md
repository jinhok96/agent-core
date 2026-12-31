# 정밀 compact

모든 세션이 스스로 판단해 compact 한다. 내장 요약만 믿지 않고 기계 추출을 원문으로 복원한다.

## 구성

| 파일 | 역할 |
|---|---|
| `extract.py` | 트랜스크립트에서 사용자 요청 원문·수정 파일·커밋·검증 결과·도구 에러·작업 목록·턴별 마지막 어시스턴트 글·AskUserQuestion 답·마지막 메시지를 뽑는다(모델 판단 없음) |
| `recall.py` | compact 뒤 compact 전 원문(트랜스크립트)을 검색어로 찾는다. restore 가 쓰는 법을 알린다 |
| `hook.py prompt` | UserPromptSubmit. 컨텍스트 100k 이상이면 `[context]` 한 줄로 현재 크기를 알린다 |
| `hook.py stop` | Stop. Paseo 세션이 250k 이상이면 50k 마다 한 번 판단을 묻고, 350k 이상이면 정밀 compact 를 시킨다 |
| `hook.py tool` | PostToolUse. 한 턴이 길게 이어져 Stop 훅이 돌지 못하는 Paseo 세션(서브에이전트 호출 제외)이 350k 를 넘으면 50k 마다 한 번 정밀 compact 를 시킨다. 30초에 한 번만 크기를 잰다 |
| `hook.py precompact` | PreCompact. 기계 추출 + git 현재 상태를 `~/.claude/state/compact/<키>.md` 에 저장하고 `compact-instructions.md` 를 요약 지시로 넣는다 |
| `hook.py restore` | SessionStart(compact). 저장한 기계 추출과 세션 메모를 원문 그대로 다시 넣고(합쳐 9천 자가 넘으면 재개 지시·메모를 앞에 두고 절마다 잘라 넣은 뒤 전체 파일을 Read 하게 한다. Claude Code 는 훅 출력이 1만 자를 넘으면 파일로 빼고 앞 2KB 만 보여 준다), recall.py 쓰는 법을 알리고, 예약 때 재개할 일을 남겼으면 `[compact 뒤 재개]` 로 세션을 다시 깨운다 |
| `~/.claude/skills/precise-compact` | 세션이 기계로 못 뽑는 것(결정 이유·버린 시도·진행 상태·다음 단계·선호)만 메모로 쓰고 자기에게 `/compact` 를 예약한다 |
| Paseo 플러그인 `session-keeper` | 핑을 그만두기 직전 마지막 핑을 compact 판단 요청으로 보낸다(100k 이상이면 compact) |
| `settings.json` `autoCompactWindow: 540000` | 안전망. 내장 자동 compact 가 약 500k 에서 돈다 |

키는 `$PASEO_AGENT_ID`(없으면 session_id). 자기 `/compact` 예약은 Paseo 세션만 된다
(`paseo send "$PASEO_AGENT_ID" --no-wait --prompt "/compact …"` 가 턴 끝을 기다렸다가 manual compact 로 실행된다).
데스크톱 앱 세션은 안전망과 PreCompact·restore 훅만 적용된다.
`/compact` 는 모델 턴을 만들지 않아, 남은 일이 있는데 재개 메시지가 없으면 세션이 멈춘다. 그래서 `queued "<재개할 일>"` 로 남기고
restore 가 30분 안의 예약에만 보낸다.
`/compact` 예약 뒤에 다른 메시지가 큐에서 합쳐지면 그 메시지는 `/compact` 의 인자(요약 지시)로만 쓰이고 답이 나가지 않는다.
precompact 가 인자에서 그 메시지를 떼어 두고 restore 가 재개 메시지와 함께 다시 보낸다.

## 시점과 이유

- 상한 350k: 요약 품질은 요약하는 모델이 전체 컨텍스트를 얼마나 기억하느냐에 묶이고, 장문 회수 정확도는 256k 와 1M 사이에서
  크게 떨어진다. 컨텍스트가 클수록 턴마다 읽는 캐시 비용도 커진다. Claude Code 도 1M 모델 기본 compact 를 약 367k 로 둔다.
- 판단 구간 250k~: compact 마다 정보가 줄고 반복 요약은 열화가 쌓인다. 작업 단락 경계에서 해야 진행 중인 생각이 덜 잘린다.
- keeper 가 손을 뗄 때 100k: 캐시가 식은 뒤 재개하면 컨텍스트 전체를 다시 쓰므로 그 전에 줄인다. 100k 부근에서는 비용 이득이
  거의 없고 정확도와 이후 턴 비용 쪽 이득이다.
- 안전망 약 500k: 훅이 돌지 못한 세션만 여기에 걸린다.

## 방법을 이렇게 정한 이유

내장 `/compact`, 기계 추출 복원, 세션 메모, 요약 섹션 템플릿, 원문 검색을 조합해 같은 지점에서 견줬다.

- 기계 복원은 실패·에러와 파일·명령 같은 세부를 살린다. 그래서 핵심으로 둔다.
- 세션 메모는 결정과 이유를 살리지만, 확인하지 않은 상태를 단정하면 오답을 넣는다. 그래서 낮은 신뢰도 보조로 표시한다.
- 요약을 섹션 템플릿으로 바꾸면 세부 사실이 빠진다. 그래서 형식은 내장 그대로 두고 세부값을 남기라는 지시만 덧붙인다.
- 턴별 마지막 어시스턴트 글과 AskUserQuestion 답(저널)은 결정·요청을, `recall.py` 는 추출에서 잘린 에러를 살린다.

설정을 바꾸면 `eval/run_eval.py` 로 다시 잰다(쓰는 법은 머리 주석). 과거 세션을 복사본으로 분기해 compact 하고, 원 트랜스크립트로 만든
질문에 도구 없이 답하게 한 뒤 블라인드 채점한다. 같은 답을 따로 채점해도 점수가 흔들리므로 비교할 방식은 한 번에 채점하고, 작은 차이는
차이로 보지 않는다. 복사본과 결과는 `/tmp/compact-eval` 에 쌓인다. 대화 원문이 들어 있으므로 다른 곳에 옮기지 않고 다 쓰면 지운다.

## idleCompaction

Claude Code 내장 유휴 compact(`idleCompaction`, 기본 켜짐)는 1h 캐시가 식기 직전(TTL 의 90% 지점, 약 54분) 컨텍스트가
`max(100k, CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS 기본 200k)` 이상이면 요약을 만들어 둔다. 대화형(attended) 세션만 대상이라
Paseo(SDK) 세션에서는 돌지 않는다. session-keeper 핑은 50분이라 54분 전에 활동을 갱신하므로 겹치지 않는다.
