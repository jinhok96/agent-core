# agent-core 를 고치는 에이전트에게

이 레포는 공개됩니다. 회사·개인·기기 정보를 넣지 않습니다.

- 새 규칙·스킬은 먼저 프로필 레포에 둡니다. 「회사와 컴퓨터가 바뀌어도 맞는가」에 그렇다고 답할 수 있고 사용자가 올리자고 한 것만 `promote` 로 core 에 옮깁니다([docs/promote.md](docs/promote.md)). `--approve` 는 사용자가 내용을 보고 승인한 뒤에만 돌립니다.
- core 는 프로필을 모릅니다. 레포 이름, 이슈 키, 배포 대상, 계정으로 갈라지는 코드를 쓰지 않고 프로필이 넘기는 값으로 받습니다.
- 금지어 검사가 막으면 단어만 바꿔 통과시키지 않고 그 내용을 프로필로 옮깁니다. `--no-verify` 를 쓰지 않습니다.
- `agent/` 에는 특정 LLM 서비스의 모델 이름·설정 형식을 쓰지 않습니다. 모델은 역할(`main`·`mid`·`small`·`review`)로 적고, 서비스별 처리는 `adapters/` 에 둡니다.
- 확인: `npm run lint && npm test`
- JS·TS 를 고치면 `npm ci --ignore-scripts && npm run check:code`(Biome)도 돌립니다. 버그를 잡는 규칙만 켜고 모양은 검사하지 않습니다. 일부러 어긴 줄에는 `biome-ignore` 와 까닭을 적습니다.
- 훅(`agent/hooks`, `adapters/claude/hooks`)을 고치면 `npm run test:hooks` 도 돌립니다. secret-guard 처럼 막는 훅은 고치기 전 바이너리와 `test/hooks/compare.mjs` 로 견줍니다.
- 스크립트·루틴(`agent/scripts`, `agent/routines`, `adapters/claude/scripts`)을 고치면 `npm run test:scripts` 도 돌립니다. 레포 이름·주소·측정값은 코드에 쓰지 않고 프로필의 `scripts` 칸에서 읽습니다.
- `paseo/` 나 `examples/profile/paseo/` 를 고치면 `npm ci --ignore-scripts && npm run check:paseo` 도 돌립니다. 형식은 `paseo/README.md` 에 있습니다.
- CI 는 Linux 에서만 돕니다. Windows 에서 달라지는 코드를 고치면 위 확인을 Windows PC 에서 돌립니다.
