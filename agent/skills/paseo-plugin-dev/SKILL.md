---
name: paseo-plugin-dev
description: Paseo 플러그인(dispatch-board·session-keeper·notes·usage-log 등 또는 새 플러그인)을 만들거나 고치거나 리로드·디버그할 때 쓴다. 화면·사이드바 항목·워크스페이스/파일 패널·헤더 버튼·슬래시 명령·컴포저 컨트롤·타임라인 항목·라이프사이클 훅·시스템 프롬프트·에이전트 도구·MCP 서버·RPC·구독 같은 기여를 추가할 때도 쓴다. 번들 paseo-plugin 스킬(50KB)을 통째로 읽지 않고 필요한 절만 꺼내 읽는 색인이다.
---

# Paseo 플러그인 작업 (색인)

같은 폴더에 `profile.md` 가 있으면 이어서 읽는다. 프로필이 이 스킬에 더한 규칙이고, 이 문서와 다르면 그쪽이 우선한다.

번들 `paseo-plugin` 스킬을 줄인 색인이다. 세부 계약은 아래 원문에서 필요한 절만 읽는다. 원문과 이 색인이 다르면 원문이 맞다.

## 원문 찾기

- 번들 스킬 원문: `~/.claude/skills/paseo-plugin/SKILL.md`(Paseo 가 업데이트마다 덮어씀). 절 목록은
  `rg -n '^##' ~/.claude/skills/paseo-plugin/SKILL.md` 로 보고, 필요한 절만 `Read` 의 offset·limit 로 읽는다. 통째로 읽지 않는다.
- 공식 문서(설치 버전 기준): `V=$(paseo --version)` 뒤 `git -C ~/.cache/paseo-src show v$V:public-docs/plugins/<문서>.md`.
  문서: `reference.md`(클라이언트 기여·SDK·RPC·CLI·로드 실패), `hooks.md`(훅·페이로드·에이전트 도구·MCP), `sidebar-views.md`, `providers.md`, `migration.md`.
  긴 문서는 `| rg -n '^#'` 로 목차를 보고 해당 절만 `sed -n` 으로 읽는다. 태그가 없으면 `git -C ~/.cache/paseo-src fetch -q --tags origin`.
- 예제: `git -C ~/.cache/paseo-src show v$V:plugin-examples/<예제>/<파일>`(목록은 `git ls-tree --name-only v$V plugin-examples/`).
- Paseo 앱 번들(app.asar·빌드 js)은 뒤지지 않는다. 같은 코드가 `~/.cache/paseo-src` 에 있다.

## 어느 절을 읽나

| 하려는 일 | 번들 원문 절 | 공식 문서 |
|---|---|---|
| 어떤 등록 함수를 쓸지 고르기 | `### Client contributions`, `### Server contributions` | reference |
| 워크스페이스·에이전트 패널 | `### Add a workspace panel` | reference > Workspace panels |
| 화면 + 사이드바 항목 | `### Add a screen and a sidebar item` | reference > Screens and sidebar items |
| 컴포저 컨트롤·필 | `### Add a composer control`, `### Add a composer pill` | reference > Composer items/pills |
| 채팅 하단 카드 | `### Add a chat footer item` | reference > Chat footer items |
| 사이드바 뷰 | `### Control a plugin sidebar view` | sidebar-views |
| RPC·구독(데몬 쪽 동작) | `## Add daemon-side behavior` | reference > plugin-specific backend behavior |
| 훅·시스템 프롬프트·도구·MCP | `## Hook into agent and workspace operations` | hooks |
| 리로드 실패·증상별 원인 | `## Install, reload, and debug`, `## Verify the outcome` | reference > load failures |

## 자주 깨지는 규칙 (원문 요약)

- 런타임 경계: `index.client.tsx`+`client/` 는 앱, `index.server.ts`+`server/` 는 데몬 하위 프로세스, `shared/` 는 Zod 계약과 순수 값만.
  클라이언트는 `server/`·`node:` 를, 서버는 `client/`·React 를 import 하지 못한다(타입·전이 import 포함). 루트에 코드 모듈을 두면 컴파일 에러.
- 클라이언트 import 허용: `@getpaseo/plugin`, `/client`, `/client/ui`, `react`, `react-native`, `@tanstack/react-query`, `zod` 뿐. Paseo 내부나 `@getpaseo/plugin/client/host` 는 import 하지 않는다.
- 클라이언트 UI 는 모바일에서도 돈다: React Native 원시 요소(`View`·`Text`·`Pressable`·`ScrollView`·`TextInput`)만 쓰고 HTML 요소·`className`·`onClick`·DOM 전역은 웹 전용 모듈(`client/web.ts`, 이 레포는 `client/image-nav.ts` 처럼 기능별로 나눈 모듈도 있다)에서 `Platform.OS === "web"` 으로 막아서만 쓴다. 끝내기 전 원문 `## Write client UI that works on every platform` 의 `rg` 감사 명령을 돌리고, 이번에 고친 파일에서 막지 않고 쓴 것을 고친다.
- 색은 모두 `theme.colors`(`foreground`·`foregroundMuted`·`surface0`), 글자 크기는 `theme.fontSize?.base ?? 14` 처럼 폴백을 둔다. 아이콘은 Lucide 이름 문자열(모르는 이름이면 `SidebarRow` 가 throw).
- 데이터: 워크스페이스·에이전트 상태는 `useWorkspace`·`useAgent`(필요한 필드만 selector), Paseo 동작은 `usePaseo()`. RPC 는 Paseo 가 안 하는 일(파일·셸·외부 API)에만.
  에이전트에 메시지를 보낼 때 진행 중인 턴을 끊지 않으려면 `send(msg, { activeTurnBehavior: "queue" })`(기본은 interrupt).
- 훅: `server.addHook(name, async handler)` 만 쓴다(`server.on`·`server.before` 는 폐기, 보이면 옮긴다). 기다리는 훅은 30초를 넘기거나 throw 하면 작업이 실패한다.
  `agent.open.before` 안에서 열리는 그 에이전트에 대한 쓰기(`setMetadata` 등)를 await 하지 않는다(타임아웃). 저장돼야 할 설정은 `agent.create.before` 에.
  `agent.open.before` 훅이 있는 플러그인을 리로드하면 열린 에이전트가 다음 프롬프트에 다시 열린다(캐시를 다시 쓰므로 리로드는 묶는다).
- `paseo-plugin.json` 의 `requirements.paseo` 는 새 API 를 쓸 때만 원문 reference 가 밝힌 버전으로 올린다. 기억으로 쓰지 않는다.

## 이 레포의 작업 순서

1. core 에서 `npm run check:paseo`(프로필 확장까지 볼 때는 뒤에 `-- <프로필 폴더>`)를 돌린다. `verify.sh` 는 `apps`·`packages` 만 찾아 여기서는 쓸 수 없다.
2. 실행 중인 것은 `agent-core apply` 가 조립한 `~/.local/share/agent-core/paseo/<id>` 다(디렉터리 설치). 설치본이 아니라 core 나 프로필의 `paseo/<id>` 를 고치고 `apply` 한다. 적용은 작업 단위가 끝날 때(또는 화면 확인이 필요할 때) `~/.claude/scripts/plugin-reload.sh <id…>` 로 한 번만 한다(`paseo plugin reload` 를 하고 그 뒤에 난 데몬 오류와 앱 화면 오류를 보여 준다). 데몬은 재시작하지 않는다.
3. `running` 이어도 화면 코드는 깨져 있을 수 있다. 고친 화면이 열린 뒤 `~/.claude/scripts/plugin-reload.sh --since <분>` 으로 앱 화면 오류가 없는지 본다. `paseo plugin ls` 로 `running` 과 에러 없음을 확인하고, 실패하면 `paseo plugin logs <id>` 를 읽는다. 화면은 직접(screencapture·`~/.paseo/daemon.log`) 확인한다.
4. 세션 에이전트가 쓸 기능을 바꾸면 core `paseo/AGENT-GUIDE.md`(프로필 전용 화면은 프로필의 같은 파일), 사람용 설명은 그 플러그인의 `OVERVIEW.md` 를 함께 고친다.
