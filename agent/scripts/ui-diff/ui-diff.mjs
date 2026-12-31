#!/usr/bin/env node
// ui-diff: 같은 시나리오를 전·후 서버에서 헤드리스 Chrome 으로 돌려
// 화면 내용(텍스트·링크·입력칸·선택지·ARIA 상태·글자 스타일)·레이아웃 넘침·픽셀·콘솔 에러·4xx/5xx·서버 로그·백엔드 쓰기 차이를 낸다.
// 의존성 없음(Node 26 내장 WebSocket + 시스템 Chrome + diff).
//
// 사용: node ui-diff.mjs <config.json> [출력 폴더]
// 비밀값(로그인 이메일·비밀번호)은 config 에 "$UIDIFF_PASSWORD" 처럼 환경변수 이름으로만 적는다. 값은 명령줄에 쓰지 않는다 —
//   `UIDIFF_PASSWORD=… node …` 는 그 셸(zsh -c "…")의 명령줄이 `ps` 에 평문으로 보인다. 값은 파일에도 적지 않고
//   Paseo `secrets_run` 의 secrets 에 이름을 넣어 환경변수로 받는다. 값은 CDP 로 입력칸에 넣고 Chrome·diff 인자로 넘기지 않는다.
//   환경변수가 비어 있으면 빈 값으로 로그인하지 않고 멈춘다. 비밀번호 입력칸 값은 보고에 ‹password› 로 남는다.
// 환경변수: UIDIFF_ONLY=<정규식> 시나리오 거르기 · UIDIFF_BASELINE=<이전 출력 폴더> 전 서버 대신 승인한 결과와 비교
//           UIDIFF_HIDE_SCROLLBARS=1 스크롤바 숨김(config.hideScrollbars 와 같다) · UIDIFF_CHROME=<Chrome 실행 파일>.
// 보기: 출력 폴더의 report.html 을 브라우저로 연다(전·후 나란히·슬라이더·차이, report-html.mjs). 모델은 report.md 만 읽는다.
//       실행마다 ~/.cache/ui-diff/runs.jsonl 에 출력 폴더·실행한 Paseo 세션(PASEO_AGENT_ID)·프로젝트(원본 레포 경로)·브랜치를 남긴다. Paseo 에서는 /ui-diff-view·⌘K 「화면 비교 열기」가 이 목록을 연다.
// 서버 기록: 두 서버를 `UIDIFF_RECORD=<파일> NODE_OPTIONS="--import <이 폴더>/record-writes.mjs"` 로 띄우고 config.record 에 그 파일을 적는다.
// 예시: example-basic.json(화면·모달·쓰기·로그인·팝업 건너뛰기·촬영 범위). 레포별 실제 예시는 그 레포 CLAUDE.local.md 가 가리키는 곳에 둔다.
//
// 같은 코드면 같은 결과가 나오도록 페이지가 읽는 시간원·입력을 모두 고정한다.
//   시계   페이지의 setTimeout·setInterval·rAF·requestIdleCallback·MessageChannel(React 스케줄러)·Date·performance.now 를
//          가상 시계로 바꾼다. 시계는 100ms 씩, "조용할 때"만 간다 — 네트워크·앱 스크립트 실행·읽는 중인 응답 본문이 없고,
//          실제 프레임을 하나 지나도(IntersectionObserver·ResizeObserver) DOM 이 그대로일 때. 틱 하나는 브라우저 작업 하나라
//          그 사이에 실제 프레임이 끼어들지 않는다. CSS·Web 애니메이션도 이 시계로 감고 찍기 직전 끝낸다(무한 반복은 처음 상태).
//          그 밖의 시간원: 움직이는 이미지는 첫 프레임만(Chrome 설정), 영상 재생 막음, 부드러운 스크롤은 즉시 이동,
//          img.decode()·Resource Timing(React 19 의 이미지 대기)·Math.random 고정. 자동 재생 캐러셀·카운트다운이 같은 시점에 멈춘다.
//   서버   요청마다 Date 는 시계 시작 시각, Math.random 은 요청 주소로 정한 씨앗(record-writes.mjs).
//   데이터 화면마다 "전" 첫 촬영의 백엔드 조회 응답(서버)과 외부 자원·이미지 최적화 응답(브라우저)을 기록해 "후"·재촬영에
//          그대로 돌려준다(기준 대비면 기준 결과의 것). dev 데이터 변경·백엔드 난수·느린 외부 이미지가 차이로 나오지 않는다.
//   격리   화면마다 새 브라우저 컨텍스트(로그인 쿠키만 복사) — 앞 화면의 localStorage·캐시가 뒤 화면에 새지 않는다.
//          서버 기록은 촬영 id 쿠키로 화면에 묶어 여러 화면을 동시에 찍는다.
//   환경   백엔드·외부 원본 연결 실패(시간 초과·연결 끊김·502/503/504)가 난 촬영은 다시 찍는다(같은 실패가 되풀이되면 멈춤).
//   잡음   연속 두 장이 같을 때까지 찍는다. 차이가 나면 같은 데이터로 한 번 더 찍어, 같은 쪽 두 촬영이 다른 픽셀은
//          불안정으로 빼고(보고에 영역 표시) 두 번 다 나온 차이만 남긴다.
// 동작(actions·login.actions 한 칸): click(글자·aria-label 또는 "css:선택자", nth) · type+into · key · goto · wait(가상 ms) · waitFor(선택자)
//   · scrollTo(y 또는 css 선택자, block(center)·scrollLeft(숫자·"end")) 문서를 그 위치로(선택자면 그 요소가 보이게, scrollLeft 면 그 요소 가로 스크롤도) 옮긴다.
//     scrollThrough 뒤 그 위치로 돌아와 찍는다 — capture "viewport" 와 함께 써서 문서 아래쪽 표의 가로 막대처럼 전체 촬영에 안 그려지는 것을 실제 그대로 찍는다
//   click 에 optional: true 면 대상이 timeoutMs(가상 시간, 기본 0) 안에 안 보일 때 건너뛴다(가끔 뜨는 프로모션 팝업 닫기).
// config 옵션(모두 선택):
//   hideScrollbars(false)       스크롤바 숨김(--hide-scrollbars). 기본은 보인다 — 2026-11-27 전 기본은 숨김이라, 그때 만든 기준 폴더와는
//                               막대(::-webkit-scrollbar 로 꾸민 막대·macOS 오버레이가 아닌 막대)와 그 폭만큼 좁아진 본문이 차이로 나온다
//   desktopScrollbars(false)    폭 768 미만도 데스크톱형 막대를 그린다(모바일 에뮬레이션을 꺼서 — 메타 viewport 축소도 꺼진다).
//                               기본 모바일 에뮬레이션은 오버레이 막대라 멈춘 화면에 막대가 없다(실기기와 같다)
//   fullPageMode("auto")        문서 전체 촬영 방식. auto 는 문서가 화면보다 길면 뷰포트를 문서 높이로 늘려 일반 캡처로 찍는다 — captureBeyondViewport 는
//                               안쪽 스크롤 상자(가로 스크롤 표 등)의 막대를 안 그리고 그 아래 내용도 실제 화면과 몇 px 어긋나게 찍는다(실측).
//                               늘리기 전·후 모든 요소 상자가 같을 때만 늘린 채 찍는다(그 결과가 화면 크기 일반 캡처와 위 화면 높이만큼 픽셀 동일함을 확인).
//                               하나라도 바뀌면(vh·dvh 높이·bottom 고정 요소 — 콘솔 레이아웃 min-h-[calc(100dvh-…)]·sticky LNB 포함) 되돌려
//                               captureBeyondViewport 로 찍고 보고서 그 줄에 「fullPage: beyondViewport 로 되돌림」과 원인 요소를 적는다.
//                               그 화면의 막대는 scrollTo + capture "viewport" 시나리오나 measure 숫자로 확인한다.
//                               페이지에 스타일·DOM 을 넣지 않는다 — 문서 세로 막대가 자리를 차지하는 화면은 늘리면 막대가 사라져 본문 폭이 바뀌므로
//                               되돌림이 되고 이유에 「문서 세로 막대 자리 변화」가 나온다.
//                               "beyondViewport" 면 늘 예전 방식(2026-11-27 전 기준 폴더와 맞출 때)
//   시나리오 cookies            { 이름: 값 }. 그 화면을 열 때 두 서버 호스트에 넣는 쿠키(로그인 쿠키 뒤). 쿠키로 정해지는 상태(최근 로그인 표시 등)를 찍는다
//   시나리오 measure            선택자 목록. 찍기 직전 각 요소의 scrollWidth·clientWidth·scrollHeight·clientHeight·offset−client(막대 두께)·scrollLeft·overflow 를
//                               보고서에 숫자로 적는다(막대가 있는지 픽셀 대신 DOM 으로 확인)
//   시나리오 capture            "viewport" 면 지금 스크롤 위치의 화면 크기만(일반 캡처 — 실제 화면 그대로), "element" 면 captureSelector 요소만 찍는다. 모달이 열리면 스크롤 잠금
//                               (html overflow hidden·body 100dvh)으로 문서 전체 촬영이 화면 높이로 잘린다 — 전·후 잠금 방식이 다르면 viewport 로
//                               크기를 맞추고, 화면보다 긴 모달은 element 로 찍는다(요소가 다 보일 때까지 뷰포트 높이를 maxHeight 까지 늘린다)
//   mask·maskText·ignoreText    가릴 요소(글자·픽셀 모두 제외)·가릴 글자 정규식·무시할 바뀜 정규식
//   시나리오 new(false)         전에 없는 신규 화면(새 모달·페이지). 후만 찍어 상태 「신규」로 남긴다(레이아웃 넘침·에러는 그대로 보고).
//                               기준 대비(UIDIFF_BASELINE)에서 기준 결과가 있으면 보통 화면처럼 비교한다
//   freezeTime                  페이지·서버 시계 시작 시각(기본 실행 시작 시각). 기준 결과와 비교하려면 시각 문자열로 고정한다
//   loadMs(3000)·actionMs(1000) 페이지를 연 뒤·동작 뒤 흘릴 가상 시간
//   writes·passWrites·ignoreWrites 쓰기 기본 모드(stub)·항상 실제로 보낼 경로(로그인·토큰)·비교에서 뺄 쓰기(조회 추적 등)
//   stubs(config·시나리오)       [{ method, path(정규식), status, body }]. 쓰기 스텁 응답. method "GET" 을 적은 것은 서버 조회도 그 응답으로 바꾼다
//                               (빈 목록처럼 dev 데이터로 못 만드는 상태. 전·후 같은 응답, 재생보다 먼저. 서버를 record-writes.mjs 로 띄워야 한다)
//   replay(true)                백엔드 조회 응답 기록·재생. 응답에 만료되는 서명 URL 이 있으면 false
//   ignoreRequests·ignoreLogs   4xx 비교에서 뺄 요청 URL(외부라 기다리기는 5초까지)·비교에서 뺄 서버 로그
//   scrollThrough(true)         찍기 전 처음 높이까지 스크롤해 늦게 뜨는 섹션을 띄운다
//   confirm(true)·parallel(4)   차이가 나면 다시 찍어 확인 · 동시에 찍을 화면 수(forward 쓰기 화면은 끝에 하나씩)
//   captureTimeoutMs(120000)·longRequestMs(5000)·maxHeight(6000)·pixelThreshold(24)  pixelThreshold 는 RGB 채널별 절대차 기준
//   diffThreshold·diffIncludeAntiAliasing(false)  diffThreshold(0~1, Chromatic 기본 0.063)를 주면 pixelThreshold 대신 YIQ 지각 색차로 재고
//                               안티에일리어싱 픽셀(글자·도형 가장자리의 반픽셀 밀림)은 뺀다. 1px 선·점 변경을 놓칠 수 있어 그때는 diffIncludeAntiAliasing
//                               또는 기본 비교를 쓴다. 휘도에 더 민감하고(회색 약 17단계 차) 파랑만 바뀐 색에는 덜 민감하다
//   subpixel(true)              1px 미만 밀림 제외. 차이가 난 32px 칸마다, 칸에 걸친 요소·글자 덩어리가 전·후에 다 있고 칠하는 모양(색·테두리·글꼴 등)이
//                               같으며 칸 안에서 그려지는 위치가 모두 1px 미만으로만 바뀌었으면 그 칸을 판정에서 빼고 보고에 따로 적는다(diff.png 파란색).
//                               1px 이상 움직임·글자·모양 변경이 하나라도 걸친 칸은 차이로 남긴다. 캔버스·영상 내용과 shadow DOM·iframe 안은 보지 못한다
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { WINDOWS, chromePath, winProcs } from '../host.mjs';
import { writeHtml } from './report-html.mjs';

const CHROME = process.env.UIDIFF_CHROME ?? chromePath();
const [configPath, outArg] = process.argv.slice(2);
if (!configPath) {
  console.error('usage: node ui-diff.mjs <config.json> [outDir]');
  process.exit(2);
}
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const outDir = resolve(outArg ?? 'ui-diff-out');
mkdirSync(outDir, { recursive: true });
const only = process.env.UIDIFF_ONLY ? new RegExp(process.env.UIDIFF_ONLY) : null;
const T0 = typeof config.freezeTime === 'string' ? Date.parse(config.freezeTime) : Date.now();
const STEP = 100;
const LOAD_MS = config.loadMs ?? 3000;
const ACTION_MS = config.actionMs ?? 1000;
const RUN = Date.now().toString(36);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// "$NAME" 은 환경변수 값으로 바꾼다. 비어 있으면 빈 값으로 로그인을 시도하지 않고 멈춘다.
// config 가 가리키는 비밀값은 시작할 때 읽어 두고 process.env 에서 지운다 — Chrome·diff 자식 프로세스 환경(ps -E)에 넘어가지 않게.
const secrets = new Map();
for (const [, k] of JSON.stringify(config).matchAll(/"\$(\w+)"/g)) {
  if (!secrets.has(k)) secrets.set(k, process.env[k]);
  delete process.env[k];
}
const env = (s) => {
  if (typeof s !== 'string' || !s.startsWith('$')) return s;
  if (!secrets.get(s.slice(1))) throw new Error(`환경변수 비어 있음: ${s.slice(1)} (Paseo secrets_run 의 secrets 에 이름을 넣어 돌리세요)`);
  return secrets.get(s.slice(1));
};
// 기다리지 않는 요청: dev 의 HMR·개발 도구 요청. 앱 청크(/_next/static)는 기다린다 — 청크가 오기 전에 시계가 가면 하이드레이션 시점이
// 실제 속도를 따라간다. config.ignoreRequests(채팅 위젯 등)는 4xx 비교에서만 빼고 기다리기는 한다(외부라 5초까지) — 안 기다리면 위젯이 뜨는 시점이 흔들린다.
const DEV_URL = [/webpack-hmr/, /__nextjs/, /hot-update/, /favicon/, /^data:/, /^blob:/, /^chrome/];
const IGNORE_URL = [...DEV_URL, ...(config.ignoreRequests ?? []).map((s) => new RegExp(s))];
const devUrl = (url) => DEV_URL.some((r) => r.test(url));
const ignored = (url) => IGNORE_URL.some((r) => r.test(url));
const normUrl = (url) => {
  try {
    const u = new URL(url);
    return u.hostname === 'localhost' ? `${u.pathname}${u.search}` : `${u.host}${u.pathname}`;
  } catch {
    return url;
  }
};

// ── Chrome · CDP ─────────────────────────────────────────────
const launchChrome = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-diff-'));
  // 움직이는 이미지(GIF·APNG·WebP)는 첫 프레임만 그린다(Chrome 접근성 설정 "애니메이션 안 함"). 재생은 실제 시간을 따른다.
  mkdirSync(join(dir, 'Default'));
  writeFileSync(join(dir, 'Default', 'Preferences'), JSON.stringify({ settings: { a11y: { animation_policy: 'none' } } }));
  // 래스터는 CPU 로 한다. GPU 래스터는 captureBeyondViewport 로 찍을 때마다 축소한 이미지의 픽셀이 11~32 씩 갈렸다(실측).
  // --disable-gpu 는 WebGL 까지 꺼져(AiOrb 가 빈 칸) 쓰지 않는다. 속도는 같았다.
  // 스크롤바는 기본으로 보인다(실제 브라우저처럼 막대 폭만큼 본문이 좁아진다). hideScrollbars·UIDIFF_HIDE_SCROLLBARS=1 이면 예전처럼 숨긴다.
  const hide = config.hideScrollbars || process.env.UIDIFF_HIDE_SCROLLBARS === '1' ? ['--hide-scrollbars'] : [];
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', ...hide, '--force-color-profile=srgb', '--font-render-hinting=none', '--lang=ko-KR', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-gpu-rasterization', 'about:blank'], { stdio: 'ignore' });
  const portFile = join(dir, 'DevToolsActivePort');
  const limit = WINDOWS ? 30 : 10; // Windows 는 백신 검사가 끼는 첫 실행이 10초를 넘기도 한다
  for (let i = 0; i < limit * 10 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) {
    proc.kill();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    throw new Error(`Chrome 디버깅 포트를 ${limit}초 안에 받지 못함`);
  }
  const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
  return { proc, dir, wsUrl: `ws://127.0.0.1:${port}${path}` };
};

const connect = (wsUrl) =>
  new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const listeners = new Set();
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: ok, reject: ng } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? ng(new Error(msg.error.message)) : ok(msg.result);
      } else if (msg.method) for (const l of listeners) l(msg);
    };
    ws.onerror = rej;
    // Chrome 이 죽으면 기다리던 요청을 풀어 준다(안 풀면 촬영마다 시간 초과까지 기다린다).
    ws.onclose = () => {
      for (const { reject: ng } of pending.values()) ng(new Error('CDP 연결이 끊김'));
      pending.clear();
    };
    ws.onopen = () =>
      res({
        send: (method, params = {}, sessionId) =>
          new Promise((ok, ng) => {
            const id = ++seq;
            pending.set(id, { resolve: ok, reject: ng });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
          }),
        on: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
        close: () => ws.close(),
      });
  });

// 페이지 가상 시계. 문서가 만들어질 때 페이지 스크립트보다 먼저 돈다(최상위 프레임만).
// Node 쪽에서 __uidiffTick(ms) 를 부를 때만 시간이 간다. 틱 안에서 요청이 시작되면 그 자리에서 멈추고 남은 시간을 돌려준다.
function pageClock(T0) {
  if (window !== window.top || window.__uidiffTick) return;
  const N = { rAF: requestAnimationFrame.bind(window), Date, fetch: window.fetch?.bind(window), send: XMLHttpRequest.prototype.send };
  let now = 0;
  let seq = 0;
  let started = 0;
  const timers = new Map();
  const add = (fn, ms, args, every) => {
    const id = ++seq;
    const d = Math.max(0, Number(ms) || 0);
    timers.set(id, { at: now + d, f: typeof fn === 'function' ? fn : () => (0, eval)(String(fn)), args, every: every ? Math.max(1, d) : 0 });
    return id;
  };
  const del = (id) => void timers.delete(id);
  window.setTimeout = (fn, ms, ...a) => add(fn, ms, a, false);
  window.setInterval = (fn, ms, ...a) => add(fn, ms, a, true);
  window.clearTimeout = del;
  window.clearInterval = del;
  window.requestAnimationFrame = (cb) => {
    const id = ++seq;
    timers.set(id, { at: (Math.floor(now / 16) + 1) * 16, f: () => cb(now), args: [], every: 0 });
    return id;
  };
  window.cancelAnimationFrame = del;
  window.requestIdleCallback = (cb) => add(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 1, [], false);
  window.cancelIdleCallback = del;
  // MessageChannel 전달도 이 시계의 0ms 타이머로 돌린다. React 스케줄러가 렌더·effect 를 이것으로 예약하는데, 실제 작업으로 두면
  // 네트워크 응답과 React 커밋의 앞뒤가 실제 속도로 갈린다(Suspense 대체 화면 → 300ms 지연 여부가 촬영마다 다름).
  class Port extends EventTarget {
    other = null;
    #handler = null;
    postMessage(data) {
      const to = this.other;
      add(() => {
        let copy = data;
        try {
          copy = structuredClone(data);
        } catch {}
        to.dispatchEvent(new MessageEvent('message', { data: copy }));
      }, 0, [], false);
    }
    get onmessage() {
      return this.#handler;
    }
    set onmessage(f) {
      if (this.#handler) this.removeEventListener('message', this.#handler);
      this.#handler = f;
      if (f) this.addEventListener('message', f);
    }
    start() {}
    close() {}
  }
  window.MessageChannel = function MessageChannel() {
    this.port1 = new Port();
    this.port2 = new Port();
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  };
  function D(...a) {
    if (!new.target) return new N.Date(T0 + now).toString();
    return Reflect.construct(N.Date, a.length ? a : [T0 + now], new.target);
  }
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(N.Date))) if (!['length', 'name', 'prototype'].includes(k)) Object.defineProperty(D, k, d);
  D.prototype = N.Date.prototype;
  D.now = () => T0 + now;
  window.Date = D;
  performance.now = () => now;
  // 실측 네트워크 시간(Resource Timing)도 시간원이다 — React 19 는 이것으로 대역폭을 어림해 이미지 대기 시간을 고른다. 비워 둔다.
  for (const m of ['getEntries', 'getEntriesByType', 'getEntriesByName']) performance[m] = () => [];
  // 이미지 디코드 완료 시점도 실제 속도를 따른다(React 19 는 전환 커밋 전에 img.decode() 를 기다린다).
  // 로드된 이미지는 바로, 아니면 load·error 를 기다린다 — 로드는 네트워크라 시계가 이미 묶어 둔다.
  HTMLImageElement.prototype.decode = function () {
    if (this.complete) return this.naturalWidth ? Promise.resolve() : Promise.reject(new DOMException('The source image cannot be decoded.', 'EncodingError'));
    return new Promise((ok, ng) => {
      this.addEventListener('load', () => ok(), { once: true });
      this.addEventListener('error', () => ng(new DOMException('The source image cannot be decoded.', 'EncodingError')), { once: true });
    });
  };
  let s = 0x9e3779b9;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // 부드러운 스크롤은 실제 시간 애니메이션이라 즉시 이동으로 바꾼다.
  const instant = (o) => (o && typeof o === 'object' && o.behavior === 'smooth' ? { ...o, behavior: 'instant' } : o);
  for (const P of [Element.prototype, window])
    for (const m of ['scrollTo', 'scroll', 'scrollBy']) {
      const f = P[m];
      if (f)
        P[m] = function (a, ...r) {
          return f.call(this, instant(a), ...r);
        };
    }
  const siv = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (a) {
    return siv.call(this, instant(a));
  };
  // 영상·소리 재생도 실제 시간을 따른다 — 재생을 막아 첫 프레임에 둔다(timeupdate 로 바뀌는 화면도 고정).
  HTMLMediaElement.prototype.play = function () {
    this.pause();
    return Promise.resolve();
  };
  document.addEventListener('play', (e) => e.target.pause?.(), true);
  const css = new CSSStyleSheet();
  css.replaceSync('*{scroll-behavior:auto!important}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  // 앱이 읽기 시작한 응답 본문이 끝날 때까지 센다. 네트워크가 끝나도(CDP 의 로딩 끝) 페이지 JS 가 본문(RSC 스트림 등)을 다 읽기 전에
  // 시계가 가면, 그 응답으로 예약되는 렌더가 다음 틱으로 밀린다. Response 는 그대로 두고 그 객체의 읽기 메서드만 감싼다(url·redirected 유지).
  let reading = 0;
  const track = (p) => {
    reading++;
    let done = false;
    const end = () => {
      if (!done) {
        done = true;
        reading--;
      }
    };
    return p.then(
      (v) => (end(), v),
      (e) => {
        end();
        throw e;
      },
    );
  };
  const watchBody = (res) => {
    for (const m of ['text', 'json', 'arrayBuffer', 'blob', 'formData', 'bytes']) {
      const f = res[m];
      if (typeof f === 'function') res[m] = (...a) => track(f.apply(res, a));
    }
    const body = res.body;
    if (body) {
      const getReader = body.getReader.bind(body);
      body.getReader = (...a) => {
        const reader = getReader(...a);
        reading++;
        let done = false;
        const end = () => {
          if (!done) {
            done = true;
            reading--;
          }
        };
        const read = reader.read.bind(reader);
        reader.read = (...b) =>
          read(...b).then(
            (x) => (x.done && end(), x),
            (e) => {
              end();
              throw e;
            },
          );
        const cancel = reader.cancel.bind(reader);
        reader.cancel = (...b) => (end(), cancel(...b));
        const release = reader.releaseLock.bind(reader);
        reader.releaseLock = () => (end(), release());
        return reader;
      };
    }
    return res;
  };
  if (N.fetch)
    window.fetch = function (...a) {
      started++;
      return N.fetch(...a).then(watchBody);
    };
  XMLHttpRequest.prototype.send = function (...a) {
    started++;
    return N.send.apply(this, a);
  };
  // CSS·Web 애니메이션: 처음 본 것은 멈춰 0 에 두고, 틱마다 흐른 만큼 앞으로 감는다. 끝에 닿으면 finish(끝 이벤트가 난다).
  const ours = new WeakSet();
  const seek = (ms) => {
    for (const an of document.getAnimations()) {
      try {
        if (an.playState === 'running' && !ours.has(an)) {
          ours.add(an);
          an.pause();
          an.currentTime = 0;
        } else if (ours.has(an) && an.playState === 'paused' && ms > 0) {
          const end = an.effect?.getComputedTiming().endTime;
          const next = (an.currentTime ?? 0) + ms;
          if (Number.isFinite(end) && next >= end) {
            ours.delete(an);
            an.finish();
          } else an.currentTime = next;
        }
      } catch {}
    }
  };
  // 틱 하나는 브라우저 작업 하나로 돈다. 타이머 사이에는 마이크로태스크만 비우고 이벤트 루프에 양보하지 않는다 —
  // 양보하면 그 틈에 실제 프레임(ResizeObserver·IntersectionObserver·렌더링)이 실제 속도만큼 끼어들어 결과가 달라진다.
  // React 렌더(MessageChannel)·관찰자 콜백·프레임은 틱과 틱 사이(Node 쪽 calm)에서 돈다.
  const drain = async () => {
    for (let k = 0; k < 20; k++) await null;
  };
  const hide = (k, value) => Object.defineProperty(window, k, { value });
  hide('__uidiffTick', async (ms) => {
    const from = now;
    const target = now + ms;
    started = 0;
    for (let guard = 0; guard < 20000 && !started; guard++) {
      let id = -1;
      let next = null;
      for (const [k, t] of timers) if (t.at <= target && (!next || t.at < next.at)) [id, next] = [k, t];
      if (!next) break;
      now = Math.max(now, next.at);
      if (next.every) next.at += next.every;
      else timers.delete(id);
      try {
        next.f(...next.args);
      } catch (e) {
        reportError(e);
      }
      await drain();
    }
    if (!started) now = target;
    seek(now - from);
    return target - now;
  });
  hide('__uidiffFrame', () => new Promise((r) => N.rAF(() => N.rAF(() => r()))));
  hide('__uidiffDue', () => [...timers.values()].filter((t) => t.at <= now).length);
  hide('__uidiffReading', () => reading + scripts);
  // DOM 변경 수. 프레임을 하나 지나도 그대로여야 "조용함"이다(관찰자 콜백 → 렌더 → 다시 관찰자… 사슬이 끝났다).
  let mutations = 0;
  // 받은 뒤 아직 실행되지 않은 같은 출처 스크립트(앱 청크). 네트워크가 끝나도 큰 청크는 컴파일·실행이 늦게 돈다 —
  // 실행 전에 시계가 가면 모듈 초기화(최상위 setTimeout 등) 시점이 실제 속도를 따라간다. 실행이 끝나면 load 가 온다.
  // 파서가 실행을 기다리는 동기 스크립트(async·defer·module 아님)는 이미 실행됐으므로 세지 않는다.
  let scripts = 0;
  const pendingScript = new WeakMap();
  const watchScript = (el) => {
    if (el.tagName !== 'SCRIPT' || !el.src || el.noModule || pendingScript.has(el)) return;
    if (el.type && !/^(module|text\/javascript|application\/javascript)$/i.test(el.type)) return;
    if (!el.async && !el.defer && el.type !== 'module') return;
    if (new URL(el.src, location.href).origin !== location.origin) return;
    scripts++;
    started++;
    pendingScript.set(el, true);
    const done = () => {
      if (pendingScript.get(el)) {
        pendingScript.set(el, false);
        scripts--;
      }
    };
    el.addEventListener('load', done, { once: true });
    el.addEventListener('error', done, { once: true });
  };
  new MutationObserver((list) => {
    mutations += list.length;
    for (const r of list) {
      for (const n of r.addedNodes) if (n.nodeType === 1) [n, ...(n.querySelectorAll?.('script[src]') ?? [])].forEach(watchScript);
      for (const n of r.removedNodes) if (n.nodeType === 1 && pendingScript.get(n) && !n.isConnected) (pendingScript.set(n, false), scripts--);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  hide('__uidiffMutations', () => mutations);
  // 찍는 동안은 페이지가 크기 변화에 반응하지 않게 한다. captureBeyondViewport 는 찍는 사이 페이지를 폭 1px 로
  // 한 번 배치할 때가 있고(부하가 있을 때, 실측) 그 프레임의 ResizeObserver 를 받은 embla 가 reInit 하며 캐러셀을 가까운 칸으로 옮겼다.
  // 내용은 이미 뽑았으니 관찰자 콜백·resize 이벤트를 버린다.
  let shooting = false;
  hide('__uidiffShooting', () => void (shooting = true));
  for (const k of ['ResizeObserver', 'IntersectionObserver']) {
    const C = window[k];
    window[k] = {
      [k]: class extends C {
        constructor(cb, o) {
          super((entries, ob) => {
            if (!shooting) cb.call(ob, entries, ob);
          }, o);
        }
      },
    }[k];
  }
  window.addEventListener('resize', (e) => shooting && e.stopImmediatePropagation(), true);
}
const CLOCK = `(${pageClock})(${T0});`;

// 화면마다 새 브라우저 컨텍스트에서 연다. cookies 로 로그인 쿠키·촬영 id 쿠키를 넣는다.
// 브라우저가 받는 외부 자원(이미지·폰트·제3자 스크립트·외부 API)과 이미지 최적화(/_next/image) 응답. 앱 코드(/_next/static)는 넣지 않는다.
const isAsset = (url) => (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) ? /\/_next\/image\?/.test(url) : /^https?:/.test(url));
// 다시 찍을 만한 일시적 실패(시간 초과·연결 끊김·게이트웨이 오류). 없는 주소·404 처럼 매번 같은 실패는 넣지 않는다.
const TRANSIENT = /TIMED_OUT|CONNECTION_(RESET|CLOSED|ABORTED|FAILED|REFUSED)|NETWORK_CHANGED|EMPTY_RESPONSE|HTTP2|QUIC|SSL|CERT|TUNNEL|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED/;
// 기록 파일은 크다(움직이는 GIF 하나가 수십 MB, 화면 하나에 수백 MB). 통째로 문자열로 읽어 파싱하면 이벤트 루프가 멈추고
// 메모리가 GB 단위로 늘어 같은 브라우저의 다른 촬영까지 느려진다. 줄마다 본문 앞(key·status·headers)만 파싱하고 본문은 위치만 둔다.
// 한 줄은 `{"key":…,"status":…,"headers":{…},"body":"<base64>"}` 이고 body 가 마지막이다. 색인은 파일 크기·수정 시각이 같으면 다시 쓴다.
const BODY = Buffer.from(',"body":"');
const assetIndex = new Map();
const loadAssets = (f) => {
  if (!f || !existsSync(f)) return new Map();
  const { size, mtimeMs } = statSync(f);
  const stamp = `${size}:${mtimeMs}`;
  if (assetIndex.get(f)?.stamp === stamp) return assetIndex.get(f).m;
  const m = new Map();
  const data = readFileSync(f);
  for (let start = 0; start < data.length; ) {
    let end = data.indexOf(10, start);
    if (end < 0) end = data.length;
    if (end > start) {
      const b = data.indexOf(BODY, start);
      const r = { ...JSON.parse(`${data.toString('utf8', start, b)}}`), f, line: [start, end], body: [b + BODY.length, end - 2] };
      if (!m.has(r.key)) m.set(r.key, []);
      m.get(r.key).push(r);
    }
    start = end + 1;
  }
  assetIndex.set(f, { stamp, m });
  return m;
};
const readPart = (f, [from, to]) => {
  const buf = Buffer.alloc(to - from);
  const fd = openSync(f, 'r');
  try {
    readSync(fd, buf, 0, buf.length, from);
  } finally {
    closeSync(fd);
  }
  return buf;
};
// 전·후 서버는 포트만 다르다 — 기록에는 localhost origin 을 ‹origin› 으로 두고, 돌려줄 때 지금 페이지 origin 으로 바꾼다(CORS 허용 헤더 등).
const LOCAL_ORIGIN = /https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/g;
const toKey = (method, url) => `${method} ${url.replace(LOCAL_ORIGIN, '‹origin›')}`;
// 폭 768 미만은 모바일 에뮬레이션이다. 모바일 에뮬레이션은 Chrome 옵션·scrollbarType 과 무관하게 오버레이 막대(멈추면 안 보임)라
// desktopScrollbars 면 모바일 에뮬레이션을 끄고 데스크톱형 막대를 그린다(실측 Chrome 158: 375 폭 막대 자리 0 → 10px).
const metrics = (width, height) => ({ width, height, deviceScaleFactor: 1, mobile: width < 768 && !config.desktopScrollbars });
// assets: { record(응답을 남길 파일), replay(돌려줄 응답 파일), origin(지금 서버) }
const openPage = async (cdp, [width, height], { clock = false, isolate = false, cookies = [], assets = {} } = {}) => {
  let browserContextId;
  if (isolate) ({ browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true }));
  if (cookies.length) await cdp.send('Storage.setCookies', { cookies, ...(browserContextId ? { browserContextId } : {}) });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', ...(browserContextId ? { browserContextId } : {}) });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sessionId);
  const st = { inflight: new Map(), reqs: new Map(), last: Date.now(), loaded: true, errors: [], errorDetails: [], failed: [], envFails: [], assetMisses: new Set(), replayed: new Map(), saving: [], recording: !!assets.record };
  const replay = loadAssets(assets.replay);
  const used = new Map();
  const meta = new Map();
  const off = cdp.on(({ method, params: p, sessionId: sid }) => {
    if (sid !== sessionId) return;
    if (method === 'Fetch.requestPaused') {
      const key = toKey(p.request.method, p.request.url);
      const list = p.request.method === 'GET' && isAsset(p.request.url) ? replay.get(key) : null;
      if (!list) {
        if (p.request.method === 'GET' && isAsset(p.request.url) && !ignored(p.request.url)) st.assetMisses.add(normUrl(p.request.url));
        return void cdp.send('Fetch.continueRequest', { requestId: p.requestId }, sessionId).catch(() => {});
      }
      const n = used.get(key) ?? 0;
      used.set(key, n + 1);
      const r = list[Math.min(n, list.length - 1)];
      if (p.networkId) st.replayed.set(p.networkId, r);
      cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: r.status, responseHeaders: Object.entries(r.headers).map(([name, value]) => ({ name, value: String(value).replaceAll('‹origin›', assets.origin) })), body: readPart(r.f, r.body).toString('latin1') }, sessionId).catch(() => cdp.send('Fetch.continueRequest', { requestId: p.requestId }, sessionId).catch(() => {}));
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      st.reqs.set(p.requestId, { method: p.request.method, url: p.request.url });
      if (devUrl(p.request.url) || p.type === 'EventSource' || p.type === 'WebSocket') return;
      // asset: 기록할 정적 자원. iframe 문서(YouTube 등)는 끝 신호가 iframe 쪽으로 가 이 세션에서 안 끝나므로 넣지 않는다.
      st.inflight.set(p.requestId, { url: p.request.url, t: Date.now(), asset: p.request.method === 'GET' && isAsset(p.request.url) && ['Image', 'Font', 'Stylesheet', 'Script'].includes(p.type) });
      st.last = Date.now();
    } else if (method === 'Page.javascriptDialogOpening') {
      // alert·confirm 이 뜨면 페이지가 멈춰 evaluate 가 영영 안 돌아온다 — 기록하고 바로 닫는다.
      st.errors.push(`dialog: ${p.type} ${String(p.message).slice(0, 120)}`);
      cdp.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {});
    } else if (method === 'Page.domContentEventFired') {
      st.loaded = true;
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      if (method === 'Network.loadingFailed' && !p.canceled && !p.blockedReason && TRANSIENT.test(p.errorText ?? '') && !st.replayed.has(p.requestId) && !ignored(st.reqs.get(p.requestId)?.url ?? '')) st.envFails.push(`${normUrl(st.reqs.get(p.requestId)?.url ?? '?')} ${p.errorText}`);
      const m = method === 'Network.loadingFinished' && meta.get(p.requestId);
      const served = method === 'Network.loadingFinished' && assets.record && st.replayed.get(p.requestId);
      // 기록에서 돌려준 응답은 그 줄을 그대로 옮겨 적는다 — 브라우저에서 본문(수십 MB)을 다시 받아 오지 않는다.
      if (served) appendFileSync(assets.record, Buffer.concat([readPart(served.f, served.line), Buffer.from('\n')]));
      else if (m)
        st.saving.push(
          send('Network.getResponseBody', { requestId: p.requestId })
            .then(({ body, base64Encoded }) => appendFileSync(assets.record, `${JSON.stringify({ ...m, body: base64Encoded ? body : Buffer.from(body, 'utf8').toString('base64') })}\n`))
            .catch(() => {}),
        );
      if (st.inflight.delete(p.requestId)) st.last = Date.now();
    } else if (method === 'Network.responseReceived') {
      const req = st.reqs.get(p.requestId);
      if (p.response.status >= 400 && !ignored(p.response.url)) st.failed.push(`${req?.method ?? '?'} ${normUrl(p.response.url)} → ${p.response.status}`);
      if ([502, 503, 504].includes(p.response.status) && !st.replayed.has(p.requestId) && !ignored(p.response.url)) st.envFails.push(`${normUrl(p.response.url)} ${p.response.status}`);
      if (assets.record && req?.method === 'GET' && isAsset(p.response.url) && p.response.status >= 200 && ![204, 304].includes(p.response.status))
        meta.set(p.requestId, { key: toKey('GET', p.response.url), status: p.response.status, headers: Object.fromEntries(Object.entries(p.response.headers).filter(([k]) => !/^(content-encoding|content-length|transfer-encoding|set-cookie)$/i.test(k)).map(([k, v]) => [k, String(v).replace(LOCAL_ORIGIN, '‹origin›')])) });
    } else if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails;
      st.errors.push(`exception: ${(d.exception?.description ?? d.text ?? '').split('\n')[0].slice(0, 200)}`);
      st.errorDetails.push((d.exception?.description ?? d.text ?? '').slice(0, 3000));
    } else if (method === 'Runtime.consoleAPICalled' && p.type === 'error') {
      const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
      st.errors.push(`console.error: ${text.split('\n')[0].slice(0, 200)}`);
      st.errorDetails.push(text.slice(0, 3000));
    } else if (method === 'Log.entryAdded' && p.entry.level === 'error' && p.entry.source !== 'network') {
      st.errors.push(`log: ${p.entry.text.split('\n')[0].slice(0, 200)}`);
    }
  });
  for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable']) await send(m);
  if (assets.replay) await send('Fetch.enable', { patterns: ['https://*', 'http://localhost*/_next/image*', 'http://127.0.0.1*/_next/image*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  // clock: true 면 시작 시각 T0, 숫자면 그 시각(로그인은 실제 현재 시각 — 과거 시각으로 계산한 쿠키 만료일에 걸리지 않게).
  if (clock) await send('Page.addScriptToEvaluateOnNewDocument', { source: clock === true ? CLOCK : `(${pageClock})(${clock});` });
  await send('Emulation.setDeviceMetricsOverride', metrics(width, height));
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const close = async () => {
    await Promise.all(st.saving);
    off();
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    if (browserContextId) await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  };
  return { send, st, close, browserContextId };
};

const evaluate = async (send, expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const within = (p, ms) => Promise.race([p, sleep(ms)]).catch(() => {});

// ── 시간 진행 ────────────────────────────────────────────────
// 네트워크가 조용한지: 외부 요청은 5초까지, 우리 서버(localhost) 요청은 30초까지 기다린다(dev 첫 컴파일, 이미지 최적화의
// 원본 받기는 오래 걸린다 — 원본이 안 오면 Next 가 스스로 끊는다). 그보다 오래 열린 요청(스트리밍·롱 폴링)은 기다리지 않는다.
// 자원을 기록하는 촬영은 외부 자원도 30초까지 기다린다 — CDN 이 느린 날 수십 MB GIF 가 5초 안에 안 끝나 기록에서 빠지면
// 뒤 촬영들이 그것만 실시간으로 받아 매번 다르게 그렸다(실측).
const LONG_MS = config.longRequestMs ?? 5000;
const LOCAL_MS = 30000;
const busy = ({ st }) => {
  const now = Date.now();
  const local = (url) => /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url);
  return !st.loaded || [...st.inflight.values()].some((r) => now - r.t < (local(r.url) || (st.recording && r.asset) ? LOCAL_MS : LONG_MS));
};
// 시계를 움직이기 전: 네트워크가 조용하고, 실제 프레임을 지나도(관찰자 콜백·애니메이션 끝 이벤트·React 렌더) DOM 이 더 바뀌지 않을 때까지.
// DOM 변경 수와 읽는 중인 응답 본문 수. 읽는 중이면 -2 를 돌려 "아직"으로 본다.
const mutationCount = (page) => evaluate(page.send, '(window.__uidiffReading?.() ?? 0) > 0 ? -2 : (window.__uidiffMutations?.() ?? 0)').catch(() => -1);
const calm = async (page) => {
  const start = Date.now();
  let before = await mutationCount(page);
  // 프레임마다 DOM 이 계속 바뀌는 페이지(시계 밖 시간원)는 30 프레임에서 끊고 기록한다.
  for (let frames = 0; Date.now() - start < (config.timeoutMs ?? 60000); frames++) {
    if (frames === 30) {
      page.st.restless = (page.st.restless ?? 0) + 1;
      return;
    }
    while (busy(page) && Date.now() - start < (config.timeoutMs ?? 60000)) await sleep(15);
    const tf = Date.now();
    // 프레임이 10초 안에 안 오면(페이지가 멈췄거나 가려짐) 관찰자 콜백 시점을 보장할 수 없다 — 환경 실패로 남겨 다시 찍게 한다.
    // 페이지 이동으로 실행 컨텍스트가 바뀌면 평가가 곧바로 실패한다 — 시간 초과가 아니므로 다음 프레임에서 다시 본다.
    const framed = await within(evaluate(page.send, 'Promise.resolve(window.__uidiffFrame?.()).then(() => 1)').catch(() => 'rejected'), 10000);
    page.st.frames = (page.st.frames ?? 0) + 1;
    page.st.frameMs = (page.st.frameMs ?? 0) + Date.now() - tf;
    if (framed === 'rejected') continue;
    if (!framed) {
      page.st.frameTimeouts = (page.st.frameTimeouts ?? 0) + 1;
      page.st.envFails.push('프레임이 10초 넘게 오지 않음');
    }
    const after = await mutationCount(page);
    if (!busy(page) && Date.now() - page.st.last >= 50 && after === before && after !== -2) return;
    before = after;
  }
};
// 문서가 바뀌는 중(리디렉션·새로고침)이면 새 문서의 시계가 설 때까지 기다린다.
const waitClock = async (page) => {
  for (let i = 0; i < 600; i++) {
    if (page.st.loaded && (await evaluate(page.send, 'document.readyState !== "loading" && !!window.__uidiffTick').catch(() => false))) return;
    await sleep(50);
  }
};
const advance = async (page, ms) => {
  let left = ms;
  for (let i = 0; left > 0 && i < 2000; i++) {
    await calm(page);
    const step = Math.min(STEP, left);
    const rest = await evaluate(page.send, `window.__uidiffTick ? window.__uidiffTick(${step}) : ${step}`).catch(() => null);
    if (rest === null) await waitClock(page);
    else left -= step - rest;
  }
  await calm(page);
};
const navigate = async (page, url) => {
  page.st.loaded = false;
  await page.send('Page.navigate', { url });
  await waitClock(page);
  await advance(page, LOAD_MS);
  await within(evaluate(page.send, 'document.fonts.ready.then(() => 1)'), 3000);
};

// ── 동작 ─────────────────────────────────────────────────────
// click: 보이는 버튼·링크·탭 등 중 글자(또는 aria-label)가 일치하는 n번째. "css:선택자" 도 된다.
const FIND = `(q, nth) => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const label = (e) => (e.innerText || e.getAttribute('aria-label') || e.value || '').replace(/\\s+/g, ' ').trim();
  let list;
  if (q.startsWith('css:')) list = [...document.querySelectorAll(q.slice(4))].filter(vis);
  else {
    const pick = (sel) => { const all = [...document.querySelectorAll(sel)].filter(vis); const eq = all.filter((e) => label(e) === q); return eq.length ? eq : all.filter((e) => label(e).includes(q)); };
    list = pick('a,button,[role=button],[role=tab],[role=option],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=combobox],label,summary,input[type=button],input[type=submit]');
    if (!list.length) list = pick('th,td,li');
    list = list.filter((e) => !list.some((o) => o !== e && e.contains(o)));
  }
  const el = list[nth];
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  // 좌표로 누르므로 그 자리에 팝업 등 다른 요소가 덮여 있으면 엉뚱한 것이 눌린다. 그 요소를 적어 실패시킨다.
  const hit = document.elementFromPoint(x, y);
  if (hit && hit !== el && !el.contains(hit)) {
    const link = hit.closest('a[href]');
    const cover = (link ?? hit).tagName.toLowerCase() + ' "' + label(link ?? hit).slice(0, 40) + '"' + (link ? ' (' + link.getAttribute('href') + ')' : '');
    return { x, y, cover };
  }
  return { x, y };
}`;
const KEYS = { Escape: 27, Enter: 13, Tab: 9, ArrowDown: 40, ArrowUp: 38 };

const runAction = async (page, a) => {
  const { send } = page;
  if (a.click !== undefined) {
    // optional: 대상이 timeoutMs(가상 시간, 기본 0) 안에 안 나타나면 건너뛴다(가끔 뜨는 프로모션 팝업 닫기 등).
    const find = () => evaluate(send, `(${FIND})(${JSON.stringify(a.click)}, ${a.nth ?? 0})`);
    let pt = await find();
    for (let t = 0; !pt && a.optional && t < (a.timeoutMs ?? 0); t += STEP) {
      await advance(page, STEP);
      pt = await find();
    }
    if (!pt && a.optional) return;
    if (!pt) throw new Error(`클릭 대상 없음: ${a.click}${a.nth ? ` #${a.nth}` : ''}`);
    if (pt.cover) throw new Error(`클릭 대상이 가려짐: 「${a.click}」 위에 ${pt.cover}. 덮은 요소를 닫는 동작(key Escape·click)을 앞에 넣거나 대상을 다르게 고르세요`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  } else if (a.type !== undefined) {
    const ok = await evaluate(send, `(() => { const q = ${JSON.stringify(a.into)}; const el = q.startsWith('placeholder:') ? document.querySelector('[placeholder="' + q.slice(12) + '"]') : document.querySelector(q.replace(/^css:/, '')); if (!el) return false; el.focus(); el.select?.(); return true; })()`);
    if (!ok) throw new Error(`입력칸 없음: ${a.into}`);
    await send('Input.insertText', { text: env(a.type) });
  } else if (a.key) {
    const code = KEYS[a.key];
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: a.key, code: a.key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  } else if (a.scrollTo !== undefined) {
    // 문서를 y 또는 요소가 보이는 위치로 스크롤하고(scrollLeft 를 주면 그 요소의 가로 스크롤도) 위치를 기억한다 — scrollThrough 뒤 그 위치로 돌아와 찍는다.
    const pos = await evaluate(send, `((q, left, block) => { if (typeof q === 'number') scrollTo(scrollX, q); else { const el = document.querySelector(q); if (!el) return null; el.scrollIntoView({ block, inline: 'nearest' }); if (left !== null) el.scrollLeft = left === 'end' ? el.scrollWidth : left; } return [scrollX, scrollY]; })(${JSON.stringify(a.scrollTo)}, ${JSON.stringify(a.scrollLeft ?? null)}, ${JSON.stringify(a.block ?? 'center')})`);
    if (!pos) throw new Error(`스크롤 대상 없음: ${a.scrollTo}`);
    page.st.scrolled = pos;
  } else if (a.goto) {
    return navigate(page, a.goto);
  } else if (a.wait) {
    return advance(page, a.wait);
  } else if (a.waitFor) {
    for (let t = 0; !(await evaluate(send, `!!document.querySelector(${JSON.stringify(a.waitFor)})`)); t += STEP) {
      if (t > 15000) throw new Error(`나타나지 않음: ${a.waitFor}`);
      await advance(page, STEP);
    }
  }
  await advance(page, ACTION_MS);
};

// ── 스냅샷 ───────────────────────────────────────────────────
// 감싸는 div 구조가 바뀌어도 같게 나오도록 "보이는 내용"만 낱말 단위 토큰으로 뽑는다.
const SNAPSHOT = `(opts) => {
  const maskRes = (opts.maskText || []).map((s) => new RegExp(s, 'g'));
  const maskEls = new Set((opts.mask || []).flatMap((s) => [...document.querySelectorAll(s)]));
  const out = ['‹url› ' + location.pathname + location.search, '‹title› ' + document.title];
  const norm = (t) => { let s = (t || '').replace(/\\s+/g, ' ').trim(); for (const r of maskRes) s = s.replace(r, '‹mask›'); return s; };
  // 글자 스타일 토큰: 글자 크기·굵기·색이 바뀔 때만 ‹16px 700 rgb(0,0,0)› 을 끼운다. 픽셀이 겹쳐도 글자 단위로 무엇이 바뀌었는지 남는다.
  let lastStyle = '';
  const words = (t, el) => {
    const s = norm(t);
    if (!s) return;
    if (el && opts.styles !== false) {
      const cs = getComputedStyle(el);
      const st = '‹' + cs.fontSize + ' ' + cs.fontWeight + ' ' + cs.color.replace(/\\s/g, '') + '›';
      if (st !== lastStyle) { out.push(st); lastStyle = st; }
    }
    out.push(...s.split(' '));
  };
  // 화면에 안 보이는 스크린리더 전용(sr-only) 요소는 "보이는 내용" 비교에서 뺀다.
  const srOnly = (e) => { const r = e.getBoundingClientRect(); return r.width <= 1 && r.height <= 1 && getComputedStyle(e).overflow === 'hidden'; };
  const STATES = ['aria-selected', 'aria-checked', 'aria-pressed', 'aria-expanded', 'aria-current', 'aria-disabled', 'aria-invalid'];
  const ROLES = new Set(['tab', 'switch', 'checkbox', 'radio', 'option', 'dialog', 'alertdialog', 'menuitem', 'combobox', 'alert', 'status']);
  const walk = (n) => {
    if (n.nodeType === 3) return words(n.textContent, n.parentElement);
    if (n.nodeType !== 1) return;
    const tag = n.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'svg', 'head', 'nextjs-portal'].includes(tag)) return;
    if (maskEls.has(n)) return; // 가린 영역은 있고 없음도 비교하지 않는다(늦게 뜨는 외부 위젯 등).
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden' || srOnly(n)) return;
    const st = STATES.filter((a) => n.hasAttribute(a)).map((a) => a + '=' + n.getAttribute(a)).join(' ');
    if (tag === 'input') {
      if (n.type === 'hidden') return;
      const v = n.type === 'checkbox' || n.type === 'radio' ? (n.checked ? 'on' : 'off') : n.type === 'password' && n.value ? '‹password›' : norm(n.value);
      return out.push('[input ' + n.type + (n.name ? ' name=' + n.name : '') + (n.placeholder ? ' ph=' + norm(n.placeholder) : '') + ' =' + v + (n.disabled ? ' disabled' : '') + (n.readOnly ? ' readonly' : '') + ']');
    }
    if (tag === 'textarea') return out.push('[textarea' + (n.name ? ' name=' + n.name : '') + (n.placeholder ? ' ph=' + norm(n.placeholder) : '') + ' =' + norm(n.value) + (n.disabled ? ' disabled' : '') + ']');
    if (tag === 'select') {
      out.push('[select' + (n.name ? ' name=' + n.name : '') + ' =' + n.value + (n.disabled ? ' disabled' : '') + ']');
      for (const o of n.options) out.push('[option ' + norm(o.text) + (o.selected ? ' *' : '') + ']');
      return;
    }
    if (tag === 'img') return out.push('[img ' + norm(n.alt) + ']');
    if (tag === 'a' && n.hasAttribute('href')) out.push('[link ' + n.getAttribute('href') + ']');
    const role = n.getAttribute('role');
    if (role && ROLES.has(role)) out.push('[' + role + (st ? ' ' + st : '') + ']');
    else if (tag === 'button') out.push('[button' + (n.disabled ? ' disabled' : '') + (st ? ' ' + st : '') + ']');
    for (const c of n.childNodes) walk(c);
    if (tag === 'a' || tag === 'button' || (role && ROLES.has(role))) out.push('[/]');
  };
  walk(document.body);
  // 레이아웃 넘침: 글자가 상자 밖으로 나가거나 잘린 요소, 페이지 가로 넘침
  out.push('‹layout›');
  const vw = window.innerWidth;
  if (document.documentElement.scrollWidth > vw + 1) out.push('page-overflow-x ' + document.documentElement.scrollWidth + '>' + vw);
  for (const e of document.body.querySelectorAll('*')) {
    if (maskEls.has(e)) continue;
    const own = [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    if (!own) continue;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || ['auto', 'scroll'].includes(cs.overflowX)) continue;
    const r = e.getBoundingClientRect();
    if (r.width === 0 || srOnly(e)) continue;
    // 좌표·폭 숫자는 넣지 않는다 — 몇 px 흔들림이 차이로 잡히지 않게, 넘침이 "있는지"만 본다.
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0) out.push('overflow ' + e.tagName.toLowerCase() + ' "' + norm(e.innerText).slice(0, 30) + '"' + (cs.textOverflow === 'ellipsis' ? ' ellipsis' : ''));
  }
  // 글자 탈출: 글자 영역이 감싸는 상자(조상 4단계까지) 밖으로 나가면 기록한다. 버튼 밖으로 삐져나온 글자 등.
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = tw.nextNode(); t; t = tw.nextNode()) {
    const txt = norm(t.textContent);
    if (!txt || !t.parentElement) continue;
    const p = t.parentElement;
    if (p.closest('nextjs-portal,script,style') || [...maskEls].some((m) => m.contains(p))) continue;
    const pcs = getComputedStyle(p);
    if (pcs.display === 'none' || pcs.visibility === 'hidden') continue;
    const range = document.createRange();
    range.selectNodeContents(t);
    const rr = range.getBoundingClientRect();
    if (rr.width < 1 || rr.height < 1) continue;
    let box = p, depth = 0;
    while (box && box !== document.body && depth < 4) {
      const d = getComputedStyle(box).display;
      if (d !== 'inline' && d !== 'contents') {
        depth++;
        if (srOnly(box)) break;
        const br = box.getBoundingClientRect();
        if (rr.right > br.right + 1 || rr.left < br.left - 1) {
          out.push('escape ' + box.tagName.toLowerCase() + ' "' + txt.slice(0, 30) + '"');
          break;
        }
      }
      box = box.parentElement;
    }
  }
  return out;
}`;

// 시나리오 measure: 선택자마다 스크롤 상자 숫자(막대가 있는지 픽셀 대신 DOM 으로 확인). 막대 두께는 offset−client(테두리 포함).
const MEASURE = `(sels) => sels.map((q) => {
  const e = document.querySelector(q);
  if (!e) return q + ' 없음';
  const cs = getComputedStyle(e);
  return q + ' scrollWidth ' + e.scrollWidth + ' clientWidth ' + e.clientWidth + ' scrollHeight ' + e.scrollHeight + ' clientHeight ' + e.clientHeight + ' offsetHeight-clientHeight ' + (e.offsetHeight - e.clientHeight) + ' offsetWidth-clientWidth ' + (e.offsetWidth - e.clientWidth) + ' scrollLeft ' + Math.round(e.scrollLeft) + ' overflow-x ' + cs.overflowX + ' overflow-y ' + cs.overflowY;
})`;

// 찍기 직전 애니메이션을 끝낸다(Playwright animations: 'disabled' 와 같다): 끝이 있는 것은 끝 상태, 무한 반복은 처음 상태.
const FREEZE = `(() => { for (const a of document.getAnimations()) { try { const t = a.effect?.getComputedTiming(); if (t && Number.isFinite(t.endTime)) a.finish(); else a.cancel(); } catch { try { a.cancel(); } catch {} } } })()`;
const MARK_MASKS = `(sels) => { for (const s of sels) for (const e of document.querySelectorAll(s)) e.setAttribute('data-uidiff-mask', ''); }`;

// 시나리오 capture: "element" — 요소(captureSelector)가 잘리지 않고 다 보일 때까지 뷰포트 높이를 늘리고 그 요소 상자를 돌려준다.
// 모달이 열리면 스크롤 잠금(html overflow hidden·body 100dvh)으로 문서 높이가 화면 높이가 되고, 화면보다 긴 모달은 자기 스크롤 상자 안에서 잘린다.
// 늘릴 높이: 요소 아래가 화면 밖으로 나간 만큼과, 요소·조상·자손 스크롤 상자의 숨은 높이 중 큰 값. 4번까지 다시 잰다.
const FIT = `(sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  let over = Math.max(0, r.bottom - innerHeight);
  const scrolls = (e) => { const o = getComputedStyle(e).overflowY; return (o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight; };
  for (const e of [el, ...el.querySelectorAll('*')]) if (scrolls(e)) over = Math.max(over, e.scrollHeight - e.clientHeight);
  for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) if (scrolls(e)) over = Math.max(over, e.scrollHeight - e.clientHeight);
  return { over: Math.ceil(over), x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.right) - Math.floor(r.left), height: Math.ceil(r.bottom) - Math.floor(r.top) };
}`;
const fitElement = async (page, [width, height], sel) => {
  let box = await evaluate(page.send, `(${FIT})(${JSON.stringify(sel)})`);
  for (let i = 0; box?.over && i < 4 && height < (config.maxHeight ?? 6000); i++) {
    height = Math.min(height + box.over, config.maxHeight ?? 6000);
    await page.send('Emulation.setDeviceMetricsOverride', metrics(width, height));
    await advance(page, ACTION_MS);
    box = await evaluate(page.send, `(${FIT})(${JSON.stringify(sel)})`);
  }
  if (!box) throw new Error(`촬영 대상 없음: ${sel}`);
  return { x: box.x, y: box.y, width: box.width, height: box.height };
};

// 문서 전체 촬영(fullPageMode "auto"): captureBeyondViewport 는 안쪽 스크롤 상자(가로 스크롤 표·세로 스크롤 목록)의 막대를 그리지 않는다
// (자리만 잡힘, 실측 Chrome 158 — Chrome 옵션·setScrollbarsHidden·setDeviceMetricsOverride viewport 인자로도 안 그려짐). 일반 캡처는 그린다.
// 그래서 문서가 화면보다 길면 뷰포트를 문서 높이로 늘려 일반 캡처로 찍는다. 늘리면 vh 단위·bottom 고정 요소·높이 미디어 쿼리가 바뀌므로
// 늘리기 전·후 모든 요소 상자를 비교해 하나라도 바뀌면 되돌리고 captureBeyondViewport 로 찍는다(그 화면은 안쪽 막대가 안 보인다).
// 페이지에 스타일·DOM 을 넣지 않는다. 문서 세로 막대가 자리를 차지하면 늘렸을 때 막대가 사라져 본문이 넓어지므로 되돌린다. 가로로 넘치는 문서도 예전 방식.
// 바뀐 요소는 이유로 남긴다(보고서 「되돌림」 표시). 앞에서부터: min·max-height 계산값이 바뀐 요소(calc(100dvh-…) 등),
// 상자가 바뀐 fixed·sticky 요소, 크기가 바뀐 가장 안쪽 요소. 계산 스타일은 읽기만 한다.
const LAYOUT = `(() => { window.__uidiffGutter = innerWidth - document.documentElement.clientWidth; window.__uidiffLayout = [...document.querySelectorAll('*')].map((e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return { e, b: [r.left, r.top, r.width, r.height], min: cs.minHeight, max: cs.maxHeight, pos: cs.position }; }); })()`;
const CHANGED = `(() => {
  const changed = window.__uidiffLayout.map((x) => { const r = x.e.getBoundingClientRect(); return { ...x, r: [r.left, r.top, r.width, r.height] }; }).filter(({ b, r }) => b.join() !== r.join()).filter(({ e }) => e !== document.documentElement && e !== document.body);
  const name = (e, tag) => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + [...e.classList].slice(0, 3).map((c) => '.' + c).join('')).slice(0, 70) + '(' + tag + ')';
  const minmax = changed.filter((x) => { const cs = getComputedStyle(x.e); return cs.minHeight !== x.min || cs.maxHeight !== x.max; }).map((x) => name(x.e, getComputedStyle(x.e).minHeight !== x.min ? 'min-height' : 'max-height'));
  const pinned = changed.filter((x) => x.pos === 'fixed' || x.pos === 'sticky').map((x) => name(x.e, x.pos));
  const sized = changed.filter((x) => x.b[2] !== x.r[2] || x.b[3] !== x.r[3]);
  const inner = sized.filter((x) => !sized.some((o) => o !== x && x.e.contains(o.e))).map((x) => name(x.e, '크기'));
  // 늘리면 문서가 넘치지 않아 문서 세로 막대가 사라지고 본문이 넓어진다(막대가 자리를 차지하는 화면).
  const gutter = innerWidth - document.documentElement.clientWidth;
  const doc = gutter !== window.__uidiffGutter ? ['문서 세로 막대 자리 변화(' + window.__uidiffGutter + 'px→' + gutter + 'px)'] : [];
  return { n: window.__uidiffLayout.filter(({ e, b }) => { const r = e.getBoundingClientRect(); return b.join() !== [r.left, r.top, r.width, r.height].join(); }).length, why: [...doc, ...new Set([...minmax, ...pinned, ...inner])].slice(0, doc.length + 2) };
})()`;
// auto 가 예전 방식으로 되돌아가면 page.st.fallback 에 이유를 남긴다(보고서 표시 — 그 화면은 안쪽 스크롤 막대가 안 보일 수 있다).
const fullPageArea = async (page, [vw, vh], width, h) => {
  const { send } = page;
  const area = { captureBeyondViewport: false, clip: { x: 0, y: 0, width: Math.ceil(width), height: h, scale: 1 } };
  if ((config.fullPageMode ?? 'auto') === 'beyondViewport') return { ...area, captureBeyondViewport: true };
  if (Math.ceil(width) > vw) {
    page.st.fallback = `가로로 넘치는 문서(폭 ${Math.ceil(width)}>${vw})`;
    return { ...area, captureBeyondViewport: true };
  }
  if (h <= vh) return area;
  await evaluate(send, LAYOUT);
  await send('Emulation.setDeviceMetricsOverride', metrics(vw, h));
  await within(evaluate(send, 'window.__uidiffFrame?.()'), 2000);
  const changed = await evaluate(send, CHANGED);
  if (!changed.n) return area;
  page.st.fallback = `늘린 뷰포트에서 상자가 바뀐 요소 ${changed.n}개: ${changed.why.join(', ') || '?'}`;
  await send('Emulation.setDeviceMetricsOverride', metrics(vw, vh));
  await within(evaluate(send, 'window.__uidiffFrame?.()'), 2000);
  return { ...area, captureBeyondViewport: true };
};

// clip 을 주면 뷰포트 안 그 영역만 찍는다(capture viewport·element). 없으면 문서 전체(maxHeight 까지).
const screenshot = async (page, vp, clip) => {
  const { send } = page;
  // __uidiffShooting: 여기부터 페이지의 관찰자 콜백·resize 이벤트를 막는다(pageClock 참고).
  // will-change 를 끈다 — 따로 합성된 층(+ 그 위 mask)은 captureBeyondViewport 로 찍을 때마다 래스터가 두세 가지로 갈렸다
  // (CountUpDigits 숫자 굴림, 실측). 합성되지 않은 내용은 찍을 때마다 같다.
  await evaluate(send, `(() => { ${FREEZE}; const s = document.createElement('style'); s.textContent = '*,*::before,*::after{caret-color:transparent!important;transition:none!important;will-change:auto!important} nextjs-portal{display:none!important} video,iframe,[data-uidiff-mask]{visibility:hidden!important}'; document.head.appendChild(s); window.__uidiffShooting?.(); })()`).catch(() => {});
  const m = await send('Page.getLayoutMetrics');
  const { width, height } = m.cssContentSize ?? m.contentSize;
  const h = Math.min(Math.ceil(height), config.maxHeight ?? 6000);
  // 연속 두 장이 같을 때까지 찍는다(Playwright toHaveScreenshot 과 같다) — 변환이 바뀐 층의 래스터가 실제 시간에 따라 다시 그려져
  // 글자 가장자리가 몇 픽셀 흔들리는 것을 막는다.
  const area = clip ? { captureBeyondViewport: false, clip: { ...clip, scale: 1 } } : await fullPageArea(page, vp, width, h);
  const shoot = async () => (await send('Page.captureScreenshot', { format: 'png', ...area })).data;
  let prev = await shoot();
  for (let i = 0; i < 4; i++) {
    await within(evaluate(send, 'window.__uidiffFrame?.()'), 2000);
    const cur = await shoot();
    if (cur === prev) break;
    prev = cur;
  }
  return prev;
};

// 처음 높이까지 내려갔다 올라온다 — 지연 로딩·IntersectionObserver 섹션을 띄운다. 무한 스크롤 목록을 따라가면 전·후 개수가 달라진다.
// 스크롤하는 동안은 시계를 멈춘다(프레임·네트워크만 기다린다). 걸음 수는 페이지 높이를 따르는데, 걸음마다 시계를 돌리면
// 높이가 다른 전·후의 가상 시간이 달라져 캐러셀 위치가 어긋난다. 다 올라온 뒤 정해진 시간만 흘린다.
const scrollThrough = async (page) => {
  const { h, vh } = await evaluate(page.send, '({ h: document.documentElement.scrollHeight, vh: innerHeight })');
  for (let y = Math.round(vh * 0.8), i = 0; y < h && i < 80; y += Math.round(vh * 0.8), i++) {
    await evaluate(page.send, `void scrollTo(0, ${y})`);
    await calm(page);
  }
  await evaluate(page.send, 'void scrollTo(0, 0)');
  await advance(page, ACTION_MS);
};

// ── 서버 기록 ────────────────────────────────────────────────
// 서버를 `UIDIFF_RECORD=<파일> NODE_OPTIONS=--import record-writes.mjs` 로 띄우면 촬영 id(쿠키)별로 쓰기·로그가 그 파일에 쌓인다.
// 촬영 설정(쓰기 모드·응답 기록·재생·시계 시작 시각)은 <파일>.ctl.json 에 촬영 id 로 적는다.
const ctl = new Map();
// 서버가 요청마다 읽으므로 임시 파일에 쓰고 바꿔 끼운다(쓰는 중에 읽으면 빈 설정으로 스텁된다).
const saveCtl = (f) => {
  writeFileSync(`${f}.ctl.json.tmp`, JSON.stringify(ctl.get(f)));
  renameSync(`${f}.ctl.json.tmp`, `${f}.ctl.json`);
};
const setDefault = (f, entry) => {
  if (!f) return;
  ctl.set(f, { captures: {}, ...ctl.get(f), default: entry });
  saveCtl(f);
};
const setCapture = (f, id, entry) => {
  if (!f) return;
  const c = ctl.get(f) ?? { default: {}, captures: {} };
  if (entry) c.captures[id] = entry;
  else delete c.captures[id];
  ctl.set(f, c);
  saveCtl(f);
};
const lineCount = (f) => (f && existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0);
const runFrom = new Map();
const records = (f) =>
  !f || !existsSync(f)
    ? []
    : readFileSync(f, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(runFrom.get(f) ?? 0)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return {};
          }
        });
const originMasks = () => [config.before, config.after].filter(Boolean).map((o) => new RegExp(o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'));
const readWrites = (f, id) => {
  const masks = originMasks().concat((config.maskWrites ?? []).map((s) => new RegExp(s, 'g')));
  const mask = (s) => masks.reduce((acc, r) => acc.replace(r, '‹mask›'), s);
  // ignoreWrites: 페이지 조회·방문 기록 같은 추적 쓰기는 기록만 하고(스텁) 비교에서 뺀다.
  const ignore = (config.ignoreWrites ?? []).map((s) => new RegExp(s));
  return records(f)
    .filter((w) => w.id === id && w.method && !w.kind && !ignore.some((r) => r.test(`${w.method} ${w.path}`)))
    .flatMap((w) => [mask(`${w.method} ${w.path}`), ...w.body.map((b) => `  ${mask(b)}`)]);
};
// 서버 console.error·warn. 포트·시각처럼 전·후가 늘 다른 값은 가린다.
const logText = (w) => originMasks().reduce((s, r) => s.replace(r, '‹origin›'), `${w.level}: ${w.text}`).replace(/:\d{4,5}\b/g, ':‹port›');
const ignoreLog = (t) => ['^\\w+: \\[browser\\]', ...(config.ignoreLogs ?? [])].some((s) => new RegExp(s).test(t)); // [browser] 는 Next dev 가 브라우저 콘솔을 옮겨 찍은 것
const readLogs = (f, id) =>
  records(f)
    .filter((w) => w.id === id && w.kind === 'log')
    .map(logText)
    .filter((t) => !ignoreLog(t));
const readMisses = (f, id) => [...new Set(records(f).filter((w) => w.id === id && w.kind === 'miss').map((w) => `${w.method} ${w.path}`))];
const readNetErrors = (f, id) => records(f).filter((w) => w.id === id && w.kind === 'neterr').map((w) => `${w.method} ${w.host}${w.path} ${w.message}`);

const lineDiff = (a, b) => {
  if (a.join('\n') === b.join('\n')) return [];
  const dir = mkdtempSync(join(tmpdir(), 'ui-diff-w-'));
  writeFileSync(join(dir, 'a'), `${a.join('\n')}\n`);
  writeFileSync(join(dir, 'b'), `${b.join('\n')}\n`);
  const r = spawnSync('diff', ['-U2', join(dir, 'a'), join(dir, 'b')], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  return r.stdout.split('\n').slice(2).filter(Boolean);
};

// 픽셀 차이 영역을 요소 이름으로 바꾸려고, 글자·이미지를 가진 요소의 문서 좌표 상자를 모은다.
const BOXES = `(() => {
  const out = [];
  const sx = window.scrollX, sy = window.scrollY;
  for (const e of document.body.querySelectorAll('*')) {
    const own = e.tagName === 'IMG' ? 'img ' + (e.alt || '') : [...e.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(' ').replace(/\\s+/g, ' ').trim();
    if (!own) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const fixed = getComputedStyle(e).position === 'fixed';
    out.push([Math.round(r.left + (fixed ? 0 : sx)), Math.round(r.top + (fixed ? 0 : sy)), Math.round(r.width), Math.round(r.height), e.tagName.toLowerCase() + ' "' + own.slice(0, 24) + '"']);
  }
  return out;
})()`;

// 1px 미만 밀림 판별용. 모든 요소와 글자 덩어리의 [열쇠, x, y, 폭, 높이, 모양 요약, 종류] 를 낸다(위치·크기는 소수점). 열쇠는 body 에서 내려온 요소 경로다.
// 모양 요약은 색·테두리·글꼴 등 칠하는 속성과 ::before/::after·이미지 주소·SVG 도형이다. 위치를 정하는 속성(여백·크기·위치)은 상자로 잰다.
// 종류는 2 내용(글자·이미지·SVG·입력·배경 이미지), 1 배경·테두리·그림자만 칠하는 상자, 0 아무것도 칠하지 않는 상자다.
const RECTS = `(() => {
  const sx = window.scrollX, sy = window.scrollY, out = [], keys = new Map([[document.body, 'body']]), count = new Map(), range = document.createRange();
  const PAINT = ['color', 'backgroundColor', 'backgroundImage', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius', 'boxShadow', 'opacity', 'visibility', 'filter', 'outlineStyle', 'outlineColor', 'outlineWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textDecorationLine', 'textDecorationColor', 'textTransform', 'textShadow', 'fill', 'stroke', 'strokeWidth', 'clipPath', 'maskImage', 'objectFit', 'objectPosition'];
  const CONTENT = new Set(['img', 'picture', 'canvas', 'video', 'iframe', 'object', 'embed', 'input', 'textarea', 'select']), SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  const paint = (s) => PAINT.map((k) => s[k]).join(',');
  const pseudo = (e) => ['::before', '::after'].map((p) => { const s = getComputedStyle(e, p); return s.content === 'none' || s.content === 'normal' ? '' : s.content + paint(s); }).join('|');
  for (const e of document.body.querySelectorAll('*')) {
    const pk = keys.get(e.parentElement) ?? '?', i = count.get(pk) ?? 0;
    count.set(pk, i + 1);
    const key = pk + '>' + e.tagName.toLowerCase() + i;
    keys.set(e, key);
    const r = e.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const cs = getComputedStyle(e), fixed = cs.position === 'fixed', ox = fixed ? 0 : sx, oy = fixed ? 0 : sy;
    const content = CONTENT.has(e.tagName.toLowerCase()) || e instanceof SVGElement || cs.backgroundImage !== 'none';
    const box = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.boxShadow !== 'none' || cs.outlineStyle !== 'none' || SIDES.some((s) => cs['border' + s + 'Style'] !== 'none' && parseFloat(cs['border' + s + 'Width']) > 0);
    out.push([key, r.left + ox, r.top + oy, r.width, r.height, paint(cs) + '|' + pseudo(e) + '|' + (e.currentSrc || e.getAttribute('src') || '') + '|' + (e.getAttribute('d') || e.getAttribute('points') || ''), content ? 2 : box ? 1 : 0]);
    let t = 0;
    for (const c of e.childNodes) {
      if (c.nodeType !== 3 || !c.textContent.trim()) continue;
      range.selectNodeContents(c);
      const tr = range.getBoundingClientRect();
      out.push([key + '#' + t++, tr.left + ox, tr.top + oy, tr.width, tr.height, c.textContent, 2]);
    }
  }
  return out;
})()`;

// ── 촬영 ─────────────────────────────────────────────────────
const PROFILE = !!process.env.UIDIFF_PROFILE;
const CAPTURE_TIMEOUT = config.captureTimeoutMs ?? 120000;
let loginCookies = [];
// 촬영 id 쿠키 — 서버 기록 모듈이 이 값으로 요청을 촬영에 묶는다(포트는 쿠키를 가르지 않아 호스트마다 하나).
const idCookies = (id) => [...new Set([config.before, config.after].filter(Boolean).map((o) => new URL(o).hostname))].map((domain) => ({ name: 'uidiff', value: encodeURIComponent(id), domain, path: '/' }));
// 시나리오 cookies({ 이름: 값 }) — 그 화면을 열 때 두 서버 호스트에 넣는 쿠키(최근 로그인 표시처럼 쿠키로 정해지는 상태).
const scenarioCookies = (sc) => Object.entries(sc.cookies ?? {}).flatMap(([name, value]) => [...new Set([config.before, config.after].filter(Boolean).map((o) => new URL(o).hostname))].map((domain) => ({ name, value: String(value), domain, path: '/' })));
const blank = (error) => ({ error, errors: [], failed: [], writes: [], serverLogs: [], misses: [], boxes: [], rects: [] });

// cap: { id, base, rec(서버 기록 파일), record(응답 기록 파일), replay(재생할 응답 파일) }
// 서버가 백엔드·이미지 원본에 연결하지 못한 촬영(fetch failed·시간 초과)은 입력이 깨진 것이라 비교하지 않고 두 번까지 다시 찍는다.
const capture = async (cdp, sc, vp, cap) => {
  let shot;
  for (let attempt = 0; attempt < 3; attempt++) {
    const prev = shot?.netErrors;
    let timer;
    const c = { ...cap, id: attempt ? `${cap.id}r${attempt}` : cap.id };
    shot = await Promise.race([captureOnce(cdp, sc, vp, c), new Promise((r) => (timer = setTimeout(() => r(blank(`시간 초과 ${CAPTURE_TIMEOUT / 1000}초 (${cap.base}${sc.path})`)), CAPTURE_TIMEOUT).unref()))]).finally(() => clearTimeout(timer));
    shot.netErrors = [...readNetErrors(cap.rec, c.id), ...(shot.envFails ?? [])];
    shot.retries = attempt;
    // 실패가 없거나, 다시 찍어도 같은 실패면(일시적이 아니라 늘 나는 실패) 멈춘다.
    if (!shot.netErrors.length || (attempt && prev && [...new Set(shot.netErrors)].sort().join() === [...new Set(prev)].sort().join())) break;
  }
  return shot;
};
const captureOnce = async (cdp, sc, vp, cap) => {
  const asset = (f) => f?.replace(/\.responses\.jsonl$/, '.assets.jsonl');
  if (cap.record) for (const f of [cap.record, asset(cap.record)]) rmSync(f, { force: true });
  setCapture(cap.rec, cap.id, { mode: sc.writes ?? config.writes ?? 'stub', stubs: [...(sc.stubs ?? []), ...(config.stubs ?? [])], record: cap.record, replay: cap.replay, t0: T0 });
  const page = await openPage(cdp, vp, { clock: true, isolate: true, cookies: [...loginCookies, ...scenarioCookies(sc), ...idCookies(cap.id)], assets: { record: asset(cap.record), replay: asset(cap.replay), origin: new URL(cap.base).origin } });
  const t = [Date.now()];
  const server = () => ({ writes: readWrites(cap.rec, cap.id), serverLogs: readLogs(cap.rec, cap.id), misses: readMisses(cap.rec, cap.id) });
  try {
    await navigate(page, cap.base + sc.path);
    t.push(Date.now());
    for (const a of sc.actions ?? []) await runAction(page, a);
    t.push(Date.now());
    if (config.scrollThrough !== false) await scrollThrough(page);
    if (page.st.scrolled && config.scrollThrough !== false) {
      await evaluate(page.send, `void scrollTo(${page.st.scrolled[0]}, ${page.st.scrolled[1]})`);
      await advance(page, ACTION_MS);
    }
    for (let i = 0; i < 20 && (await evaluate(page.send, 'window.__uidiffDue?.() ?? 0').catch(() => 0)) > 0; i++) {
      await evaluate(page.send, 'window.__uidiffTick?.(0)').catch(() => {});
      await calm(page);
    }
    // capture: "viewport" 는 화면 크기만, "element" 는 captureSelector 요소만 찍는다(모달 열린 화면 등). 상자 좌표는 촬영 영역 기준으로 옮긴다.
    // viewport 는 지금 스크롤 위치의 화면 그대로다(scrollTo 동작으로 표 아래 가로 막대 등을 화면에 들여 찍는다). clip 은 문서 좌표.
    const at = sc.capture === 'viewport' ? await evaluate(page.send, '[scrollX, scrollY]') : null;
    const clip = sc.capture === 'element' ? await fitElement(page, vp, sc.captureSelector) : at ? { x: at[0], y: at[1], width: vp[0], height: vp[1] } : null;
    const masks = [...(config.mask ?? []), ...(sc.mask ?? [])];
    await evaluate(page.send, `(${MARK_MASKS})(${JSON.stringify(masks)})`);
    await evaluate(page.send, FREEZE);
    await within(evaluate(page.send, 'window.__uidiffFrame?.()'), 2000);
    const tokens = await evaluate(page.send, `(${SNAPSHOT})(${JSON.stringify({ mask: masks, maskText: [...(config.maskText ?? []), ...(sc.maskText ?? [])] })})`);
    const [cx, cy] = clip ? [clip.x, clip.y] : [0, 0];
    const boxes = (await evaluate(page.send, BOXES)).map(([x, y, ...r]) => [x - cx, y - cy, ...r]);
    const rects = config.subpixel === false ? [] : (await evaluate(page.send, RECTS)).map(([k, x, y, ...r]) => [k, x - cx, y - cy, ...r]);
    const measure = sc.measure ? await evaluate(page.send, `(${MEASURE})(${JSON.stringify(sc.measure)})`) : undefined;
    t.push(Date.now());
    const png = await screenshot(page, vp, clip);
    if (PROFILE) process.stderr.write(`  ${cap.id} nav ${t[1] - t[0]} act ${t[2] - t[1]} scroll+snap ${t[3] - t[2]} shot ${Date.now() - t[3]} frames ${page.st.frames} avg ${Math.round(page.st.frameMs / page.st.frames)}ms timeouts ${page.st.frameTimeouts ?? 0}\n`);
    const browserMisses = cap.replay ? [...page.st.assetMisses].map((u) => `브라우저 GET ${u}`) : [];
    if (page.st.restless) page.st.errors.push(`ui-diff: 프레임마다 DOM 이 바뀌어 안정을 기다리다 끊음 ${page.st.restless}회`);
    return { tokens, boxes, rects, png, fallback: page.st.fallback, measure, errors: [...new Set(page.st.errors)], errorDetails: page.st.errorDetails, failed: [...new Set(page.st.failed)], envFails: page.st.envFails, ...server(), misses: [...server().misses, ...browserMisses] };
  } catch (e) {
    return { ...blank(e.message), errors: page.st.errors, failed: page.st.failed, envFails: page.st.envFails, ...server() };
  } finally {
    await page.close();
    setCapture(cap.rec, cap.id, null);
  }
};

// 영역과 겹치는 요소를 겹친 넓이 순으로 2개까지 붙인다.
const describeRegion = ([x, y, w, h], boxes) =>
  boxes
    .map((bx) => [Math.max(0, Math.min(x + w, bx[0] + bx[2]) - Math.max(x, bx[0])) * Math.max(0, Math.min(y + h, bx[1] + bx[3]) - Math.max(y, bx[1])), bx[4]])
    .filter(([area]) => area > 0)
    .sort((p, q) => q[0] - p[0])
    .map(([, label]) => label)
    .filter((l, i, arr) => arr.indexOf(l) === i)
    .slice(0, 2);

// ── 비교 ─────────────────────────────────────────────────────
const tokenDiff = (a, b, ignore) => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-diff-tok-'));
  writeFileSync(join(dir, 'a'), `${a.join('\n')}\n`);
  writeFileSync(join(dir, 'b'), `${b.join('\n')}\n`);
  const r = spawnSync('diff', [join(dir, 'a'), join(dir, 'b')], { encoding: 'utf8', maxBuffer: 1 << 26 });
  rmSync(dir, { recursive: true, force: true });
  // 같은 바뀜(예: 카드 10장에서 같은 글자 변경)은 한 줄로 묶고 ×N 을 붙인다.
  const groups = new Map();
  const add = (core, text) => {
    const g = groups.get(core);
    if (g) g.n++;
    else groups.set(core, { text, n: 1 });
  };
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^(\d+)(?:,(\d+))?([acd])(\d+)(?:,(\d+))?$/);
    if (!m) continue;
    const [a1, a2, op, b1, b2] = [+m[1], +(m[2] ?? m[1]), m[3], +m[4], +(m[5] ?? m[4])];
    const removed = op === 'a' ? [] : a.slice(a1 - 1, a2);
    const added = op === 'd' ? [] : b.slice(b1 - 1, b2);
    const text = `${removed.join(' ')} ${added.join(' ')}`;
    if (ignore.some((re) => re.test(text))) continue;
    const at = op === 'a' ? a1 : a1 - 1;
    const before = a.slice(Math.max(0, at - 6), at).join(' ');
    const after = a.slice(op === 'a' ? a1 : a2, (op === 'a' ? a1 : a2) + 6).join(' ');
    const core = `${removed.length ? `[-${removed.join(' ')}-]` : ''}${added.length ? `{+${added.join(' ')}+}` : ''}`;
    add(core, `… ${before} ${core} ${after} …`.replace(/\s+/g, ' ').slice(0, 400));
  }
  return [...groups.values()].map((g) => (g.n > 1 ? `${g.text} ×${g.n}` : g.text));
};

// 다른 픽셀을 32px 칸으로 모아 영역 상자를 낸다. a2·b2(같은 쪽 재촬영)를 주면 그 둘이 달랐던 픽셀은 불안정으로 빼고 노란색으로 칠한다.
// diffThreshold 를 주면 채널별 절대차 대신 YIQ 지각 색차로 재고, 안티에일리어싱 픽셀은 includeAA 가 아니면 뺀다(Chromatic 과 같은 옵션 이름).
// rects({ before, after }, RECTS 결과)를 주면 1px 미만 밀림으로만 생긴 영역을 따로 뺀다.
const PIXEL = `async (srcs, threshold, diffThreshold, includeAA, rects) => {
  const load = (src) => src && new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ng; i.src = 'data:image/png;base64,' + src; });
  const [A, B, A2, B2] = await Promise.all(srcs.map(load));
  const w = Math.max(A.width, B.width), h = Math.max(A.height, B.height);
  const data = (img) => { if (!img) return null; const c = new OffscreenCanvas(w, h).getContext('2d'); c.fillStyle = '#ff00ff'; c.fillRect(0, 0, w, h); c.drawImage(img, 0, 0); return c.getImageData(0, 0, w, h).data; };
  const [da, db, da2, db2] = [A, B, A2, B2].map(data);
  const out = new OffscreenCanvas(w, h).getContext('2d');
  out.fillStyle = '#ff00ff'; out.fillRect(0, 0, w, h); out.drawImage(B, 0, 0); out.globalAlpha = 0.55; out.fillStyle = '#fff'; out.fillRect(0, 0, w, h);
  const od = out.getImageData(0, 0, w, h);
  const C = 32, cols = Math.ceil(w / C), rows = Math.ceil(h / C), grid = new Uint8Array(cols * rows), ugrid = new Uint8Array(cols * rows), cnt = new Uint32Array(cols * rows);
  // YIQ 색차·안티에일리어싱 판별은 pixelmatch(ISC License, Copyright (c) 2025 Mapbox)에서 옮겼다. 면이 불투명이라 알파 섞기는 뺐다.
  const same = (p, k, q, m) => p[k] === q[m] && p[k + 1] === q[m + 1] && p[k + 2] === q[m + 2];
  const Y = (d, k) => d[k] * 0.29889531 + d[k + 1] * 0.58662247 + d[k + 2] * 0.11448223;
  const I = (d, k) => d[k] * 0.59597799 - d[k + 1] * 0.2741761 - d[k + 2] * 0.32180189;
  const Q = (d, k) => d[k] * 0.21147017 - d[k + 1] * 0.52261711 + d[k + 2] * 0.31114694;
  const delta = (p, k, q, m, yOnly) => {
    if (same(p, k, q, m)) return 0;
    const y1 = Y(p, k), y2 = Y(q, m), dy = y1 - y2;
    if (yOnly) return dy;
    const di = I(p, k) - I(q, m), dq = Q(p, k) - Q(q, m), v = 0.5053 * dy * dy + 0.299 * di * di + 0.1957 * dq * dq;
    return y1 > y2 ? -v : v;
  };
  const around = (x, y, fn) => {
    for (let xx = Math.max(x - 1, 0); xx <= Math.min(x + 1, w - 1); xx++) for (let yy = Math.max(y - 1, 0); yy <= Math.min(y + 1, h - 1); yy++)
      if ((xx !== x || yy !== y) && fn(xx, yy, (yy * w + xx) * 4)) return true;
    return false;
  };
  const edge = (x, y) => (x === 0 || y === 0 || x === w - 1 || y === h - 1 ? 1 : 0);
  const manySiblings = (d, x, y) => { const k = (y * w + x) * 4; let zeroes = edge(x, y); return around(x, y, (_x, _y, m) => same(d, k, d, m) && ++zeroes > 2); };
  const antialiased = (d, d2, x, y) => {
    const k = (y * w + x) * 4;
    let zeroes = edge(x, y), min = 0, max = 0, minX, minY, maxX, maxY;
    const flat = around(x, y, (xx, yy, m) => {
      const v = delta(d, k, d, m, true);
      if (v === 0) return ++zeroes > 2;
      if (v < min) { min = v; minX = xx; minY = yy; } else if (v > max) { max = v; maxX = xx; maxY = yy; }
      return false;
    });
    if (flat || !min || !max) return false;
    return (manySiblings(d, minX, minY) && manySiblings(d2, minX, minY)) || (manySiblings(d, maxX, maxY) && manySiblings(d2, maxX, maxY));
  };
  const maxDelta = 35215 * (diffThreshold ?? 0) ** 2;
  const differs = diffThreshold == null
    ? (p, q, k) => Math.abs(p[k] - q[k]) > threshold || Math.abs(p[k + 1] - q[k + 1]) > threshold || Math.abs(p[k + 2] - q[k + 2]) > threshold
    : (p, q, k) => {
        if (Math.abs(delta(p, k, q, k)) <= maxDelta) return false;
        if (includeAA) return true;
        const x = (k / 4) % w, y = (k / 4 / w) | 0;
        return !antialiased(p, q, x, y) && !antialiased(q, p, x, y);
      };
  let n = 0, unstable = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4;
    if (!differs(da, db, k)) continue;
    const cell = ((y / C) | 0) * cols + ((x / C) | 0);
    if ((da2 && differs(da, da2, k)) || (db2 && differs(db, db2, k))) { unstable++; ugrid[cell] = 1; od.data[k] = 255; od.data[k + 1] = 200; od.data[k + 2] = 0; od.data[k + 3] = 255; continue; }
    n++; grid[cell] = 1; cnt[cell]++; od.data[k] = 255; od.data[k + 1] = 0; od.data[k + 2] = 0; od.data[k + 3] = 255;
  }
  const boxesOf = (g) => {
    const seen = new Uint8Array(g.length), out = [];
    for (let i = 0; i < g.length; i++) {
      if (!g[i] || seen[i]) continue;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; const q = [i], cells = []; seen[i] = 1;
      while (q.length) { const c = q.pop(), cx = c % cols, cy = (c / cols) | 0; cells.push(c); x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
        for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]]) { const nx = cx + dx, ny = cy + dy, j = ny * cols + nx; if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && g[j] && !seen[j]) { seen[j] = 1; q.push(j); } } }
      out.push({ box: [x0 * C, y0 * C, Math.min(w, (x1 + 1) * C) - x0 * C, Math.min(h, (y1 + 1) * C) - y0 * C], cells });
    }
    return out;
  };
  // 1px 미만 밀림: 32px 칸마다 칸에 걸친 요소·글자 덩어리를 전·후로 맞춰 본다. 모두 양쪽에 있고 칠하는 모양이 같으며, 칸 안에서 그려지는
  // 위치가 모두 1px 미만으로만 바뀌었으면(하나라도 움직였을 때) 그 칸을 차이에서 빼고 파란색으로 칠한다.
  // 그려지는 위치: 글자·이미지·SVG·입력 같은 내용(r[6]=2)은 위치·크기 전체, 배경·테두리만 칠하는 상자(1)는 칸 안에 든 가장자리, 아무것도 안 칠하는 상자(0)는 보지 않는다.
  const sgrid = new Uint8Array(cols * rows);
  let shiftedN = 0;
  if (rects) {
    const before = new Map(rects.before.map((r) => [r[0], r])), after = new Map(rects.after.map((r) => [r[0], r]));
    const byRow = Array.from({ length: rows }, () => []);
    for (const r of [...rects.before, ...rects.after]) for (let i = Math.max(0, Math.floor(r[2] / C)); i <= Math.min(rows - 1, Math.floor((r[2] + r[4]) / C)); i++) byRow[i].push(r);
    const onlyShift = (cell) => {
      const x = (cell % cols) * C, y = ((cell / cols) | 0) * C, x1 = x + C, y1 = y + C;
      const edge = (v, s0, s1, lo, hi, a0, a1) => v >= lo && v <= hi && s0 < a1 && s1 > a0;
      let moved = false;
      for (const key of new Set(byRow[(cell / cols) | 0].filter((r) => r[1] < x1 && r[1] + r[3] > x).map((r) => r[0]))) {
        const p = before.get(key), q = after.get(key);
        if (!p || !q || p[5] !== q[5] || p[6] !== q[6]) return false;
        let d = 0;
        if (p[6] === 2) d = Math.max(Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2]), Math.abs(p[3] - q[3]), Math.abs(p[4] - q[4]));
        else if (p[6] === 1)
          for (const r of [p, q]) {
            if (edge(r[1], r[2], r[2] + r[4], x, x1, y, y1)) d = Math.max(d, Math.abs(p[1] - q[1]));
            if (edge(r[1] + r[3], r[2], r[2] + r[4], x, x1, y, y1)) d = Math.max(d, Math.abs(p[1] + p[3] - q[1] - q[3]));
            if (edge(r[2], r[1], r[1] + r[3], y, y1, x, x1)) d = Math.max(d, Math.abs(p[2] - q[2]));
            if (edge(r[2] + r[4], r[1], r[1] + r[3], y, y1, x, x1)) d = Math.max(d, Math.abs(p[2] + p[4] - q[2] - q[4]));
          }
        if (d >= 1) return false;
        if (d > 0.01) moved = true;
      }
      return moved;
    };
    for (let cell = 0; cell < grid.length; cell++) {
      if (!grid[cell] || !onlyShift(cell)) continue;
      grid[cell] = 0; sgrid[cell] = 1; shiftedN += cnt[cell];
      const cx = (cell % cols) * C, cy = ((cell / cols) | 0) * C;
      for (let y = cy; y < Math.min(h, cy + C); y++) for (let x = cx; x < Math.min(w, cx + C); x++) {
        const k = (y * w + x) * 4;
        if (od.data[k] === 255 && od.data[k + 1] === 0 && od.data[k + 2] === 0) { od.data[k] = 40; od.data[k + 1] = 120; od.data[k + 2] = 255; }
      }
    }
  }
  n -= shiftedN;
  out.putImageData(od, 0, 0);
  const shifted = boxesOf(sgrid).map((c) => c.box);
  const regions = boxesOf(grid).map((c) => c.box), unstableRegions = boxesOf(ugrid).map((c) => c.box).sort((p, q) => q[2] * q[3] - p[2] * p[3]).slice(0, 5);
  const buf = new Uint8Array(await (await out.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { a: [A.width, A.height], b: [B.width, B.height], n, unstable, unstableRegions, shifted: { n: shiftedN, regions: shifted.slice(0, 5) }, ratio: n / (w * h), regions: regions.slice(0, 12), more: Math.max(0, regions.length - 12), png: btoa(s) };
}`;

const pixelDiff = async (cdp, srcs, rects) => {
  const page = await openPage(cdp, [800, 600]);
  try {
    return await evaluate(page.send, `(${PIXEL})(${JSON.stringify(srcs)}, ${config.pixelThreshold ?? 24}, ${config.diffThreshold ?? null}, ${!!config.diffIncludeAntiAliasing}, ${JSON.stringify(rects ?? null)})`);
  } finally {
    await page.close();
  }
};

// 개수까지 보는 차집합. 같은 줄이 여러 번이면 "×N" 으로 묶는다.
const setDiff = (a, b) => {
  const count = (xs) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
  const [ca, cb] = [count(a), count(b)];
  const minus = (p, q) => [...p].filter(([x, n]) => n > (q.get(x) ?? 0)).map(([x, n]) => (n - (q.get(x) ?? 0) > 1 ? `${x} ×${n - (q.get(x) ?? 0)}` : x));
  return { onlyBefore: minus(ca, cb), onlyAfter: minus(cb, ca) };
};

const compareCaptures = async (cdp, b, a, ignores, again = {}) => {
  const split = (t) => [t.slice(0, t.indexOf('‹layout›')), t.slice(t.indexOf('‹layout›') + 1)];
  const [bc, bl] = split(b.tokens);
  const [ac, al] = split(a.tokens);
  return {
    content: tokenDiff(bc, ac, ignores),
    layout: setDiff(bl, al),
    console: setDiff(b.errors, a.errors),
    network: setDiff(b.failed, a.failed),
    server: setDiff(b.serverLogs ?? [], a.serverLogs ?? []),
    writes: { before: b.writes.filter((l) => !l.startsWith(' ')).length, after: a.writes.filter((l) => !l.startsWith(' ')).length, diff: lineDiff(b.writes, a.writes) },
    px: await pixelDiff(cdp, [b.png, a.png, again.b?.png, again.a?.png], config.subpixel === false ? null : { before: b.rects ?? [], after: a.rects ?? [] }),
    flaky: [],
  };
};

// 두 번의 비교에서 둘 다 나온 차이만 남긴다. 한 번만 나온 것은 flaky 로 옮긴다. 픽셀은 c1 이 이미 불안정 픽셀을 뺀 값이다.
const intersect = (c1, c2) => {
  const both = (x, y) => x.filter((v) => y.includes(v));
  const only = (x, y) => x.filter((v) => !y.includes(v));
  const out = { ...c1, flaky: [...c1.flaky] };
  out.content = both(c1.content, c2.content);
  out.flaky.push(...only(c1.content, c2.content).map((h) => `내용 ${h.slice(0, 120)}`));
  for (const k of ['layout', 'console', 'network', 'server']) {
    out[k] = { onlyBefore: both(c1[k].onlyBefore, c2[k].onlyBefore), onlyAfter: both(c1[k].onlyAfter, c2[k].onlyAfter) };
    out.flaky.push(...only(c1[k].onlyAfter, c2[k].onlyAfter), ...only(c1[k].onlyBefore, c2[k].onlyBefore));
  }
  if (!c2.writes.diff.length) out.writes = c2.writes;
  return out;
};

// 판정. 스텁 응답을 받은 뒤의 화면과, 스텁한 경로를 말하는 서버 로그(응답 스키마 검사 오류 등)는 가짜 응답에서 나온 것이라
// 판정에서 빼고 참고로만 보인다. 조회인데 POST 로 가는 요청(미리보기·검색)은 passWrites 에 넣어야 화면을 제대로 비교한다.
const judge = (c, b, a, sc) => {
  const screenSame = !c.content.length && !c.layout.onlyBefore.length && !c.layout.onlyAfter.length && !c.console.onlyAfter.length && !c.network.onlyAfter.length && !c.px.n;
  const stubbed = (sc.writes ?? config.writes ?? 'stub') === 'stub' && (b.writes.length > 0 || a.writes.length > 0) && !sc.strictScreen;
  const stubPaths = [...new Set([...b.writes, ...a.writes].filter((l) => !l.startsWith(' ')).map((l) => (l.split(' ')[1] ?? '').replace(/\?.*$/, '').replace(/^\/api\//, '').replace(/^\//, '')))].filter(Boolean);
  const stubLogs = stubbed ? c.server.onlyAfter.filter((t) => stubPaths.some((p) => t.includes(p))) : [];
  const serverDiff = c.server.onlyAfter.filter((t) => !stubLogs.includes(t));
  return { stubbed, stubLogs, screenNote: stubbed && !screenSame, status: !c.writes.diff.length && !serverDiff.length && (screenSame || stubbed) ? 'same' : 'diff' };
};

// ── 실행 ─────────────────────────────────────────────────────
const pool = async (items, n, fn) => {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
};

const main = async () => {
  const chrome = await launchChrome();
  const cleanup = () => {
    chrome.proc.kill();
    rmSync(chrome.dir, { recursive: true, force: true });
  };
  // 중단(시간 상한·Ctrl-C)돼도 headless Chrome 과 임시 프로필을 남기지 않는다.
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => (cleanup(), process.exit(130)));
  const cdp = await connect(chrome.wsUrl).catch((e) => {
    cleanup();
    throw e;
  });
  const results = [];
  const recs = { before: config.record?.before, after: config.record?.after };
  for (const f of Object.values(recs)) if (f) runFrom.set(f, lineCount(f));
  try {
    const tLogin = Date.now();
    if (config.login) {
      // 로그인 요청은 실제로 보낸다(기록하는 서버에서 로그인할 때). 로그인한 컨텍스트의 쿠키를 화면마다 복사한다.
      for (const f of Object.values(recs)) setDefault(f, { mode: 'forward', pass: ['.'] });
      // 로그인 페이지도 가상 시계로 연다 — 하이드레이션이 끝나기 전에 입력하면 값이 지워져 빈 값으로 제출되는 경합이 없다.
      const page = await openPage(cdp, [1280, 900], { isolate: true, clock: Date.now() });
      try {
        await navigate(page, config.login.url);
        for (const a of config.login.actions ?? []) await runAction(page, a);
        // 주소가 바뀌어 쿠키가 생긴 것만 확인한다(넘어간 화면이 다 뜰 때까지 기다리지 않는다).
        const ok = (u) => (config.login.expectUrl ? new RegExp(config.login.expectUrl).test(u) : true);
        let url = await evaluate(page.send, 'location.href').catch(() => '');
        for (let t = 0; !ok(url) && t < 30000; t += 500) {
          await advance(page, 500);
          url = await evaluate(page.send, 'location.href').catch(() => '');
        }
        if (!ok(url)) throw new Error(`로그인 실패 추정: ${url}`);
        const { cookies } = await cdp.send('Storage.getCookies', { browserContextId: page.browserContextId });
        loginCookies = cookies.map(({ name, value, domain, path, secure, httpOnly, sameSite, expires }) => ({ name, value, domain, path, secure, httpOnly, ...(sameSite ? { sameSite } : {}), ...(expires > 0 ? { expires } : {}) }));
      } finally {
        await page.close();
      }
    }
    for (const f of Object.values(recs)) setDefault(f, { mode: config.writes ?? 'stub', pass: config.passWrites ?? [] });
    if (PROFILE) process.stderr.write(`  login ${Date.now() - tLogin}ms\n`);

    const viewports = config.viewports ?? { pc: [1440, 900] };
    const ignore = (config.ignoreText ?? []).map((s) => new RegExp(s));
    const jobs = config.scenarios.flatMap((sc) => (sc.viewports ?? Object.keys(viewports).slice(0, 1)).map((vpName) => ({ sc, vpName, id: `${sc.name}@${vpName}` }))).filter((j) => !only || only.test(j.id));
    // 출력 파일 이름이 겹치면 서로 덮어쓰고 촬영 기록이 섞인다.
    const names = jobs.map((j) => j.id.replace(/[^\p{L}\p{N}_@.-]+/gu, '_'));
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw new Error(`시나리오 이름이 겹침(파일 이름 ${dup})`);
    const REPLAY = config.replay !== false;

    const runJob = async ({ sc, vpName, id }) => {
      const t0 = Date.now();
      const safe = id.replace(/[^\p{L}\p{N}_@.-]+/gu, '_');
      const vp = viewports[vpName];
      const r = { id };
      // UIDIFF_BASELINE=<이전 출력 폴더>: 전 서버 대신 이전에 승인한 "후" 결과와 비교한다(수정 반복 때 새로 생긴 차이만 본다).
      const base = process.env.UIDIFF_BASELINE ? join(resolve(process.env.UIDIFF_BASELINE), safe) : null;
      const baseline = base
        ? existsSync(`${base}.after.png`)
          ? { tokens: readFileSync(`${base}.after.txt`, 'utf8').split('\n'), png: readFileSync(`${base}.after.png`).toString('base64'), ...blank(), ...(existsSync(`${base}.after.json`) ? JSON.parse(readFileSync(`${base}.after.json`, 'utf8')) : {}), error: undefined }
          : blank('기준 결과 없음')
        : null;
      // 데이터: "전" 첫 촬영(기준 대비면 기준 결과)의 백엔드 조회 응답을 이 화면의 모든 촬영에 돌려준다.
      const files = { before: join(outDir, `${safe}.before.responses.jsonl`), after: join(outDir, `${safe}.after.responses.jsonl`) };
      const isNew = sc.new && (!baseline || baseline.error);
      const data = REPLAY && !isNew ? (baseline ? (existsSync(`${base}.after.responses.jsonl`) ? `${base}.after.responses.jsonl` : undefined) : files.before) : undefined;
      const shot = (side, n, record) => capture(cdp, sc, vp, { id: `${RUN}.${safe}.${side}${n}`, base: config[side], rec: recs[side], record: REPLAY && record ? files[side] : undefined, replay: side === 'before' && n === 1 ? undefined : data });
      let b;
      let a;
      if (isNew) {
        a = await shot('after', 1, true);
        if (a.error) Object.assign(r, { status: 'error', error: { after: a.error } });
        else {
          // 비교할 전이 없으므로 후 촬영의 레이아웃 넘침·에러·쓰기를 그대로 「후에만」으로 남긴다.
          const only = (xs) => ({ onlyBefore: [], onlyAfter: xs });
          const png = Buffer.from(a.png, 'base64');
          const size = [png.readUInt32BE(16), png.readUInt32BE(20)];
          Object.assign(r, { status: 'new', content: [], layout: only(a.tokens.slice(a.tokens.indexOf('‹layout›') + 1)), console: only(a.errors), network: only(a.failed), server: only((a.serverLogs ?? []).filter((l) => l.startsWith('error'))), writes: { before: 0, after: a.writes.filter((l) => !l.startsWith(' ')).length, diff: a.writes.map((l) => `+${l}`) }, flaky: [], pixel: { ratio: 0, n: 0, unstable: 0, unstableRegions: [], shifted: { n: 0, regions: [] }, sizes: [size, size], regions: [], more: 0 }, files: safe, ...(a.fallback ? { fallback: [`후 ${a.fallback}`] } : {}), ...(a.measure ? { measure: { after: a.measure } } : {}) });
          writeFileSync(join(outDir, `${safe}.after.json`), JSON.stringify({ errors: a.errors, errorDetails: a.errorDetails, failed: a.failed, writes: a.writes, serverLogs: a.serverLogs, boxes: a.boxes }));
          writeFileSync(join(outDir, `${safe}.after.png`), png);
          writeFileSync(join(outDir, `${safe}.after.txt`), a.tokens.join('\n'));
        }
        r.ms = Date.now() - t0;
        results.push(r);
        process.stderr.write(`${r.status.padEnd(5)} ${id} (${r.ms}ms)\n`);
        return;
      }
      if (baseline) [b, a] = [baseline, await shot('after', 1, true)];
      else if (REPLAY) {
        b = await shot('before', 1, true);
        a = await shot('after', 1, true);
      } else [b, a] = await Promise.all([shot('before', 1), shot('after', 1)]);
      if (b.error || a.error) {
        r.status = 'error';
        // 전에서만 실패하면 신규 화면일 가능성이 크다.
        r.error = { before: b.error && !a.error && !baseline ? `${b.error} (신규 화면이면 시나리오에 "new": true)` : b.error, after: a.error };
      } else {
        const ignores = [...ignore, ...(sc.ignoreText ?? []).map((s) => new RegExp(s))];
        let c = await compareCaptures(cdp, b, a, ignores);
        // 재확인: 차이가 나면 같은 데이터로 한 번 더 찍는다. 같은 쪽 두 촬영이 다른 픽셀은 불안정으로 빼고, 두 번 다 나온 차이만 남긴다.
        if ((config.confirm ?? true) && judge(c, b, a, sc).status === 'diff') {
          const [b2, a2] = await Promise.all([baseline ? null : shot('before', 2), shot('after', 2)]);
          if (!b2?.error && !a2.error) {
            // 불안정 영역을 눈으로 볼 수 있게 재확인 촬영도 남긴다.
            if (b2) writeFileSync(join(outDir, `${safe}.before2.png`), Buffer.from(b2.png, 'base64'));
            writeFileSync(join(outDir, `${safe}.after2.png`), Buffer.from(a2.png, 'base64'));
            const c2 = await compareCaptures(cdp, b2 ?? b, a2, ignores);
            c = intersect(await compareCaptures(cdp, b, a, ignores, { a: a2, b: b2 }), c2);
          }
        } else if (c.console.onlyAfter.length || c.server.onlyAfter.length || c.network.onlyAfter.length) {
          // 재확인을 끈 경우에도 에러는 "후" 를 한 번 더 찍어 다시 나는 것만 남긴다.
          const again = await shot('after', 2);
          // 다시 찍기에 실패하면 비교할 근거가 없으므로 에러를 그대로 둔다.
          const keep = (list, seenIn) => {
            const seen = (e) => (seenIn ?? []).some((x) => e.startsWith(x.slice(0, 60)));
            return again.error ? [list, []] : [list.filter(seen), list.filter((e) => !seen(e))];
          };
          const [c1, c2] = keep(c.console.onlyAfter, again.errors);
          const [s1, s2] = keep(c.server.onlyAfter, again.serverLogs);
          const [n1, n2] = keep(c.network.onlyAfter, again.failed);
          c.console.onlyAfter = c1;
          c.server.onlyAfter = s1;
          c.network.onlyAfter = n1;
          c.flaky = [...c2, ...s2, ...n2];
        }
        const boxes = a.boxes?.length ? a.boxes : (b.boxes ?? []);
        const errorsOf = (x) => [...x.errors, ...x.failed, ...(x.serverLogs ?? []).filter((l) => l.startsWith('error'))];
        const sharedErrors = errorsOf(a).filter((e) => errorsOf(b).includes(e)).length;
        Object.assign(r, c, { sharedErrors, netErrors: [...new Set([...(b.netErrors ?? []), ...(a.netErrors ?? [])])], retries: (b.retries ?? 0) + (a.retries ?? 0), misses: a.misses, pixel: { ratio: c.px.ratio, n: c.px.n, unstable: c.px.unstable, unstableRegions: (c.px.unstableRegions ?? []).map((g) => [...g, describeRegion(g, boxes)]), shifted: { n: c.px.shifted?.n ?? 0, regions: (c.px.shifted?.regions ?? []).map((g) => [...g, describeRegion(g, boxes)]) }, sizes: [c.px.a, c.px.b], regions: c.px.regions.map((g) => [...g, describeRegion(g, boxes)]), more: c.px.more } });
        delete r.px;
        writeFileSync(join(outDir, `${safe}.after.json`), JSON.stringify({ errors: a.errors, errorDetails: a.errorDetails, failed: a.failed, writes: a.writes, serverLogs: a.serverLogs, boxes: a.boxes }));
        if (b.writes.length || a.writes.length) writeFileSync(join(outDir, `${safe}.writes.txt`), `# 전\n${b.writes.join('\n')}\n# 후\n${a.writes.join('\n')}\n`);
        writeFileSync(join(outDir, `${safe}.before.png`), Buffer.from(b.png, 'base64'));
        writeFileSync(join(outDir, `${safe}.after.png`), Buffer.from(a.png, 'base64'));
        if (c.px.n || c.px.unstable || c.px.shifted?.n) writeFileSync(join(outDir, `${safe}.diff.png`), Buffer.from(c.px.png, 'base64'));
        writeFileSync(join(outDir, `${safe}.before.txt`), b.tokens.join('\n'));
        writeFileSync(join(outDir, `${safe}.after.txt`), a.tokens.join('\n'));
        r.files = safe;
        // auto 가 예전 방식(captureBeyondViewport)으로 되돌아간 촬영 — 안쪽 스크롤 막대가 안 그려질 수 있다.
        const fb = [b.fallback && `전 ${b.fallback}`, a.fallback && `후 ${a.fallback}`].filter(Boolean);
        if (fb.length) r.fallback = fb;
        if (b.measure || a.measure) r.measure = { before: b.measure, after: a.measure };
        Object.assign(r, judge(c, b, a, sc));
      }
      r.ms = Date.now() - t0;
      results.push(r);
      process.stderr.write(`${r.status.padEnd(5)} ${id} (${r.ms}ms)\n`);
    };
    // forward(실제 쓰기) 화면은 dev 데이터를 바꿔 다른 화면에 영향을 주므로 끝에 하나씩 찍는다.
    const forward = (j) => (j.sc.writes ?? config.writes ?? 'stub') === 'forward';
    await pool(
      jobs.filter((j) => !forward(j)),
      config.parallel ?? 4,
      runJob,
    );
    await pool(jobs.filter(forward), 1, runJob);
    results.sort((p, q) => jobs.findIndex((j) => j.id === p.id) - jobs.findIndex((j) => j.id === q.id));
    // 어느 화면에도 묶이지 않은 서버 로그(요청 밖에서 난 것)
    const loose = (f) =>
      records(f)
        .filter((w) => !w.id && w.kind === 'log')
        .map(logText)
        .filter((t) => !ignoreLog(t));
    results.loose = setDiff(loose(recs.before), loose(recs.after));
  } finally {
    writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2));
    const md = report(results);
    writeFileSync(join(outDir, 'report.md'), md);
    writeHtml(outDir, results.map((r) => ({ ...r, extra: extraNotes(r) })), md.split('\n')[1]);
    const count = (s) => results.filter((r) => r.status === s).length;
    mkdirSync(join(homedir(), '.cache', 'ui-diff'), { recursive: true });
    // 화면 비교 탭이 세션·프로젝트별로 거를 수 있게 남긴다. 워크트리에서 돌려도 프로젝트는 원본 레포 경로다.
    // 브랜치는 비교 대상인 "후" 서버가 도는 폴더에서 먼저 읽는다 — 세션은 원본 체크아웃(main)에 두고 워크트리 서버를
    // 띄워 비교하면 실행 위치로는 main 이 남는다. 못 읽으면 실행 위치, 그다음 Paseo 세션 작업 폴더(PASEO_AGENT_CWD)로 본다.
    const gitIn = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout?.trim() || null;
    const afterServerCwd = () => {
      try {
        const { hostname, port } = new URL(config.after);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname) || !port) return null;
        if (WINDOWS) return winProcs('--listening').find((p) => p.ports.some((open) => open.port === Number(port)))?.cwd ?? null;
        const pid = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).stdout?.trim().split('\n')[0];
        if (!pid) return null;
        const cwdLine = spawnSync('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], { encoding: 'utf8' }).stdout?.split('\n').find((l) => l.startsWith('n'));
        return cwdLine ? cwdLine.slice(1) : null;
      } catch {
        return null;
      }
    };
    const repoCwd = [afterServerCwd(), process.cwd(), process.env.PASEO_AGENT_CWD].find((d) => d && gitIn(d, ['rev-parse', '--git-dir']));
    const git = (...args) => (repoCwd ? gitIn(repoCwd, args) : null);
    const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
    const where = { agent: process.env.PASEO_AGENT_ID || null, project: common ? dirname(common) : null, branch: git('rev-parse', '--abbrev-ref', 'HEAD') };
    appendFileSync(join(homedir(), '.cache', 'ui-diff', 'runs.jsonl'), `${JSON.stringify({ dir: outDir, at: new Date().toISOString(), meta: md.split('\n')[1], diff: count('diff'), error: count('error'), same: count('same'), new: count('new'), ...where })}\n`);
    cdp.close();
    if (chrome.proc.exitCode === null && chrome.proc.signalCode === null) {
      const exited = new Promise((r) => chrome.proc.once('exit', r));
      chrome.proc.kill();
      await exited;
    }
    try {
      rmSync(chrome.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
  process.stdout.write(`${report(results)}보기: ${join(outDir, 'report.html')}\n`);
};

// 되돌림·측정 표시(report.md·report.html 공용).
const extraNotes = (r) => [
  r.fallback ? `fullPage: beyondViewport 로 되돌림(안쪽 스크롤 막대가 안 그려질 수 있음) — ${r.fallback.join(' / ')}` : '',
  ...(r.measure ? (r.measure.before && r.measure.after && r.measure.before.join() === r.measure.after.join() ? r.measure.after.map((m) => `측정(전·후 같음) ${m}`) : [...(r.measure.before ?? []).map((m) => `측정 전 ${m}`), ...(r.measure.after ?? []).map((m) => `측정 후 ${m}`)]) : []),
].filter(Boolean);
const report = (results) => {
  const count = (s) => results.filter((r) => r.status === s).length;
  const L = [`# ui-diff 보고`, `전 ${process.env.UIDIFF_BASELINE ? `기준 ${process.env.UIDIFF_BASELINE}` : config.before} · 후 ${config.after} · 출력 ${outDir}`, `같음 ${count('same')} · 다름 ${count('diff')} · 실패 ${count('error')}${count('new') ? ` · 신규 ${count('new')}` : ''}`, ''];
  if (results.loose?.onlyAfter.length) L.push(`- 화면에 묶이지 않은 서버 로그 후에만: ${results.loose.onlyAfter.slice(0, 5).join(' | ')}`, '');
  const notes = (r) => [r.netErrors?.length ? `다시 찍어도 남은 연결 실패 ${r.netErrors.length}건: ${r.netErrors.slice(0, 2).join(' | ')}` : '', r.retries ? `연결 실패로 다시 찍음 ${r.retries}회` : '', r.sharedErrors ? `전·후 모두 난 에러 ${r.sharedErrors}건(콘솔·서버·4xx/5xx) → ${r.files}.after.json` : '', r.misses?.length ? `재생 기록에 없던 조회 ${r.misses.length}건(실시간 응답): ${r.misses.slice(0, 3).join(' | ')}` : '', r.pixel?.unstable ? `불안정 픽셀 ${r.pixel.unstable}개(같은 쪽 두 촬영이 달라 판정 제외): ${r.pixel.unstableRegions.slice(0, 3).map((g) => `${g[0]},${g[1]} ${g[2]}×${g[3]} ${g[4].join(' · ')}`).join(' | ')}` : '', ...extraNotes(r), r.pixel?.shifted?.n ? `1px 미만 밀림 픽셀 ${r.pixel.shifted.n}개(요소 위치·크기가 1px 미만으로만 바뀌어 판정 제외, diff.png 파란색): ${r.pixel.shifted.regions.slice(0, 3).map((g) => `${g[0]},${g[1]} ${g[2]}×${g[3]} ${g[4].join(' · ')}`).join(' | ')}` : ''].filter(Boolean);
  for (const r of results) {
    if (r.status === 'same') {
      L.push(`- 같음 ${r.id}${r.writes?.after ? ` (쓰기 ${r.writes.after}건 일치)` : ''}${r.flaky?.length ? ` · 1회성 차이 ${r.flaky.length}건 걸러짐` : ''}${r.screenNote ? ` · 스텁 응답 뒤 화면 차이(참고): 내용 ${r.content.length}곳, 픽셀 ${(r.pixel.ratio * 100).toFixed(2)}%` : ''}${r.stubLogs?.length ? ` · 스텁 응답 탓 서버 로그 ${r.stubLogs.length}건(참고)` : ''}${notes(r).map((n) => ` · ${n}`).join('')}`);
      continue;
    }
    if (r.status === 'error') {
      L.push(`- 실패 ${r.id}: 전 ${r.error.before ?? '정상'} / 후 ${r.error.after ?? '정상'}`);
      continue;
    }
    if (r.status === 'new') {
      const issues = [['레이아웃', r.layout], ['콘솔 에러', r.console], ['서버 로그', r.server], ['4xx·5xx', r.network]].filter(([, v]) => v.onlyAfter.length).map(([k, v]) => `${k}: ${v.onlyAfter.slice(0, 5).join(' | ')}`);
      L.push(`- 신규 ${r.id} ${r.pixel.sizes[1].join('×')}${r.writes.after ? ` · 쓰기 ${r.writes.after}건 → ${r.files}.after.json` : ''}${issues.map((t) => ` · ${t}`).join('')}${extraNotes(r).map((n) => ` · ${n}`).join('')}`);
      continue;
    }
    L.push(`## 다름 ${r.id}`);
    if (r.writes.diff.length) L.push(`- 쓰기 요청 전 ${r.writes.before}건 · 후 ${r.writes.after}건`, ...r.writes.diff.slice(0, 30).map((l) => `      ${l}`), ...(r.writes.diff.length > 30 ? [`      … ${r.writes.diff.length - 30}줄 더 → ${r.files}.writes.txt`] : []));
    else if (r.writes.after) L.push(`- 쓰기 요청 ${r.writes.after}건 일치`);
    if (r.stubbed) {
      if (r.screenNote) L.push(`- 스텁 응답 뒤 화면 차이(참고): 내용 ${r.content.length}곳, 픽셀 ${(r.pixel.ratio * 100).toFixed(2)}%`);
      if (r.stubLogs?.length) L.push(`- 스텁 응답 탓 서버 로그(참고): ${r.stubLogs.slice(0, 3).join(' | ')}`);
      const other = r.server.onlyAfter.filter((t) => !r.stubLogs?.includes(t));
      if (other.length) L.push(`- 서버 로그 후에만: ${other.slice(0, 8).join(' | ')}`);
      L.push('');
      continue;
    }
    if (r.content.length) L.push(`- 내용 ${r.content.length}곳`, ...r.content.slice(0, 15).map((h) => `  - ${h}`), ...(r.content.length > 15 ? [`  - … ${r.content.length - 15}곳 더`] : []));
    for (const [k, label] of [
      ['layout', '레이아웃'],
      ['console', '콘솔 에러'],
      ['server', '서버 로그'],
      ['network', '4xx·5xx'],
    ]) {
      const { onlyBefore = [], onlyAfter = [] } = r[k] ?? {};
      if (onlyAfter.length) L.push(`- ${label} 후에만: ${onlyAfter.slice(0, 8).join(' | ')}`);
      if (onlyBefore.length) L.push(`- ${label} 전에만: ${onlyBefore.slice(0, 8).join(' | ')}`);
    }
    if (r.flaky?.length) L.push(`- 1회성 차이(재확인에서 사라짐, 판정 제외) ${r.flaky.length}건: ${r.flaky.slice(0, 3).join(' | ')}`);
    if (r.pixel.n) {
      const [sa, sb] = r.pixel.sizes;
      L.push(`- 픽셀 ${(r.pixel.ratio * 100).toFixed(3)}%${sa.join() !== sb.join() ? ` (크기 전 ${sa.join('×')} 후 ${sb.join('×')})` : ''} → ${r.files}.diff.png`, ...r.pixel.regions.slice(0, 8).map((g) => `  - ${g[0]},${g[1]} ${g[2]}×${g[3]}${g[4]?.length ? ` ${g[4].join(' · ')}` : ''}`), ...(r.pixel.more ? [`  - … 영역 ${r.pixel.more}개 더`] : []));
    }
    for (const n of notes(r)) L.push(`- ${n}`);
    L.push('');
  }
  return `${L.join('\n')}\n`;
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
