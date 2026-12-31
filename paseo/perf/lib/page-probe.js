// 시험용 화면에만 심는 계측(제품 코드에는 들어가지 않는다). 앱 스크립트보다 먼저 돈다.
(() => {
  if (window.top !== window || location.protocol === "about:") return;
  const PLUGIN = /paseo-plugin:\/\/[^/]+\/([^/)]+)\//;
  const owner = () => PLUGIN.exec(new Error().stack ?? "")?.[1] ?? null;
  const perf = (window.__perf = { long: [], calls: [], subs: new Map(), commits: [], render: false });

  // 화면이 바뀐 시각: 조건이 참이 된 뒤 그 프레임이 그려진 때.
  for (const type of ["click", "contextmenu"]) addEventListener(type, (e) => (perf.clickAt = e.timeStamp), true);
  addEventListener("mousedown", (e) => (perf.downAt = e.timeStamp), true);
  addEventListener("keydown", (e) => (perf.keyAt = e.timeStamp), true);
  const painted = () => new Promise((done) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => done(performance.now()); c.port2.postMessage(0); }));
  perf.painted = painted;
  perf.when = (check, ms = 20000) =>
    new Promise((done, fail) => {
      const start = performance.now();
      const step = () => {
        let hit = false;
        try { hit = check(); } catch {}
        if (hit) return painted().then(done);
        if (performance.now() - start > ms) return fail(new Error("화면이 바뀌지 않음: " + check));
        requestAnimationFrame(step);
      };
      step();
    });
  // 브라우저 탭의 webview 와 카드의 iframe 이 다 뜬 때(두 이벤트 모두 위로 올라오지 않아 내려가는 단계에서 듣는다. load 는 window 를 거치지 않아 document 에 건다).
  document.addEventListener("dom-ready", () => (perf.domReady = performance.now()), true);
  const loads = [];
  document.addEventListener("load", (e) => e.target instanceof HTMLIFrameElement && loads.push({ at: performance.now(), frame: e.target }), true);
  let readyAt = 0;
  addEventListener("message", ({ data }) => (data?.askForm === "ready" || data?.playground === "ready") && (readyAt = performance.now()));
  /** 다음에 도착하는 kind 카드가 조작 가능해질 때까지. 프레임 수만큼 새로 떠야 하고, 폼·플레이그라운드는 준비됐다는 알림도 와야 한다. */
  perf.card = async (kind, frames) => {
    const since = performance.now();
    const from = () => perf.arrived[kind];
    // 답할 판은 앞 카드의 프레임을 내리고 새 카드의 프레임을 띄우므로 개수가 아니라 새 프레임이 생겼는지로 본다. 판이 행보다 먼저 뜰 수 있어 부른 뒤에 뜬 프레임을 모두 센다.
    const before = new Set(document.querySelectorAll("iframe"));
    let mounted = null;
    const to = await perf.when(() => ([...document.querySelectorAll("iframe")].some((f) => !before.has(f)) && (mounted ??= performance.now()), from() > since && new Set(loads.filter((l) => l.at > since).map((l) => l.frame)).size >= frames && (kind === "design-pick" || readyAt > since)));
    return { from: from(), mounted, to };
  };
  // 프로파일 시계와 performance.now 를 맞추는 표시.
  perf.sync = function __perfSync() { const t = performance.now(); while (performance.now() - t < 8); return t; };
  new PerformanceObserver((list) => list.getEntries().forEach((e) => perf.long.push({ at: e.startTime, ms: e.duration }))).observe({ type: "longtask", buffered: true });

  // 플러그인이 건 타이머·전역 리스너·관찰자 중 살아 있는 것.
  const live = (perf.live = { interval: new Map(), timeout: new Map(), listener: new Map(), observer: new Map() });
  for (const [kind, set, clear] of [["interval", "setInterval", "clearInterval"], ["timeout", "setTimeout", "clearTimeout"]]) {
    const add = window[set];
    const remove = window[clear];
    window[set] = function (fn, ...rest) {
      const by = perf.track ? owner() : null;
      if (!by || typeof fn !== "function") return add.call(window, fn, ...rest);
      const id = add.call(window, kind === "timeout" ? (...a) => (live.timeout.delete(id), fn(...a)) : fn, ...rest);
      live[kind].set(id, by);
      return id;
    };
    window[clear] = (id) => (live[kind].delete(id), remove.call(window, id));
  }
  for (const target of [window, document]) {
    const { addEventListener: add, removeEventListener: remove } = target;
    const key = (type, _fn, o) => `${type}|${typeof o === "object" ? !!o?.capture : !!o}`;
    const seen = new WeakMap();
    target.addEventListener = function (type, fn, o) {
      const by = perf.track && fn ? owner() : null;
      if (by) {
        const token = {};
        const m = seen.get(fn) ?? seen.set(fn, new Map()).get(fn);
        if (!m.has(key(type, fn, o))) {
          const drop = () => (live.listener.delete(token), m.delete(key(type, fn, o)));
          m.set(key(type, fn, o), token);
          live.listener.set(token, by);
          o?.signal?.addEventListener("abort", drop);
          if (o?.once) add.call(target, type, drop, { once: true, capture: !!o.capture });
        }
      }
      return add.call(target, type, fn, o);
    };
    target.removeEventListener = function (type, fn, o) {
      const token = fn && seen.get(fn)?.get(key(type, fn, o));
      if (token) (live.listener.delete(token), seen.get(fn).delete(key(type, fn, o)));
      return remove.call(target, type, fn, o);
    };
  }
  for (const name of ["MutationObserver", "ResizeObserver", "IntersectionObserver"]) {
    const Base = window[name];
    window[name] = class extends Base {
      #ref = new WeakRef(this); // 플러그인이 놓은 관찰자를 이 장부가 붙들지 않게 한다.
      #seen = new WeakSet();
      #count = 0;
      observe(node, ...rest) {
        const by = perf.track ? owner() : null;
        if (by && !this.#seen.has(node)) (this.#seen.add(node), this.#count++, live.observer.set(this.#ref, by));
        return super.observe(node, ...rest);
      }
      unobserve(node) {
        if (this.#seen.delete(node) && --this.#count === 0) live.observer.delete(this.#ref);
        return super.unobserve(node);
      }
      disconnect() { this.#seen = new WeakSet(); this.#count = 0; live.observer.delete(this.#ref); return super.disconnect(); }
    };
  }
  perf.counts = () => {
    for (const ref of live.observer.keys()) if (!ref.deref()) live.observer.delete(ref);
    const count = (m) => m.size;
    return { interval: count(live.interval), timeout: count(live.timeout), listener: count(live.listener), observer: count(live.observer), subscription: perf.subs.size, webview: document.querySelectorAll("webview").length, iframe: document.querySelectorAll("iframe").length };
  };

  perf.attached = () => {
    let n = 1;
    for (const walker = document.createTreeWalker(document); walker.nextNode(); ) n++;
    return n;
  };

  // 플러그인 RPC·구독 요청. 압축 코덱을 광고하지 않게 해 프레임을 글로 읽는다.
  const send = WebSocket.prototype.send;
  const asked = new Map(); // 구독 요청 id → 이름. 해제는 응답이 준 구독 id 로 온다.
  WebSocket.prototype.send = function (data) {
    if (typeof data === "string") {
      if (data.includes('"hello"') && data.includes("frame_codecs")) {
        const m = JSON.parse(data);
        if (m.capabilities) delete m.capabilities.frame_codecs;
        data = JSON.stringify(m);
      } else if (data.includes('"plugin.rpc.') || data.includes('"subscription.release.request"')) {
        const m = JSON.parse(data);
        const msg = m.message ?? m;
        if (msg.type === "plugin.rpc.invoke.request") perf.calls.push({ at: performance.now(), plugin: msg.pluginId, method: msg.method, input: JSON.stringify(msg.input ?? null).slice(0, 200) });
        else if (msg.type === "plugin.rpc.subscribe.request") asked.set(msg.requestId, `${msg.pluginId}/${msg.method}`);
        else if (msg.type === "subscription.release.request") perf.subs.delete(msg.subscriptionId);
      }
    }
    return send.call(this, data);
  };

  // 데몬에서 카드 행이 도착한 시각(카드 종류별 마지막).
  perf.arrived = {};
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args);
      super.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") return;
        if (data.includes('"plugin.rpc.subscribe.response"') || data.includes('"plugin.rpc.closed"')) {
          const m = JSON.parse(data);
          const { type, payload } = m.message ?? m;
          if (type === "plugin.rpc.subscribe.response" && asked.has(payload.requestId)) perf.subs.set(payload.subscriptionId, asked.get(payload.requestId));
          else if (type === "plugin.rpc.closed") perf.subs.delete(payload.subscriptionId);
        }
        if (data.length < 200_000) for (const [, kind] of data.matchAll(/"kind":"(ask-form|design-pick|component-playground)"/g)) perf.arrived[kind] = performance.now();
      });
    }
  };

  // React 커밋마다 다시 그린 사이드바 줄. DevTools 와 같은 방법(커밋된 트리에서 PerformedWork 표시가 있는 함수 컴포넌트)으로 센다.
  const FUNCTION_TAGS = new Set([0, 11, 14, 15]);
  const walk = (next, prev, out) => {
    if (FUNCTION_TAGS.has(next.tag) && (!prev || next.flags & 1)) out.push(next);
    if (prev && next.child === prev.child) return;
    for (let c = next.child; c; c = c.sibling) walk(c, c.alternate, out);
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(), supportsFiber: true, isDisabled: false, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    inject() { return 1; },
    onCommitFiberRoot(_id, root) {
      if (!perf.render) return;
      const out = [];
      walk(root.current, root.current.alternate, out);
      const rows = new Set();
      let total = 0;
      for (const f of out) {
        total++;
        // 줄을 그린 컴포넌트인지는 이름이 아니라 「누르는 줄 하나를 바로 감싼 Pressable」 로 본다. 컴포넌트를 나눠도 같은 값이 나온다.
        const host = f.child?.stateNode instanceof HTMLElement ? f.child.stateNode : null;
        const label = host?.matches?.("[role=button][aria-label]") ? host.getAttribute("aria-label") : null;
        if (label && /^시험 [\w-]+, (?!작업 완료|펼쳐|접기|읽음)/.test(label)) rows.add(/^시험 ([\w-]+)/.exec(label)[1]);
      }
      if (total) perf.commits.push({ at: performance.now(), rows: [...rows], total });
    },
  };
})();
