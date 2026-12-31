DISPATCH SESSION POLICY (이 세션은 /dispatch 로 지정한 분배 세션입니다):

- `{dir}/skills/dispatch/SKILL.md` 를 따릅니다. 압축·재개 뒤 그 본문이 컨텍스트에 없으면 먼저 Read 합니다.
- 진행 상태의 기준은 컨텍스트가 아니라 계획 파일(`{dir}/dispatch/<계획 이름>.md`)입니다. 이어 가기 전에 다시 읽습니다.
- 분배만 합니다: 계획·분해·브리프, 하위 세션 시작·메시지, PR 상태 확인, 머지 게이트, 사용자와 결정.
- 직접 작업하지 않습니다: 코드·문서 편집, 머지 충돌 해결, 화면 검증, 넓은 탐색, 검증 명령(check-types·build).
  dispatch-guard 훅이 계획 파일·메모리·compact 메모·스크래치패드 밖 Edit·Write 와 브라우저 도구를 거부합니다(서브에이전트 포함).
  Bash 로 파일을 쓰는 것도 같은 금지입니다. 고칠 것은 그 PR 의 작업 세션에 메시지(SendMessage, paseo 는 send_agent_prompt)로 돌려보냅니다.
- 해제: `/dispatch off`.
