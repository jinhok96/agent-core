# Paseo 플러그인

`paseo/<id>/` 하나가 플러그인 하나입니다. `agent-core apply` 가 프로필의 확장과 공용 모듈을 합쳐 `~/.local/share/agent-core/paseo/<id>` 에 설치합니다.
소스 폴더에는 만들어지는 파일이 없으므로 그대로 등록하지 않습니다.
화면과 기능을 세션 에이전트가 다루는 방법은 [AGENT-GUIDE.md](AGENT-GUIDE.md) 에 있습니다.

## 만들어지는 파일

| 파일 | 내용 |
|---|---|
| `server/extensions.ts`, `client/extensions.ts`, `shared/extensions.ts` | 확장 목록 `extensions`. 확장이 없으면 빈 목록 |
| `server/core/config.ts` | 작은 모델 이름, 옮긴 데이터 위치, 이 플러그인의 설정(`SETTINGS`) |
| `server/core/data-path.ts` | `dataPath(server, "<플러그인 id>/<이름>")` |
| `server/core/system.ts` | 홈 폴더, PATH, 명령 실행처럼 운영체제마다 다른 것(「운영체제 차이」) |
| `server/core/small-model.ts` | `askSmallModel(지시, JSON 스키마, 글)`. `adapters/<서비스>/paseo/` 에서 옵니다 |
| `server/core/assistant.ts` | `wantsTools(request)`. 세션에 도구를 붙일지 정합니다. 사용자가 보는 세션과 파세오 봇 「몽실이」면 참이고, 그 밖의 숨은 세션이면 거짓입니다 |
| `tsconfig.json` | 플러그인에 없으면 `paseo/tsconfig.json` |

## 확장

프로필은 core 플러그인에 `paseo/<id>/{client,server,shared}/ext/<이름>/` 만 더할 수 있습니다. 설치해도 경로가 같아 import 를 쓴 그대로 둡니다.
Paseo 컴파일러가 `client/`·`server/`·`shared/` 밖의 코드를 거절해서, 확장 하나를 한 폴더에 모으지 않고 이렇게 나눕니다.

- 확장을 받는 플러그인은 `server/extension.ts`·`client/extension.ts` 에 확장의 타입을 `Extension` 으로 내보내고, 진입점에서 `extensions` 를 부릅니다. 둘 중 있는 쪽만 확장을 받습니다.
- 확장은 `server/ext/<이름>/index.ts`, `client/ext/<이름>/index.tsx` 에서 그 타입의 값을 default 로 내보냅니다.
- 화면과 서버가 같이 쓰는 값만 받는 플러그인은 `shared/extension.ts` 에 타입을 두고, `shared/extensions.ts` 의 `extensions` 를 읽습니다. 확장은 `shared/ext/<이름>/index.ts` 입니다. `ab-browser` 의 디자인 시스템이 그 예입니다.
- 이름 순서로 부릅니다. 확장이 던지면 플러그인 전체가 뜨지 않습니다.
- 예시는 `examples/profile/paseo/file-preview` 와 `ab-browser` 입니다.

## 데이터와 설정

- 데이터 경로를 직접 적지 않고 `dataPath` 로 받습니다. 기본은 Paseo 가 주는 `<PASEO_HOME>/plugin-data/<id>/<이름>` 이고, `paseo.data` 가 이름마다 다른 자리를 정합니다. 폴더는 쓰는 쪽이 만듭니다.
- 훅이나 다른 플러그인이 정해진 자리에서 읽는 파일만 `dataPath` 의 세 번째 인자로 그 자리를 기본값으로 줍니다. 데몬 폴더의 파일(`config.json`, `paseo.db`)은 `paseoHome(server)` 아래에서 찾습니다.
- 레포 이름·주소·기기 값처럼 쓰는 곳마다 다른 것은 `SETTINGS` 를 zod 로 읽습니다. 화면에 필요하면 RPC 로 넘깁니다.
- 작은 모델은 `askSmallModel` 로만 부릅니다.

```json
{ "paseo": {
  "data": { "file-preview/log.jsonl": "~/logs/preview.jsonl" },
  "settings": { "file-preview": { "remoteHost": "<다른 기기에서 이 컴퓨터로 닿는 주소>" } }
} }
```

프로필의 `profile.json` 이나 기기 설정에 적고, 바꾼 뒤 `apply` 와 `paseo plugin reload <id>` 를 합니다.

## 의존성과 빌드

- 타입 검사에만 쓰는 패키지는 레포 루트 `package.json` 의 `devDependencies` 에 둡니다. `zod`·`react`·`@getpaseo/plugin` 은 Paseo 가 주므로 설치본에는 `node_modules` 가 없습니다.
  Paseo 가 주지 않는 패키지(`@getpaseo/client` 등)는 `import type` 만 해도 설치본에서 빌드가 실패합니다. 타입은 `PluginServerContext` 에서 꺼내거나 직접 적습니다.
- 실행에 패키지나 만든 파일이 필요하면 플러그인에 `package.json` 과 `package-lock.json` 을 두고 `paseo-plugin.json` 의 `build` 에 명령을 적습니다. 예: `[["npm", "ci", "--omit=dev"], ["node", "editor/build.mjs"]]`.
  Paseo 는 폴더로 등록한 플러그인의 `build` 를 돌리지 않으므로 `apply` 가 그 플러그인이 바뀌었을 때 돌립니다.

## 운영체제 차이

macOS·Linux·Windows 의 차이는 `server/core/system.ts`(원본 `_shared/server/system.ts`)가 맡습니다. 플러그인은 `process.env.HOME`·`PATH`·`child_process` 를 직접 쓰지 않습니다.

| 이름 | 쓰는 때 |
|---|---|
| `run(명령, 인자, { cwd, env, input, timeout, maxBuffer })` | 명령을 돌려 표준 출력을 받습니다. Windows 의 `.cmd`(npm·paseo 등)도 이름만으로 부릅니다. `gh` 는 레포 소유자에 맞는 계정으로 부르는 래퍼가 먼저 걸립니다 |
| `childEnv(더할 값)`, `PATH` | 오래 도는 명령을 `@getpaseo/plugin/server` 의 `spawnProcess` 로 직접 띄울 때의 `env`. `{ ...process.env, PATH }` 는 Windows 에서 `Path` 와 `PATH` 가 함께 남으므로 쓰지 않습니다 |
| `PASEO` | `paseo` CLI 의 경로. `run(PASEO, ["ls"])` |
| `loginShell(명령)` | 사용자의 로그인 셸로 돌릴 `[실행 파일, 인자]`. Windows 는 Git Bash 입니다. `run(...(await loginShell("npm test")), { cwd })` |
| `HOME`, `expandHome(경로)` | 홈 폴더와 앞의 `~` |
| `isInside(경로, 폴더)` | 폴더 안의 경로인지. Windows 의 구분자와 대소문자 차이를 맞춥니다 |
| `rename(원래, 새)` | 다 쓴 임시 파일을 제자리에 바꿔 끼울 때. Windows 에서 다른 프로그램이 잠깐 잡은 파일을 기다립니다 |
| `WINDOWS` | 위의 것으로 되지 않는 분기 |

- macOS·Linux 의 `run` 은 `execFile` 그대로입니다. `PATH` 에 `/usr/sbin`·`/sbin` 은 없으므로 `lsof` 처럼 거기 있는 명령을 부르면 `env` 의 `PATH` 로 더합니다.
- `timeout` 이 지나면 macOS·Linux 는 띄운 프로세스만, Windows 는 그 아래 프로세스까지 끕니다. 셸로 돌린 명령의 하위 프로세스까지 꺼야 하면 `spawnProcess` 로 직접 띄워 그룹을 끕니다.
- Windows 에서 `.cmd` 에 줄바꿈이 든 인자를 넘기면 `run` 이 던집니다. 긴 글은 `input` 이나 파일로 넘깁니다.
- 경로를 `/` 로 자르거나 이어 붙이지 않고 `node:path` 로 다룹니다. 화면 코드는 서버가 준 경로에 `\` 가 있을 수 있다고 봅니다.

## 여러 호스트

앱이 여러 호스트에 붙어 있으면 같은 플러그인이 호스트마다 따로 돕니다. 사이드바 맨 위의 「호스트 전환」(dispatch-board)으로 한 호스트를 고르면 Paseo 의 사이드바가 그 호스트로 고정되고,
`client/core/pinned-host.ts`(원본 `_shared/client/pinned-host.ts`)가 다른 호스트의 것을 숨깁니다. 고정하지 않았거나 호스트가 하나면 아무것도 바뀌지 않습니다. 휴대폰 앱에서는 연결돼 있고 워크스페이스가 있는 호스트만 고를 수 있습니다.

- 사이드바나 화면 전체에 나오는 것(사이드바 항목·뷰, 떠다니는 버튼, 알림음)이 있는 플러그인은 진입점을 `export default (client) => whileShown(client, contribute)` 로 내보냅니다. Paseo 는 호스트가 없는 화면에서 사이드바 항목을 첫 호스트의 것으로 그리기 때문입니다.
- `whileShown` 은 다른 호스트로 고정되면 `contribute` 가 돌려준 함수를 부르고 등록한 것을 모두 뺍니다. 돌아오면 같은 모듈에서 다시 부르므로 두 번 불러도 되게 씁니다.
- 워크스페이스와 세션 안에만 붙는 플러그인(`ab-browser`·`run-terminal` 등)은 감싸지 않습니다. 그 호스트의 화면에서만 나오고, 내리면 숨은 호스트의 세션이 쓰던 브라우저 탭과 실행이 끊깁니다.
- 세션·워크스페이스·프로젝트·터미널 목록은 `@getpaseo/plugin/client` 대신 `client/core/hosts.ts` 의 `useAgents`·`useWorkspaces`·`useProjects`·`useTerminals` 로 읽습니다.

## 확인

```bash
npm ci --ignore-scripts
npm run check:paseo                    # core 만, core + 예시 프로필
npm run check:paseo -- ../my-profile   # core 작업 트리 + 그 프로필
```

조립한 결과마다 타입 검사(`editor/`·`terminal/` 처럼 따로 `tsconfig.json` 이 있는 폴더 포함)와 레포 밖에 복사한 실제 Paseo 컴파일을 하고, 진입점을 한 번 불러 등록한 것을 보여 줍니다.
그 뒤 core 의 조립 결과로 `test/paseo/` 의 서버 테스트를 돌립니다. 도우미를 쓰는 서버 코드는 조립해야 불러올 수 있으므로 테스트를 여기에 둡니다(`setup.mjs` 의 `load`·`command`).
