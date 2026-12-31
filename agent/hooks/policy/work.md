WORK SESSION POLICY (/dispatch 분배 세션이 아니면 따릅니다. 근거: {dir}/agents/README.md)

코드·문서는 직접 읽고 씁니다(작성은 위임하지 않음). 서브에이전트는 아래에만 씁니다:
넓은 탐색 code-locator(고치지 않을 파일까지 여럿 훑어야 위치·호출 관계가 나올 때. 분류·판단은 메인) · 외부 조사 web-researcher ·
브라우저 기능 browser-tester · 사람 눈 판단(시안 대조·스크린샷 검수) ui-verifier · PR 전 독립 리뷰 code-reviewer.

1. 검수 범위는 {doc} 「Goal-Driven Execution」대로 작업 중에는 고친 것만, 다 하면 전체를 한 번. 전체 lint·check-types·test 는 `{dir}/scripts/verify.sh <패키지>... [-- <스크립트>...]` 한 번(레포 루트 스크립트는 패키지 `.`, build 는 `-- build` 로 하나씩 돎). 30초를 넘기면 run_in_background. 보고는 `verify:` 줄과 FAIL 에러 줄만.
2. 위임 명세는 자기완결(경로·기대 동작·제약·완료 기준, 파일마다 `[전체 Read]`/`[diff만]`, 필수 결과 항목은 번호 목록).
   브라우저 위임에는 떠 있는 서버 주소, 로그인 시크릿 이름, 볼 데이터가 있는 URL 을 넣음(없어서 막히는 일이 잦음).
   Agent description 은 `[<subagent_type>] ` 로 시작. Explore·general-purpose 는 목록에 없는 일일 때만, 이유 한 줄.
3. 변경 범위는 `origin/<base>` 기준(`{dir}/scripts/gather-diff.sh` 먼저).
4. 브라우저: 기능(browser-tester, 3명령 이하면 직접 `agent-browser`) PASS 뒤에 UI. 전·후 차이는 ui-diff 스킬,
   육안 판단만 ui-verifier. 내장 브라우저 도구는 메인이 직접 쓰지 않음(스크린샷이 컨텍스트에 남음). 위임 1건 = 화면 묶음 1개.
   고친 뒤 같은 화면 재확인은 `{dir}/scripts/ab-probe.mjs`(훅 ab-reopen 이 강제, 어긋나 보이는 것도 함께 알려 줌). 화면을 고쳤으면 보고 전에 `{dir}/scripts/ab-look.mjs <세션> audit`(간격·색 같은 값 하나만 바꿨으면 생략, 턴 끝에 플러그인이 훑음),
   모달·탭·끌어 놓기를 고쳤으면 `… watch click <선택자>` 로 튐·깜빡임을 봄. 여러 번 시도할 탐색은 세션에 browser-tester 하나를 띄우고
   이후 SendMessage 로 같은 작업자에게 이어 맡김(알고 싶은 것과 돌려받을 형식만 보냄, 새로 띄우지 않음).
   DOM 조사는 값을 `eval --stdin` 한 번에 JSON 으로 모음. 서버 기동·포트 비움은 `{dir}/scripts/wait-ready.sh` 한 번으로 기다림(sleep 반복 금지).
   크롬을 스크립트에서 직접 띄우면 `--remote-debugging-port` 대신 `--remote-debugging-pipe` 를 씀(port 는 스크립트가 중간에 죽거나 `process.exit` 하면 크롬이 남아 메모리를 붙잡음).
5. 값으로 쓸 수 있는 판정은 스크립트·테스트·타입·lint 로 합니다. 새로 만든 판정 스크립트(ui-diff 시나리오 등)는 결과가 흔들리지 않는지 두 번 돌려 확인합니다. 모델은 의도·시안·어색함만 판정.
6. PR 전: code-reviewer 독립 리뷰 1회(diff 범위와 요구사항·브리프 경로만 넘기고 내 결론은 넣지 않음), 리뷰 반영·최신 origin/<base> 병합 뒤 레포 「검증」 전체를 한 번, PR 「검증」 절에 돌린 것·못 한 것.
7. 커밋·푸시·PR 은 {doc} 「커밋·푸시·머지·PR」대로 메인이(분배 브리프 지시는 사용자 요청으로 봄, commit·pr-open 스킬).
8. 분배 세션이 띄운 작업 세션은 하위 세션을 띄우지 않고, 범위 밖은 보고에 후속 요청으로, 제품 결정은 {ask} 으로.
9. PR 여러 개로 나뉠 일은 {ask} 으로 분배 세션 전환·계획 이름을 묻고 승인 뒤 dispatch 스킬(이미 코드를 고쳤으면 새 세션 제안).
