/*
 * 보이지 않는 틀로 같은 페이지를 다시 열 때, 사용자가 보는 화면과 떼어 놓는다. 틀은 같은 출처라 그대로 두면 페이지가 열리며 부르는 focus() 가
 * 치던 입력칸의 포커스를 가져가고, 저장한 굴린 자리·임시 글이 사용자 것을 덮는다.
 */

/** (틀, 되돌릴 곳) => 새 문서가 들어오는 순간 첫 스크립트보다 먼저 손댄다. 돌려주는 함수는 틀이 받는 중인 요청 수를 말한다. */
export const APART_JS = String.raw`(f, back) => {
  // 로그인 토큰을 새로 받았으면 사용자 화면도 그것을 써야 로그인이 풀리지 않는다.
  const shared = /token|auth|session|jwt|^sb-/i; let open = () => 0;
  const guard = () => { const w = f.contentWindow; if (!w || w.__abApart) return true; if (!w.document || w.document.URL === "about:blank") return false; w.__abApart = true;
    const none = () => {}; for (const P of [w.HTMLElement, w.SVGElement]) P.prototype.focus = none; w.focus = none; w.addEventListener("focusin", back, true); w.addEventListener("focus", back, true);
    w.History.prototype.pushState = function (...a) { return this.replaceState(...a); }; w.Navigator.prototype.sendBeacon = () => true; if (w.BroadcastChannel) w.BroadcastChannel.prototype.postMessage = none;
    for (const k of ["localStorage", "sessionStorage"]) { let real; try { real = w[k]; } catch { continue; } const mem = new Map(Object.entries(real));
      const api = { getItem: (n) => mem.get(String(n)) ?? null, setItem: (n, v) => { mem.set(String(n), String(v)); if ((k === "localStorage" ? shared : /token|jwt/i).test(n)) real.setItem(n, v); }, removeItem: (n) => void mem.delete(String(n)), clear: () => mem.clear(), key: (i) => [...mem.keys()][i] ?? null };
      const fake = new w.Proxy(w.Object.create(w.Storage.prototype), { get: (t, p) => (p === "length" ? mem.size : Object.hasOwn(api, p) ? api[p] : typeof p === "symbol" || !mem.has(p) ? (p in w.Object.prototype || typeof p === "symbol" ? t[p] : undefined) : mem.get(p)), set: (t, p, v) => (api.setItem(p, v), true), has: (t, p) => mem.has(p) || Object.hasOwn(api, p), deleteProperty: (t, p) => (mem.delete(p), true), ownKeys: () => [...mem.keys()], getOwnPropertyDescriptor: (t, p) => (mem.has(p) ? { value: mem.get(p), writable: true, enumerable: true, configurable: true } : undefined) });
      w.Object.defineProperty(w, k, { value: fake, configurable: true }); }
    let n = 0; open = () => n; const get = w.fetch, send = w.XMLHttpRequest.prototype.send;
    // 같은 주소를 여러 틀이 한꺼번에 읽으면 크롬이 캐시 때문에 하나씩 차례로 보낸다. 캐시를 거치지 않으면 나란히 받는다.
    const plain = ([to, opt]) => { const r = to instanceof w.Request; return (opt?.method ?? (r ? to.method : "GET")).toUpperCase() === "GET" && !(r && !opt && to.cache !== "default") && !opt?.cache ? [to, { ...opt, cache: "no-store" }] : [to, opt]; };
    w.fetch = function (...a) { n++; const p = get.apply(w, plain(a)), end = () => void n--; p.then((r) => { // 답의 머리만 먼저 오고 본문이 늦기도 한다. 끝나지 않는 흐름(event-stream)은 기다리지 않는다.
      if (!r.body || r.bodyUsed || /event-stream/.test(r.headers.get("content-type") ?? "")) return end(); r.clone().arrayBuffer().then(end, end); }, end); return p; }; w.XMLHttpRequest.prototype.send = function (...a) { n++; this.addEventListener("loadend", () => void n--, { once: true }); return send.apply(this, a); };
    return true; };
  const spin = () => { const c = new MessageChannel(); let i = 0; c.port1.onmessage = () => { if (!guard() && i++ < 5000) c.port2.postMessage(0); }; c.port2.postMessage(0); };
  const hook = () => f.contentWindow?.addEventListener("pagehide", spin, { once: true }); hook();
  f.addEventListener("load", () => { try { guard(); hook(); } catch {} });
  return () => open(); }`;
