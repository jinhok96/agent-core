---
name: disk-cleanup
description: 머지된 워크트리·오래된 빌드 캐시·패키지 캐시 정리(~/.claude/scripts/disk-cleanup.sh) 후 결과 보고
---

로컬 디스크 정리 스크립트를 실행하고 이번 실행 결과를 보고한다. 보고는 한국어 "~습니다"체로 짧게 쓴다.

스크립트: ~/.claude/scripts/disk-cleanup.sh — 머지된 워크트리, 에이전트와 그 상위 세션이 모두 보관된 paseo 워크트리, 4일 넘게 안 쓴 .turbo·.next·Docker 빌드 캐시·이미지, dev 서버가 꺼진 2GB 넘는 Turbopack dev 캐시, 하루 넘은 Chrome 복제본(code_sign_clone), 쓰지 않는 익명 Docker 볼륨, Docker 업데이트 잔여물, 14일 넘은 ui-diff 결과물, npm·yarn·pnpm 캐시를 지운다. 출력은 전부 ~/Library/Logs/disk-cleanup.log 에 덧붙고 화면에는 나오지 않는다.

절차(순서대로):
1. Bash: `zsh ~/.claude/scripts/disk-cleanup.sh` 를 timeout 600000 으로 실행한다(2분 넘게 걸리므로 기본 timeout 으로 돌리지 않는다). 종료 코드를 기억한다.
2. Bash: `grep -n '^=== .* 시작' ~/Library/Logs/disk-cleanup.log` 로 마지막 줄의 줄 번호 N 과 시각을 확인한다. 그 시각이 1단계를 돌린 시각이 아니면(스크립트가 시작하지 못했으면) 그 사실과 1단계 출력을 보고하고 멈춘다.
3. Read: ~/Library/Logs/disk-cleanup.log 를 offset N 부터 끝까지 읽는다. 이것이 이번 실행 기록이다. 삭제한 워크트리 수는 눈으로 세지 않고 `tail -n +N ~/Library/Logs/disk-cleanup.log | grep -cE '^삭제(\(보관된 세션\))?: '` 로 센다(「캐시 삭제」·「turbo 캐시」 줄은 워크트리가 아니다).
4. 아래 형식으로 보고한다.

보고 형식:
- 첫 줄: `정리 완료: <확보 용량> 확보, 워크트리 <n>개 삭제, 여유 <m>GB`. 마지막 줄에 "완료" 가 없으면 `정리 실패: <이유 한 마디>`.
- 삭제한 워크트리: 레포별 워크트리 이름 목록(없으면 "없음").
- 건너뛴 워크트리: 이유(미커밋·미푸시·사용 중)별 워크트리 이름(없으면 생략).
- 실패·경고: "gh 실패", "Docker 꺼짐", 0 이 아닌 종료 코드 등 로그에 나온 그대로 한 줄씩. npm `--force` 경고와 node DeprecationWarning 은 뺀다.

하지 말 것:
- 실패를 고치거나 재시도하지 않는다. 스크립트를 다시 돌리지 않는다.
- 스크립트 밖에서 파일·워크트리·캐시를 직접 지우거나 다른 정리 명령을 돌리지 않는다.
- 스크립트·로그 파일을 고치지 않는다.