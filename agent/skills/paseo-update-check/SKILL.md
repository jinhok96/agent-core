---
name: paseo-update-check
description: Paseo 새 버전의 변경사항을 우리 Paseo 플러그인(플러그인 레포의 플러그인 전부)과 대조해 깨질 것·따라 바꿀 것·개선 기회를 보고하고, 승인한 것만 반영한다. "Paseo 업데이트 체크", "Paseo 새 버전 나왔어", "Paseo 업데이트하려고 해", "/paseo-update-check" 같은 요청에 쓴다.
---

# Paseo 업데이트 체크

같은 폴더에 `profile.md` 가 있으면 이어서 읽는다. 프로필이 이 스킬에 더한 규칙이고, 이 문서와 다르면 그쪽이 우선한다.

우리 플러그인이 마지막으로 맞춰진 Paseo 버전은 플러그인 레포(core) 루트 `package.json` 의 `@getpaseo/plugin` 버전이다.
그 버전부터 대상 버전(기본: 최신 릴리스)까지의 변경을 모아, 우리 플러그인에 닿는 것만 골라 보고한다.
업데이트 전에 돌려도 되고(무엇이 바뀌는지 미리 보기) 업데이트 후에 돌려도 된다(5절 반영까지).

보통은 자동으로 시작된다. launchd 자동 업데이트 작업이 1시간마다
`~/.claude/scripts/paseo-auto-update/update.sh` 를 돌려, 조건이 맞으면 Paseo 를 업데이트하고 이 스킬을 실행할 세션을 띄운다
(로그 `~/Library/Logs/paseo-auto-update.log`). 그렇게 띄워진 세션이면 사용자가 자리에 없을 수 있으니
4절 질문까지 마치고 기다린다.

## 1. 변경 수집

```bash
out=$(PASEO_PLUGINS=<플러그인 레포> ~/.claude/skills/paseo-update-check/collect.sh)      # 또는 collect.sh <from> <to>
cat "$out/SUMMARY.txt"
```

`from` 과 `to` 가 같으면 새 릴리스가 없는 것이다. 그렇게 한 줄 보고하고 끝낸다.

출력 폴더 내용:
- `release-notes.md`: 구간 안 모든 릴리스 노트
- `sdk.diff`: `packages/plugin/src` (플러그인 SDK 계약)
- `plugin-docs.diff`: `public-docs/plugins`, `docs/plugins.md`
- `design.diff`: `docs/design.md` (dispatch-board 가 따르는 디자인 규칙)
- `claude-usage-source.diff`: claude-usage-labels 가 복사한 내장 원본
- `app-usage.diff`: 앱의 사이드바 사용량 표시
- `cli.stat`, `plugin-examples.stat`: 변경 파일 목록만
- `touchpoints.txt`: 우리 플러그인이 쓰는 SDK 이름·hook·CLI 명령

### 패치노트 먼저 보고

대조를 시작하기 전에 `release-notes.md` 를 읽고 무엇이 바뀌었는지부터 사용자에게 보고한다.
우리 플러그인과 관계없는 항목도 모두 넣는다. 대조 결과(4절)와 섞지 않는다.

- 첫 줄: `Paseo <from> → <to> 패치노트` 와 구간 안 릴리스 목록.
- 버전마다 새 기능·개선·버그 수정으로 나눠 항목 하나를 한국어 한 줄로 쓴다. 항목이 없는 칸은 생략한다.
- 사용자가 앱에서 바로 느낄 변화(새 화면·단축키·설정·동작 변경)는 앞에 둔다. 내부 리팩터링·빌드·의존성 항목은 버전마다 한 줄로 묶는다.
- 릴리스 노트 원문의 PR 번호는 `#1234` 로 남긴다.

### 써 볼 만한 것 고르기

패치노트에서 사용자가 직접 켜거나 써 볼 수 있는 항목(새 기능·설정·단축키·명령, 체감할 동작 변경)을 개수 제한 없이 전부 고른다.
사용자는 쓸 만한 새 기능은 일단 써 보는 편이니 애매하면 넣는다. 버그 수정·내부 변경은 넣지 않는다.
고른 항목은 4절에서 플러그인 수정 질문 다음에 묻는다(대조 전에 물으면 사용자가 자리에 없을 때 대조까지 멈춘다).

## 2. 대조

1. `release-notes.md` 를 전부 읽는다. 플러그인·사이드바·보드·세션·사용량·hook·CLI·디자인에 관한 항목만 후보로 남긴다.
2. `touchpoints.txt` 의 이름이 `sdk.diff` 에서 지워졌거나 시그니처가 바뀌었는지 찾는다(`rg -n '^-.*\b<이름>\b'`).
   diff 가 길면 이름 단위로 찾고 통째로 읽지 않는다.
3. `claude-usage-source.diff` 가 비어 있지 않으면 claude-usage-labels 의 복사본을 갱신해야 한다.
4. `cli.stat` 에 `touchpoints.txt` 「부르는 paseo CLI」의 명령 파일이 있으면 해당 파일 diff 를 `git -C ~/.cache/paseo-src diff v<from> v<to> -- <파일>` 로 본다.
5. 아래 「알려진 우회」 각각에 대해, 새 버전이 그 제약을 풀었는지(새 API·새 옵션·버그 수정) 확인한다. 풀었으면 개선 기회다.
6. 판정이 애매한 항목은 PR 링크를 열어 확인한다(`gh pr view <번호> -R getpaseo/paseo`).

## 3. 알려진 우회 (새 버전이 풀었는지 볼 것)

- claude-usage-labels: 내장 `claude-usage-source` 를 통째로 복사해 `shortLabel` 만 바꾼다. 내장 소스나 SDK가 라벨·초기화 시각 표시를 지원하면 복사본을 버린다.
- claude-usage-labels: 복사본 `server/usage.ts` 에 키체인 메모리 캐시(`keychainCache`·`forgetKeychain`) 패치가 있다. 복사본을 갱신할 때 다시 넣는다. 0.20.3 부터 discover 가 계정 이름을 fetch 때만 얻어, `index.server.ts` 가 내장 소스 보고서의 계정 이름을 빌려 쓴다. 내장 소스가 이름을 discover 에서 주면 걷어낸다.
- 사이드바 사용량 막대 간격(`METER_GAP`)은 앱 상수라 못 바꾼다. 좁으면 압축 표시로 `19:00` 같은 라벨이 사라진다.
- dispatch-board: 플러그인 화면에서 RN `Animated`·`animationKeyframes` 가 반영되지 않아 `client/web.ts` 가 Web Animations API 로 움직임을 건다.
- dispatch-board: 사이드바 뷰에서 `useAgent`/`useWorkspace` 에 id 문자열 대신 ref 를 넘겨야 한다.
- dispatch-board: Paseo 「확인 필요」(requiresAttention)가 세션을 열면 지워져 서버가 pendingPermissions 로 답 대기 세션을 따로 센다.
- dispatch-board: 탭 닫기가 세션 보관이라 플러그인이 세션 단위 보관을 되살린다.
- dispatch-board: SDK `TextInput` 에 포커스 스타일이 없어 입력창마다 onFocus 로 테두리를 칠한다.
- dispatch-board: 플러그인 `PluginAgentSnapshot` 에 `waitingOn` 이 없어 「기다리는 중」을 `backgroundWork.count` + 진행 중인 하위 세션 수로 판정한다(`client/ui.tsx` agentState, `client/session.tsx`). SDK 스냅샷에 `waitingOn` 이 생기면 그것을 쓴다.
- dispatch-board: 채팅 이미지를 확대하면 「이미지를 불러올 수 없습니다」가 뜨는 앱 버그(쓰는 중인 blob URL 을 폐기) 때문에 `client/image-blob-keep.ts` 가 `URL.revokeObjectURL` 을 감싸 폐기를 미룬다. `packages/app/src/assistant-image/acquisition-cache.ts`·`components/markdown/images.ts` 가 고쳐졌으면 이 모듈을 지운다.
- session-keeper: 세션 목록과 사용량은 `paseo ls -g --json`·`paseo usage --agent <id> --json`, 캐시 유지 핑은 `paseo send` CLI 로 한다(핑 직전 상태와 읽음 표시만 `server.paseo`). `--json` 출력 형식이 바뀌면 깨진다.
- dispatch-board(`server/agent-store.ts`)·usage-log(`server/sessions.ts`)·Stop 훅(훅 소스 `stop.rs`)·memory-dream(`prepare.py`): 플러그인 API 에 Claude 세션 id 가 없고 훅·스크립트는 API 를 못 써서 `~/.paseo/paseo.db`(0.23 부터)를 읽기 전용으로 직접 읽는다. `agents`·`workspaces` 표의 구조(`record_json`)가 바뀌면 깨지고 타입 검사로는 안 드러나므로, 업데이트마다 `sqlite3 -readonly ~/.paseo/paseo.db ".schema agents" ".schema workspaces"` 로 본다.
- GPUI 네이티브 앱(`/Applications/Paseo GPUI.app`, nightly 릴리스에만 있고 수동 업데이트): 시험에서 플러그인 화면 대부분은 떴지만 `HtmlFrame` 과 mermaid 가 자리 표시 문구뿐이라 시안·질문 폼·HTML 미리보기·통계 차트가 안 된다. `git -C ~/.cache/paseo-src show v<to>:packages/app/src/html-frame/index.gpui.tsx` 에 「not available in the GPUI build yet」 이 없어졌으면 사용자에게 알리고 새 nightly 로 다시 시험할지 묻는다.

이 목록에 없는 우회를 새로 만들면 여기에 한 줄 추가한다.

## 4. 보고

결론 한 줄(업데이트해도 되는지) 다음에 플러그인별로 쓴다. 해당 없는 칸은 생략한다.

- 깨질 것: 업데이트하면 동작이 망가지는 것. 근거(릴리스 노트·PR 링크)와 우리 쪽 `파일:줄`.
- 따라 바꿀 것: 깨지진 않지만 맞춰야 하는 것(복사본 갱신, 디자인 규칙 변경, deprecated API).
- 개선 기회: 새 기능으로 우회를 걷어내거나 UI를 낫게 할 수 있는 것.

그다음 AskUserQuestion(multiSelect)으로 두 번 나눠, 아래 순서로 묻는다. 묻기 전에는 코드·설정을 고치지 않는다.
두 질문 모두 개수 제한 없이 후보를 전부 낸다. 질문 하나에 선택지가 4개까지라 넘치면 같은 호출에 질문을 나눠 담고(호출당 질문 4개), 그래도 넘치면 호출을 이어서 한다.

1. 플러그인 수정: 깨질 것·따라 바꿀 것·개선 기회. 없으면 건너뛴다.
2. 써 볼 기능: 1절 「써 볼 만한 것 고르기」 항목. 선택지 설명에 무엇이 되는지와 켜는 방법을 한 줄로 쓴다. 없으면 건너뛴다.

써 볼 기능은 플러그인 수정(5절)을 마친 뒤 처리한다. 에이전트가 켤 수 있는 설정·명령은 직접 켜고 앱에서 동작을 확인한 뒤 결과를 보고한다.
사용자가 손으로 해야 하는 것(단축키·화면 조작)은 순서대로 쓰는 법을 짧게 안내한다.

## 5. 반영 (업데이트 후, 승인한 항목만)

1. 앱이 대상 버전인지 확인한다: `paseo --version`. 아직이면 업데이트를 먼저 하라고 하고 멈춘다.
2. 플러그인 레포와 프로필은 원본 체크아웃이 아니라 `origin` 의 기본 브랜치에서 딴 워크트리에서 고친다. 플러그인 레포 루트 `package.json` 의 `@getpaseo/plugin` 과 `check:paseo` 의 `@getpaseo/server` 를 대상 버전으로 올리고 `npm install --ignore-scripts`, `npm run check:paseo` 를 돌린다.
3. 승인한 항목을 고친다. 복사본 갱신은 `cp` 로 원본을 다시 복사한 뒤 `server/usage.ts` 에 키체인 캐시 패치(3절)를 다시 넣고 `index.server.ts` 를 손본다(우리가 만든 `server/usage-alerts.ts`·`server/daemon-link.ts` 는 그대로 둔다).
4. `npm run check:paseo -- <프로필 워크트리>` 를 통과하면 플러그인 레포를 커밋·푸시해 PR 을 열고, 프로필 워크트리에서 `agent-core pin --profile <프로필 워크트리> <그 커밋>` 으로 core 버전을 올려 프로필 PR 을 연다. 머지할지 묻고, 승인받아 머지하면 두 원본 체크아웃에서 `git pull --ff-only` 한 뒤 `agent-core apply` 로 설치하고 `~/.claude/scripts/plugin-reload.sh <id…>` 후 `paseo plugin ls` 에서 STATUS 가 running 이고 ERROR 가 비었는지, `paseo plugin logs <id>` 에 에러가 없는지 본다.
5. 화면이 바뀌는 수정은 `screencapture` 로 직접 확인한다.
6. 반영을 하나도 안 했어도 검토를 마쳤으면 2번의 버전은 올려 PR 로 넣는다. 다음 체크가 이 버전부터 본다.
