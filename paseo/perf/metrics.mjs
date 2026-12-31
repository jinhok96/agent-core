// 지표 정의 한곳. 목표는 ~/.claude/dispatch/plugin-perf.md 의 표를 옮긴 것이다. 값이 target 이하면 통과다.
// target 이 null 이면 판정하지 않고 note(「참고」 등)를 적는다. 실패로도 세지 않는다.
// noise: 같은 코드로 두 번 잴 때 이 폭(단위 그대로) 안의 차이는 나빠진 것으로 보지 않는다(값이 작아 비율로 보면 크게 흔들리는 지표용).
const m = (id, area, name, unit, target, noise = 0, note) => ({ id, area, name, unit, target, noise, note });

export const METRICS = [
  m("a.click.first", "A", "세션 줄 클릭, 처음 여는 세션: 누른 때부터 대화가 보일 때까지 p95", "ms", 240, 10),
  m("a.click.first.bare", "A", "위와 같은 클릭, 플러그인 없는 앱", "ms", null, 0, "참고"),
  m("a.click.again", "A", "세션 줄 클릭, 이미 연 세션: 누른 때부터 대화가 보일 때까지 p95", "ms", 180, 10),
  m("a.click.again.bare", "A", "위와 같은 클릭, 플러그인 없는 앱", "ms", null, 0, "참고"),
  m("a.board.open", "A", "보드 열기: 카드가 보일 때까지 p95", "ms", 110, 10),
  m("a.menu.open", "A", "카드 메뉴 열기: 메뉴가 보일 때까지 p95", "ms", 100, 10),
  m("a.change.js", "A", "세션 상태 변화 1건에 도는 플러그인 코드 JS p95", "ms", 8, 1.5),
  m("a.change.js.all", "A", "세션 상태 변화 1건에 플러그인이 늘린 JS 전체(본체·GC 포함) p95", "ms", null, 0, "참고"),
  m("a.change.rows", "A", "상태 변화 1건에 다시 그린 줄 중 그 줄·상위 줄이 아닌 줄 수(최대)", "줄", 0),
  m("a.change.dup", "A", "상태 변화 1건의 같은 RPC 중복 호출(최대)", "회", 0),
  m("a.long", "A", "플러그인이 원인인 200ms 이상 긴 작업", "건", 0),
  m("a.rpc", "A", "RPC 처리 p95(가장 느린 RPC)", "ms", 100, 20),
  m("a.reload", "A", "리로드 직후 첫 RPC p95", "ms", 300, 40),
  m("a.idle", "A", "쉬는 CPU: dispatch-board 화면", "%", 0.5, 0.05),

  m("b.rpc", "B", "RPC 처리 p95(가장 느린 RPC)", "ms", 100, 5),
  m("b.change.dup", "B", "상태 변화 1건의 같은 RPC 중복 호출(최대)", "회", 0),
  m("b.reload", "B", "리로드 직후 첫 RPC p95", "ms", 300, 40),
  m("b.memory", "B", "dispatch-board 프로세스 끝 footprint(3시간 분량의 일을 몰아 한 뒤)", "MB", 80, 5),
  m("b.idle", "B", "쉬는 CPU: dispatch-board·session-keeper 프로세스 + session-keeper 화면", "%", 0.5, 0.05),

  m("c.type.js", "C", "작성창 글자 하나에 플러그인이 늘린 JS p95", "ms", 4, 1),
  m("c.card.first", "C", "처음 띄우는 시안 카드: 도착해 조작 가능할 때까지 p95", "ms", 200, 15),
  m("c.card.again", "C", "다시 띄우는 시안 카드: 도착해 조작 가능할 때까지 p95", "ms", 200, 15),
  m("c.card.other", "C", "폼·플레이그라운드 카드: 도착해 조작 가능할 때까지 p95(느린 쪽)", "ms", 200, 15),
  m("c.stream", "C", "답변 스트리밍 중 플러그인이 늘린 JS 비중", "%", 1, 0.5),
  m("c.leak", "C", "열고 닫기 20회 뒤 남은 구독·타이머·리스너·관찰자·분리 DOM", "개", 0),
  m("c.long", "C", "플러그인이 원인인 200ms 이상 긴 작업", "건", 0),
  m("c.idle", "C", "쉬는 CPU: composer-send 화면", "%", 0.5, 0.05),

  m("e.browser.open", "E", "브라우저 탭 열기: 빈 첫 화면이 보일 때까지 p95", "ms", 500, 20),
  m("e.html", "E", "html-file.read 처리 p95", "ms", 100, 5),
  m("e.rpc", "E", "그 밖의 RPC 처리 p95(가장 느린 RPC)", "ms", 100, 5),
  m("e.reload", "E", "리로드 직후 첫 RPC p95(가장 느린 플러그인)", "ms", 300, 40),
  m("e.leak", "E", "열고 닫기 20회 뒤 남은 webview·구독·타이머·리스너·관찰자·분리 DOM", "개", 0),
  m("e.long", "E", "플러그인이 원인인 200ms 이상 긴 작업", "건", 0),
  m("e.idle", "E", "쉬는 CPU: ab-browser·file-preview 화면 + 프로세스", "%", 0.5, 0.05),
];

/** 화면이 부른 플러그인 RPC 가 어느 영역 것인지(계획의 담당 파일 기준). 여기 없는 dispatch-board RPC 는 A 로 센다. */
const PLUGIN_AREA = { "session-keeper": "B", "composer-send": "C", "ab-browser": "E", "file-preview": "E" };
const OWNER = {
  B: ["sessions.archived-ids", "sessions.archived", "sessions.pending", "sessions.archive", "sessions.unarchive", "sessions.seen", "sessions.clear-attention", "sessions.auto-resume-off", "sessions.schedule-resume", "schedules.list", "schedules.inspect", "automations.list", "calendar.list"],
  C: ["ask-form.submit", "design-pick.submit", "playground.read", "playground.send", "ui-diff.results"],
  E: ["html-file.read", "tailscale.status", "dev-servers.list"],
};
export const areaOf = ({ plugin, method }) => PLUGIN_AREA[plugin] ?? Object.keys(OWNER).find((area) => OWNER[area].includes(method)) ?? "A";
