import { Platform } from "react-native";

/*
 * 웹·데스크톱 전용 DOM 수집 코드. 네이티브(iOS·Android 앱)에서는 아무것도 하지 않는다.
 * 플러그인은 DOM 라이브러리 없이 타입 검사하므로 쓰는 전역만 느슨하게 선언한다.
 *
 * 남기는 것: 누른 요소의 구조(data-testid·role·태그)와 버튼 라벨(aria-label·title 앞 40자),
 * 그 칸에 열린 탭 종류, testid·라벨이 없으면 더 위의 testid·아이콘 이름, 다른 플러그인이 알린 기능 사용(플러그인·기능 이름),
 * 단축키, 화면 이동, 창 보임·포커스, 30초 단위 활동 여부, 스크롤 위치, 창 크기, JS 오류·console.error(리소스 로드 실패는 주소 종류·가장 가까운 testid·열린 탭 종류),
 * 200ms 넘는 긴 작업, 복사·붙여넣기·끌어 놓기, ⌘K 에서 Enter 로 고른 명령 이름(세션·파일은 종류만).
 * 남기지 않는 것: 입력칸에 친 글자, 요소 안 본문 글자(카드 제목·메모·고객 발화), 대화·질문 영역의 라벨,
 * 「<제목>, <상태>」 꼴 라벨의 제목, 라벨 안 주소, testid 안 파일 경로. 복사·붙여넣기·메시지 보내기는 글자 수만 남긴다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const document: any;
declare const window: any;
declare const location: { pathname: string; hash: string; search: string; host: string };
declare const history: any;
declare const navigator: { userAgent: string };

export type UsageEvent = Record<string, unknown> & { t: number; type: string };

const LABEL_MAX = 40;
const ACTIVITY_MS = 30_000;
const SCROLL_MS = 2_000;
const RESIZE_MS = 1_000;
const FLUSH_MS = 5_000;
const FLUSH_COUNT = 100;

function cut(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/\s+/g, " ");
  return text ? text.slice(0, max) : undefined;
}

function isTextInput(el: any): boolean {
  if (!el) return false;
  const tag = String(el.tagName ?? "").toLowerCase();
  return tag === "input" || tag === "textarea" || el.isContentEditable === true;
}

/** 대화·질문 내용이 라벨에 들어가는 영역. 여기서는 라벨을 버린다. */
const CONTENT_AREA = /^(assistant-message|user-message|question-form-card|question-form-option)/;
const RECOMMENDED = /\((권장|Recommended)\)\s*$/;

/**
 * 라벨에서 내용(세션·카드 제목 등)을 떼고 버튼 이름만 남긴다.
 * Paseo 와 플러그인은 「<제목>, <상태>, …」 꼴 라벨을 쓰므로 첫 쉼표 앞을 버리고, 상태 뒤 「: 설명」도 버린다.
 */
function buttonName(raw: string | undefined): string | undefined {
  // 주소(공개 링크·브라우저 탭 등)는 내용이라 「…」로 바꾼다.
  const label = raw?.replace(/(https?:\/\/|localhost:|127\.0\.0\.1:)\S+/g, "…");
  if (!label || !label.includes(", ")) return label;
  return ["…", ...label.split(", ").slice(1).map((part) => part.split(":")[0].trim())].join(", ").slice(0, LABEL_MAX);
}

/**
 * 탭 id(`workspace-tab-<id>`)에서 종류만 남긴다. 플러그인 패널은 「플러그인/패널」, 나머지는 세션 id·파일 경로를 버린 종류.
 * 플러그인 탭 id 는 `plugin_<workspace|agent>_<길이>_<플러그인>_<길이>_<패널>…` 꼴이다.
 */
function tabKind(id: string): string {
  const head = /^plugin_(?:workspace|agent)_(\d+)_/.exec(id);
  if (head) {
    const rest = id.slice(head[0].length);
    const plugin = rest.slice(0, Number(head[1]));
    const panel = /^_(\d+)_/.exec(rest.slice(plugin.length));
    return panel ? `${plugin}/${rest.slice(plugin.length + panel[0].length).slice(0, Number(panel[1]))}` : plugin;
  }
  return /^(agent|terminal|browser|file|setup|commit_diff|provider_subagent|working_diff|changes_tree|files|pull_request)(_|$)/.exec(id)?.[1] ?? "draft";
}

/** 파일 탭·닫기 버튼 testid 에 든 파일 경로(그대로 또는 base64)를 버린다. */
function safeTestid(testid: string): string {
  return testid.replace(/^(workspace-tab-(?:modified-)?file)_.*$/, "$1").replace(/^(workspace-file-close)-.*$/, "$1");
}

/** 요소가 든 칸(workspace-pane)에 열린 탭의 종류. */
function openTab(start: any): string | undefined {
  const tab = start?.closest?.('[data-testid^="workspace-pane-"]')?.querySelector('[data-testid^="workspace-tab-"][aria-selected="true"]');
  return tab ? tabKind(String(tab.getAttribute("data-testid")).slice("workspace-tab-".length)) : undefined;
}

/** 리소스 주소의 종류만 남긴다(data·blob·file·same-origin·localhost·remote·relative 등). 주소·경로·파일 이름은 버린다. */
function srcKind(raw: unknown): string {
  const src = String(raw ?? "").trim();
  if (!src) return "empty";
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(src)?.[1]?.toLowerCase();
  if (!scheme) return src.startsWith("//") ? "remote" : "relative";
  if (scheme !== "http" && scheme !== "https") return scheme;
  try {
    const url = new URL(src);
    if (url.host === location.host) return "same-origin";
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname) ? "localhost" : "remote";
  } catch {
    return "invalid";
  }
}

/** 누른 요소를 글자 없이 식별한다. 가까운 조상에서 testid·role·라벨을 찾는다. */
function describe(start: any) {
  const testids: string[] = [];
  let role: string | undefined;
  let roleEl: any;
  let label: string | undefined;
  let content = false;
  let el = start;
  for (let depth = 0; el && el.getAttribute && depth < 8; depth++, el = el.parentElement) {
    const testid = el.getAttribute("data-testid");
    if (testid && testids.length < 3) testids.push(safeTestid(testid));
    if (testid && CONTENT_AREA.test(testid)) content = true;
    if (!role && el.getAttribute("role")) [role, roleEl] = [el.getAttribute("role"), el];
    label ??= cut(el.getAttribute("aria-label") ?? el.getAttribute("title"), 200);
  }
  // testid·라벨이 없는 요소(플러그인 패널 안 버튼 등)는 더 위의 가장 가까운 testid, 안의 아이콘 이름을 남긴다.
  let far = {};
  if (testids.length === 0 && !label && start?.closest) {
    const nearId = start.closest("[data-testid]")?.getAttribute("data-testid");
    const near = nearId ? safeTestid(nearId) : undefined;
    const svg = start.closest("svg") ?? roleEl?.querySelector("svg");
    const icon = /\blucide-([a-z0-9-]+)/.exec(String(svg?.getAttribute("class") ?? ""))?.[1];
    far = {
      within: near ? [near] : undefined,
      icon,
    };
  }
  const input = isTextInput(start);
  // 선택지는 글자 대신 권장안이었는지만 남긴다(권장안을 고른 비율을 보려고).
  const recommended = role === "radio" && label ? RECOMMENDED.test(label) : undefined;
  // 입력칸 라벨은 placeholder 나 질문 원문이라 버린다. 메시지 입력칸은 testid 로 구분된다.
  const choice = role === "radio" || role === "radiogroup" || role === "option" || role === "checkbox";
  const kept = content || input || choice ? undefined : buttonName(label)?.slice(0, LABEL_MAX);
  return {
    tag: String(start?.tagName ?? "").toLowerCase() || undefined,
    testid: testids[0],
    within: testids.length > 1 ? testids.slice(1) : undefined,
    ...far,
    // 워크스페이스 칸 안이면 그 칸에 열린 탭 종류(플러그인 패널은 「플러그인/패널」). 어느 플러그인 패널에서 눌렀는지 본다.
    tab: openTab(start),
    role,
    label: kept,
    recommended,
    input: input || undefined,
  };
}

/**
 * ⌘K 커맨드 센터에서 Enter 로 고른 행. 강조 행은 속성 없이 배경색으로만 구분되므로 다른 행과 배경이 다른 행을 찾는다.
 * 명령은 이름을, 세션·파일은 제목·경로 대신 종류만 남긴다.
 */
function commandPick() {
  const rows: any[] = Array.from(document.querySelectorAll('[data-testid="command-center-results"] [role="button"]'));
  if (rows.length === 0) return { rows: 0 };
  const bg = rows.map((row) => window.getComputedStyle(row).backgroundColor);
  const count = (color: string) => bg.filter((c) => c === color).length;
  const index = rows.length === 1 ? 0 : bg.findIndex((c) => count(c) === 1);
  const tab = document.querySelector('[data-testid^="command-center-tab-"][aria-selected="true"], [data-testid^="command-center-tab-"][aria-checked="true"]');
  const base = { rows: rows.length, index: index >= 0 ? index : undefined, tab: tab?.getAttribute("data-testid")?.slice("command-center-tab-".length) };
  const row = rows[index];
  if (!row) return base;
  const testid = String(row.getAttribute("data-testid") ?? "");
  if (testid.startsWith("command-center-file-row-")) return { ...base, kind: "file" };
  if (row.querySelector('[data-testid^="command-center-workspace-"]')) return { ...base, kind: "workspace" };
  return { ...base, kind: "command", label: buttonName(cut(row.textContent, 200))?.slice(0, LABEL_MAX) };
}

function currentPath(): string {
  return location.pathname + location.search + location.hash;
}

/**
 * 앱 전체 이벤트를 듣고 묶어서 send 로 넘긴다. 돌려주는 함수로 듣기를 멈추고 남은 것을 보낸다.
 * send 가 실패한 묶음은 버린다(기록이 앱 동작을 막지 않게).
 */
export function startUsageCapture(send: (events: UsageEvent[]) => Promise<unknown>): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};

  const sid = Math.random().toString(36).slice(2, 10);
  let buffer: UsageEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    send(batch).catch(() => {});
  };

  const push = (type: string, fields: Record<string, unknown> = {}) => {
    buffer.push({ t: Date.now(), type, sid, path: currentPath(), ...fields });
    if (buffer.length >= FLUSH_COUNT) flush();
    else flushTimer ??= setTimeout(flush, FLUSH_MS);
  };

  const listeners: [any, string, (event: any) => void, boolean][] = [];
  const on = (target: any, type: string, fn: (event: any) => void, capture = true) => {
    target.addEventListener(type, fn, capture);
    listeners.push([target, type, fn, capture]);
  };

  // 활동: 사용자가 실제로 만지고 있는지를 30초에 한 번까지만 남긴다(체류 시간 계산용).
  let lastActivity = 0;
  const activity = () => {
    const now = Date.now();
    if (now - lastActivity < ACTIVITY_MS) return;
    lastActivity = now;
    push("activity");
  };

  on(document, "click", (e) => push("click", { target: describe(e.target), button: e.button }));
  on(document, "contextmenu", (e) => push("contextmenu", { target: describe(e.target) }));
  on(document, "keydown", (e) => {
    activity();
    if (e.repeat || e.isComposing) return;
    if (["Meta", "Control", "Shift", "Alt", "CapsLock", "Process"].includes(e.key)) return; // 수정키 단독은 단축키가 아니다
    const mod = e.metaKey || e.ctrlKey || e.altKey;
    const named = typeof e.key === "string" && e.key.length > 1; // Enter·Escape·Tab·화살표·F키
    const typing = isTextInput(e.target);
    // 글자 키는 단축키(수정키 동반)일 때만, 입력칸 안의 이름 있는 키는 Enter·Escape·Tab 만 남긴다.
    if (!mod && !named) return;
    if (!mod && typing && !["Enter", "Escape", "Tab"].includes(e.key)) return;
    // 메시지를 보낼 때(입력칸 Enter, Shift 없음) 글자 수만 남긴다. 내용은 남기지 않는다.
    const sent = e.key === "Enter" && !e.shiftKey && typing ? String(e.target?.value ?? e.target?.textContent ?? "").length : undefined;
    push("key", {
      key: e.key,
      chars: sent,
      meta: e.metaKey || undefined,
      ctrl: e.ctrlKey || undefined,
      alt: e.altKey || undefined,
      shift: e.shiftKey || undefined,
      inInput: typing || undefined,
      target: describe(e.target),
      pick: e.key === "Enter" && e.target?.getAttribute?.("data-testid") === "command-center-input" ? commandPick() : undefined,
    });
  });
  // 복사·붙여넣기·끌어 놓기: 어디서 했는지와 글자 수·파일 수만 남긴다.
  on(document, "copy", (e) =>
    push("copy", { target: describe(e.target), chars: String(window.getSelection?.() ?? "").length }),
  );
  on(document, "paste", (e) =>
    push("paste", {
      target: describe(e.target),
      chars: String(e.clipboardData?.getData?.("text") ?? "").length,
      files: e.clipboardData?.files?.length || undefined,
    }),
  );
  on(document, "drop", (e) => push("drop", { target: describe(e.target), files: e.dataTransfer?.files?.length ?? 0 }));
  // 플러그인 기능 사용: 클릭으로 잡히지 않는 사용(패널 열기·슬래시 명령 등)을 다른 플러그인이
  // window.dispatchEvent(new CustomEvent("paseo-usage", { detail: { plugin, feature } })) 로 알린다. 이름만 남긴다.
  on(window, "paseo-usage", (e) => {
    const { plugin, feature } = e.detail ?? {};
    const name = /^[a-z0-9][a-z0-9:/_-]{0,39}$/i;
    if (typeof plugin === "string" && typeof feature === "string" && name.test(plugin) && name.test(feature)) {
      push("plugin.use", { plugin, feature });
    }
  }, false);
  on(document, "pointerdown", activity);
  on(document, "pointermove", activity);
  on(document, "wheel", activity);

  let lastScroll = 0;
  on(document, "scroll", (e) => {
    const now = Date.now();
    if (now - lastScroll < SCROLL_MS) return;
    lastScroll = now;
    const el = e.target?.scrollTop !== undefined ? e.target : document.scrollingElement;
    const max = el ? el.scrollHeight - el.clientHeight : 0;
    push("scroll", {
      target: describe(el),
      ratio: max > 0 ? Math.round((el.scrollTop / max) * 100) / 100 : 0,
    });
  });

  on(document, "visibilitychange", () => {
    push("visibility", { state: document.visibilityState });
    if (document.visibilityState === "hidden") flush();
  }, false);
  on(window, "focus", () => push("window.focus"), false);
  on(window, "blur", () => push("window.blur"), false);

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  on(window, "resize", () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => push("resize", { w: window.innerWidth, h: window.innerHeight }), RESIZE_MS);
  }, false);

  on(window, "error", (e) => {
    // 리소스 로드 실패(img 등)는 message 가 없다. 어느 리소스인지 주소 종류·가장 가까운 testid·열린 탭 종류로 남긴다.
    const el = e.target?.tagName ? e.target : undefined;
    const nearId = el?.closest?.("[data-testid]")?.getAttribute("data-testid");
    push("error", {
      message: cut(e.message, 500) ?? `resource: ${String(el?.tagName ?? "").toLowerCase()}`,
      source: cut(e.filename, 300),
      line: e.lineno,
      col: e.colno,
      stack: cut(e.error?.stack, 2000),
      srcKind: el ? srcKind(el.getAttribute?.("src") ?? el.getAttribute?.("href")) : undefined,
      within: nearId ? safeTestid(nearId) : undefined,
      tab: el ? openTab(el) : undefined,
    });
  });
  on(window, "unhandledrejection", (e) => {
    const reason = e.reason;
    push("error.rejection", {
      message: cut(reason?.message ?? String(reason), 500),
      stack: cut(reason?.stack, 2000),
    });
  }, false);

  // 오류 경계가 잡은 React 오류는 window error 로 오지 않고 console.error 로만 남는다.
  const originalConsoleError = console.error;
  let stopped = false;
  let lastConsole = "";
  const patchedConsoleError = (...args: unknown[]) => {
    try {
      const first = args[0];
      const message = cut(first instanceof Error ? first.message : typeof first === "string" ? first : JSON.stringify(first), 300) ?? "";
      if (!stopped && message !== lastConsole) {
        lastConsole = message;
        const err = args.find((a) => a instanceof Error) as Error | undefined;
        push("error.console", { message, stack: cut(err?.stack, 2000) });
      }
    } catch {
      // 기록 실패는 무시한다.
    }
    originalConsoleError.apply(console, args);
  };
  console.error = patchedConsoleError;

  // 화면이 멈춘 시간: 200ms 넘는 긴 작업을 남긴다(어느 화면이 버벅이는지).
  let longTasks: any = null;
  if (typeof window.PerformanceObserver === "function") {
    try {
      longTasks = new window.PerformanceObserver((list: any) => {
        for (const entry of list.getEntries()) {
          if (entry.duration >= 200) push("longtask", { ms: Math.round(entry.duration) });
        }
      });
      longTasks.observe({ type: "longtask", buffered: false });
    } catch {
      longTasks = null;
    }
  }

  // 화면 이동: 라우터가 쓰는 history API 를 감싸 경로가 바뀔 때마다 남긴다.
  let lastPath = currentPath();
  const routeChanged = (how: string) => {
    const path = currentPath();
    if (stopped || path === lastPath) return;
    push("route", { from: lastPath, how });
    lastPath = path;
  };
  const originalPush = history.pushState;
  const originalReplace = history.replaceState;
  const patchedPush = function (this: unknown, ...args: unknown[]) {
    const result = originalPush.apply(this, args);
    routeChanged("push");
    return result;
  };
  const patchedReplace = function (this: unknown, ...args: unknown[]) {
    const result = originalReplace.apply(this, args);
    routeChanged("replace");
    return result;
  };
  history.pushState = patchedPush;
  history.replaceState = patchedReplace;
  on(window, "popstate", () => routeChanged("pop"), false);
  on(window, "hashchange", () => routeChanged("hash"), false);

  push("session.start", {
    ua: navigator.userAgent,
    w: window.innerWidth,
    h: window.innerHeight,
    dpr: window.devicePixelRatio,
    visibility: document.visibilityState,
    focused: typeof document.hasFocus === "function" ? document.hasFocus() : undefined,
  });

  return () => {
    stopped = true;
    for (const [target, type, fn, capture] of listeners) target.removeEventListener(type, fn, capture);
    if (resizeTimer) clearTimeout(resizeTimer);
    // 다른 호스트의 것이 그 위에 또 감쌌으면 건드리지 않는다. 남은 것은 stopped 라 기록하지 않는다.
    if (console.error === patchedConsoleError) console.error = originalConsoleError;
    longTasks?.disconnect();
    if (history.pushState === patchedPush) history.pushState = originalPush;
    if (history.replaceState === patchedReplace) history.replaceState = originalReplace;
    push("session.stop");
    flush();
  };
}
