import { homedir } from "node:os";
import { join } from "node:path";
import { DETAIL_JS } from "../shared/detail";
import { cdpUrl, cli, openCdp, type Cdp } from "./viewer-server";

/*
 * 화면이 잠긴 동안의 스크린샷. 잠기면 webview 가 프레임을 내지 않아 찍을 수 없지만 페이지는 살아 있다. 그래서 지금 DOM 을 떠서
 * 헤드리스 Chrome 에 같은 주소·크기로 열어 찍는다. 스크립트는 돌리지 않고, CSS·이미지·글꼴은 원래 탭이 받아 둔 것을 돌려줘 로그인한
 * 화면도 그대로 나온다. 사용자가 휴대폰으로 일을 시키는 동안은 맥이 늘 잠겨 있다.
 * 휴대폰 앱의 브라우저 탭(client/phone-panel.tsx)도 이 방법으로 화면을 그림으로 보고, 누른 자리의 요소를 고른다.
 */

const SESSION = "ab-locked-shot";
/** 세션 env 의 설정(사용자 탭으로 가는 프록시 주소)을 물려받지 않게 한다. */
const ENV = { AGENT_BROWSER_CONFIG: join(homedir(), ".agent-browser", "config.json") };
/** 이만큼 쓰지 않으면 헤드리스 Chrome 을 끈다. */
const IDLE_MS = 5 * 60_000;
/** 한 번 찍는 데 이보다 오래 걸리면 그만둔다(처음 켤 때는 헤드리스 Chrome 이 뜨는 시간까지 든다). */
const LIMIT_MS = 60_000;

/** 지금 DOM 을 HTML 로 뜬다. HTML 에 남지 않는 것(스크롤·입력값·canvas·열린 창·포커스·올린 자리)은 data-ab-shot 번호로 따로 적는다. 페이지는 바꾸지 않는다. tag 면 요소마다 data-ab-n 번호를 붙이고 진짜 요소를 window.__abShotEls 에 약하게 기억해, 그림에서 고른 자리를 진짜 요소로 되짚는다. */
const dumpJs = (tag: boolean) => String.raw`(() => {
  const els = ${tag} ? (window.__abShotEls = []) : null, state = [], hover = [...document.querySelectorAll(":hover")].pop();
  const drawn = (e, w, h) => { try { const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").drawImage(e, 0, 0, w, h); return c.toDataURL(); } catch {} };
  const rules = (sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText).join("\n"); } catch { return ""; } };
  const styleOf = (to, sheets) => sheets?.length && (to.append(Object.assign(to.ownerDocument.createElement("style"), { textContent: sheets.filter((s) => !s.disabled).map(rules).join("\n") })));
  const pair = (from, to) => {
    const doc = from.ownerDocument ?? from, live = [...from.querySelectorAll("*")], copy = [...to.querySelectorAll("*")];
    if (from.nodeType === 1) live.unshift(from), copy.unshift(to);
    live.forEach((e, i) => {
      const c = copy[i], s = {}, tag = e.tagName;
      if (els && doc === document) { c.setAttribute("data-ab-n", els.length); els.push(new WeakRef(e)); }
      if (tag === "SCRIPT" || (tag === "META" && e.httpEquiv)) return c.remove();
      if (e.scrollTop || e.scrollLeft || e === doc.scrollingElement) s.scroll = [e.scrollLeft, e.scrollTop];
      if (tag === "INPUT" && e.type !== "file") { if (e.value !== (e.getAttribute("value") ?? "")) s.value = e.type === "password" ? "•".repeat(e.value.length) : e.value; if (e.checked !== e.defaultChecked) s.checked = e.checked; if (e.indeterminate) s.indeterminate = true; }
      if (tag === "TEXTAREA" && e.value !== e.defaultValue) s.value = e.value;
      if (tag === "SELECT") s.index = e.selectedIndex;
      if (tag === "DIALOG" && e.matches(":modal")) { s.modal = true; c.removeAttribute("open"); }
      if (e.popover && e.matches(":popover-open")) s.popover = true;
      if (tag === "CANVAS" && e.width && e.height) s.canvas = drawn(e, e.width, e.height);
      if (tag === "VIDEO" && e.readyState > 1) { const at = drawn(e, e.videoWidth, e.videoHeight); if (at) { c.setAttribute("poster", at); c.removeAttribute("src"); c.replaceChildren(); } }
      if (tag === "IMG") { c.removeAttribute("loading"); if (/^blob:/.test(e.currentSrc) && e.naturalWidth) { c.removeAttribute("srcset"); c.setAttribute("src", drawn(e, e.naturalWidth, e.naturalHeight) ?? ""); } }
      if (tag === "STYLE" && e.sheet) { let n = -1; try { const t = new CSSStyleSheet(); t.replaceSync(e.textContent); n = t.cssRules.length; } catch {} try { if (n !== e.sheet.cssRules.length) c.textContent = rules(e.sheet); } catch {} if (e.sheet.disabled) c.media = "not all"; }
      if (e === doc.activeElement && e !== doc.body && tag !== "IFRAME") s.focus = e.matches(":focus-visible") ? 2 : 1;
      if (e === hover && e !== document.body && e !== document.documentElement) s.hover = true;
      if (moving.has(e)) s.moving = moving.get(e);
      if (e.shadowRoot) { const t = to.ownerDocument.createElement("template"); t.setAttribute("shadowrootmode", "open"); for (const n of e.shadowRoot.childNodes) t.content.append(t.content.ownerDocument.importNode(n, true)); pair(e.shadowRoot, t.content); styleOf(t.content, e.shadowRoot.adoptedStyleSheets); c.prepend(t); }
      if (tag === "IFRAME") { let d; try { d = e.contentDocument; } catch {} if (d?.documentElement) { c.removeAttribute("src"); c.removeAttribute("loading"); c.setAttribute("srcdoc", dump(d)); } }
      if (Object.keys(s).length) { c.setAttribute("data-ab-shot", state.length); state.push(s); }
    });
  };
  // 움직이는 중인 것의 이름과 시각. 곧 사라질 알림을 끝난 모습(없음)으로 찍지 않게 한다.
  const moving = new Map(), watchMoving = (doc) => { for (const a of doc.getAnimations()) { const e = a.effect?.target; if (e && a.animationName && a.currentTime > 0) moving.set(e, [...(moving.get(e) ?? []), [a.animationName, a.effect.pseudoElement, a.currentTime]]); } };
  const dump = (doc) => {
    watchMoving(doc);
    const root = document.implementation.createHTMLDocument("").importNode(doc.documentElement, true);
    pair(doc.documentElement, root);
    if (doc !== document && !root.querySelector("base")) root.querySelector("head")?.prepend(Object.assign(root.ownerDocument.createElement("base"), { href: doc.baseURI }));
    styleOf(root.querySelector("head") ?? root, [...(doc.adoptedStyleSheets ?? [])]);
    return (doc.compatMode === "CSS1Compat" ? "<!doctype html>" : "") + root.outerHTML;
  };
  const html = dump(document);
  return JSON.stringify({ html, state, url: location.href, width: innerWidth, height: innerHeight, dpr: devicePixelRatio, dark: matchMedia("(prefers-color-scheme: dark)").matches });
})()`;

type Dump = { html: string; state: unknown[]; url: string; width: number; height: number; dpr: number; dark: boolean };

/** 연 페이지에 적어 둔 상태를 되살리고, 들어오는 움직임은 끝난 모습으로 둔다. 마우스를 올려 둔 요소의 가운데를 돌려준다. */
const restoreJs = (state: unknown[]) => String.raw`(async () => {
  const list = ${JSON.stringify(state)}, found = [], docs = [], wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const walk = (root) => { if (root.nodeType === 9) docs.push(root); for (const e of root.querySelectorAll("*")) { const n = e.getAttribute("data-ab-shot"); if (n !== null) found[n] = e, e.removeAttribute("data-ab-shot"); if (e.shadowRoot) walk(e.shadowRoot); if (e.tagName === "IFRAME") try { if (e.contentDocument) walk(e.contentDocument); } catch {} } };
  walk(document);
  const each = async (fn) => { for (const [i, s] of list.entries()) if (found[i]) await fn(found[i], s); };
  await each(async (e, s) => {
    if (s.value !== undefined) e.value = s.value;
    if (s.checked !== undefined) e.checked = s.checked;
    if (s.indeterminate) e.indeterminate = true;
    if (s.index !== undefined) e.selectedIndex = s.index;
    if (s.canvas) { const im = new Image(); im.src = s.canvas; await im.decode().catch(() => {}); e.getContext("2d").drawImage(im, 0, 0); }
    if (s.modal) e.showModal();
  });
  // 모달을 열면 앞서 연 popover 는 닫히므로, 함께 열려 있으면 popover 가 나중이다.
  await each((e, s) => { if (s.popover) try { e.showPopover(); } catch {} });
  await Promise.race([Promise.all(docs.map((d) => d.fonts.ready)), wait(1500)]);
  let point = null;
  await each((e, s) => s.scroll && e.scrollTo({ left: s.scroll[0], top: s.scroll[1], behavior: "instant" }));
  await each((e, s) => {
    if (s.focus) e.focus({ preventScroll: true, focusVisible: s.focus === 2 });
    if (s.hover) { const r = e.getBoundingClientRect(); point = [r.x + r.width / 2, r.y + r.height / 2]; }
  });
  await Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), wait(300)]);
  // 막 시작한 것은 끝난 모습으로(잠기면 0초에 멈춰 있다), 한참 돈 것은 그때 모습으로 둔다.
  const times = new Map(); await each((e, s) => s.moving && times.set(e, s.moving));
  for (const d of docs) for (const a of d.getAnimations()) {
    const t = times.get(a.effect?.target)?.find(([name, pseudo]) => name === a.animationName && pseudo === a.effect.pseudoElement)?.[2];
    if (t > 1000) { a.pause(); a.currentTime = t; } else try { a.finish(); } catch { a.pause(); }
  }
  return JSON.stringify(point);
})()`;
/** 마우스를 올려 생긴 전환도 끝난 모습으로 둔다. */
const FINISH_JS = `document.getAnimations().forEach((a) => { if (a.playState !== "paused") try { a.finish(); } catch { a.pause(); } })`;

const evaluate = async (cdp: Cdp, expression: string) => {
  const r = (await cdp.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })) as { result?: { value?: string }; exceptionDetails?: { exception?: { description?: string } } };
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? "페이지를 뜨지 못했습니다");
  return r.result?.value;
};

let idle: ReturnType<typeof setTimeout> | undefined;
let last: Promise<unknown> = Promise.resolve();
/** 띄워 둔 헤드리스 Chrome 의 CDP 주소. 없으면 꺼져 있다. */
let at: string | undefined;

/** 띄워 둔 헤드리스 Chrome 을 끈다. */
export function closeShots() {
  clearTimeout(idle);
  if (!at) return;
  at = undefined;
  shown.clear();
  void cli(SESSION, ["close"], 10_000, ENV);
}

async function browser(): Promise<Cdp> {
  let cdp = at ? await openCdp(at).catch(() => undefined) : undefined;
  if (!cdp) {
    const r = await cli(SESSION, ["open", "about:blank"], 60_000, ENV);
    at = r.success ? await cdpUrl(SESSION, ENV) : undefined;
    if (!at) throw new Error(r.error ?? "헤드리스 Chrome 을 켜지 못했습니다");
    cdp = await openCdp(at);
  }
  // 떠 둔 문서는 어디서 받았는지 몰라 다른 포트의 localhost iframe 이 로컬 망 접근으로 막힌다. 이 연결이 살아 있는 동안만 풀린다.
  await cdp.call("Browser.grantPermissions", { permissions: ["localNetworkAccess", "localNetwork", "loopbackNetwork"] }).catch(() => {});
  return cdp;
}

/** 떠 둔 HTML 을 page(원래 탭)가 받아 둔 파일과 함께 cdp(헤드리스 탭)에 연다. */
async function load(cdp: Cdp, page: Cdp, dump: Dump) {
  await page.call("Page.enable");
  const { frameTree } = (await page.call("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
  let first = true;
  cdp.on("Fetch.requestPaused", (p) => {
    const { requestId, request } = p as { requestId: string; request: { url: string; method: string } };
    const answer = (type: string, body: string) =>
      cdp.call("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: type }, { name: "Access-Control-Allow-Origin", value: "*" }, { name: "Content-Security-Policy", value: "script-src 'none'" }], body });
    const run = async () => {
      if (first) return (first = false), answer("text/html; charset=utf-8", Buffer.from(dump.html).toString("base64"));
      if (request.method !== "GET") return cdp.call("Fetch.failRequest", { requestId, errorReason: "Aborted" });
      const kept = (await page.call("Page.getResourceContent", { frameId: frameTree.frame.id, url: request.url }).catch(() => undefined)) as { content: string; base64Encoded: boolean } | undefined;
      if (!kept?.content) return cdp.call("Fetch.continueRequest", { requestId });
      const path = request.url.split(/[?#]/)[0];
      return answer(/\.svg$/.test(path) ? "image/svg+xml" : p.resourceType === "Stylesheet" ? "text/css; charset=utf-8" : "", kept.base64Encoded ? kept.content : Buffer.from(kept.content).toString("base64"));
    };
    void run().catch(() => {});
  });
  await cdp.call("Fetch.enable", { patterns: [{ urlPattern: "http*" }] });
  await cdp.call("Page.enable");
  await cdp.call("Emulation.setDeviceMetricsOverride", { width: dump.width, height: dump.height, deviceScaleFactor: dump.dpr, mobile: false });
  await cdp.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dump.dark ? "dark" : "light" }] });
  await cdp.call("Emulation.setFocusEmulationEnabled", { enabled: true });
  const loaded = new Promise<void>((ok) => cdp.on("Page.loadEventFired", () => ok()));
  await cdp.call("Page.navigate", { url: /^http/.test(dump.url) ? dump.url : "http://localhost/" });
  await Promise.race([loaded, new Promise((r) => setTimeout(r, 8000))]);
}

type Opened = { id?: number; cdp: Cdp; dump: Dump; width?: number; close(): Promise<void> };
/** 그 페이지를 떠서 헤드리스 탭에 연다. width 가 있으면 그 폭으로 다시 맞춰 연다. */
async function reopen(pageUrl: string, { tag = false, width }: { tag?: boolean; width?: number } = {}): Promise<Opened> {
  const page = await openCdp(pageUrl);
  let root: Cdp | undefined, target: string | undefined, cdp: Cdp | undefined;
  const close = async () => {
    cdp?.close();
    if (target) await root?.call("Target.closeTarget", { targetId: target }).catch(() => {});
    root?.close();
  };
  try {
    // 막 여는 중이면 다 뜨기를 기다린다(스크린샷도 앱에서 그렇게 기다린다).
    const read = async () => {
      for (let i = 0; i < 40 && (await evaluate(page, `String(document.readyState === "complete" && !!document.body)`)) !== "true"; i++) await new Promise((r) => setTimeout(r, 200));
      return JSON.parse((await evaluate(page, dumpJs(tag))) ?? "") as Dump;
    };
    // 뜨는 사이 페이지가 다른 주소로 넘어가면 실패하므로, 넘어간 페이지에서 다시 뜬다.
    const again = () => new Promise((r) => setTimeout(r, 400)).then(read);
    const dump = await read().catch(again).catch(again);
    if (width) Object.assign(dump, { width, height: PHONE_HEIGHT, dpr: 2 });
    root = await browser();
    target = (await root.call("Target.createTarget", { url: "about:blank" })).targetId as string;
    cdp = await openCdp(`ws://${new URL(at!).host}/devtools/page/${target}`);
    await load(cdp, page, dump);
    const point = JSON.parse((await evaluate(cdp, restoreJs(dump.state))) ?? "null") as [number, number] | null;
    if (point) await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: point[0], y: point[1] }).then(() => evaluate(cdp!, FINISH_JS));
    return { cdp, dump, width, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    page.close();
  }
}

/** 한 번에 하나씩 하고, 한동안 쓰지 않으면 헤드리스 Chrome 을 끈다. */
function queued<T>(work: () => Promise<T>): Promise<T> {
  clearTimeout(idle);
  // 하나가 멈춰도 뒤에 선 것이 막히지 않게 시간을 정해 둔다.
  const run = last.then(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work(), new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("화면을 찍다가 멈췄습니다")), LIMIT_MS)))]).finally(() => clearTimeout(timer));
  });
  last = run.catch(() => {}).then(() => {
    clearTimeout(idle);
    idle = setTimeout(closeShots, IDLE_MS);
  });
  return run;
}

/** 잠겨서 그려지지 않는 페이지(pageUrl 은 그 페이지의 CDP 주소)를 Page.captureScreenshot 과 같은 인자로 찍어 같은 답을 돌려준다. */
export const lockedShot = (pageUrl: string, params: Record<string, unknown>) =>
  queued(async () => {
    const opened = await reopen(pageUrl);
    try {
      return await opened.cdp.call("Page.captureScreenshot", params);
    } finally {
      await opened.close();
    }
  });

async function refresh(pageUrl: string) {
  const page = await openCdp(pageUrl);
  try {
    await evaluate(page, `(window.__abStale = 1, "")`);
    await page.call("Page.reload");
    const fresh = () => evaluate(page, `String(!window.__abStale && document.readyState === "complete")`).catch(() => "");
    for (let i = 0; i < 50 && (await fresh()) !== "true"; i++) await new Promise((r) => setTimeout(r, 200));
    // 뜬 뒤에 데이터를 받아 그리는 것을 조금 기다린다.
    await new Promise((r) => setTimeout(r, 700));
  } finally {
    page.close();
  }
}

/** 휴대폰에서 휴대폰 폭으로 볼 때의 화면 높이. */
const PHONE_HEIGHT = 956;
/** 이보다 긴 페이지는 여기까지만 찍는다. 안드로이드가 큰 그림을 그리지 못해 조각으로 나눈다. */
const MAX_HEIGHT = 8000;
const TILE = 1600;
/** 휴대폰에서 보고 있는 화면. 누른 자리의 요소를 찾으려고 워크스페이스마다 하나씩 열어 둔다. */
const shown = new Map<string, Opened>();
let shots = 0;

/**
 * 페이지는 그대로인데 안쪽 상자만 굴러가는 화면(대시보드)이면 그 상자를 펼친다. 창을 높이면 100vh 구역·모달·고정 막대까지 함께 늘거나 밀리므로,
 * 창은 두고 그 상자와 바깥 상자들의 정한 높이만 푼다. 찍을 높이와, 안쪽이 더 있는데 펼치지 못했는지(more)를 돌려준다.
 */
const unfold = async ({ cdp }: Opened) =>
  JSON.parse(
    (await evaluate(
      cdp,
      String.raw`(() => { scrollTo({ left: 0, top: 0, behavior: "instant" }); const page = () => Math.max(innerHeight, document.documentElement.scrollHeight), left = (e) => e.scrollHeight - e.clientHeight, full = page();
        const box = full > innerHeight * 1.25 ? undefined : [...document.querySelectorAll("*")].filter((e) => left(e) > 40 && e.clientWidth * e.clientHeight > innerWidth * innerHeight * 0.3 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((a, b) => left(b) - left(a))[0];
        if (!box) return JSON.stringify({ full, more: false });
        if (box.closest("dialog, [role=dialog], [role=alertdialog], [aria-modal=true]")) return JSON.stringify({ full, more: true });
        const was = [];
        for (let e = box; e; e = e.parentElement) { const c = getComputedStyle(e), up = e.parentElement && getComputedStyle(e.parentElement), set = { transition: "none", "min-height": e.offsetHeight + "px", height: "auto", "max-height": "none" };
          if (c.overflowX !== "visible" || c.overflowY !== "visible") Object.assign(set, { "overflow-x": "clip", "overflow-y": "visible", "min-width": c.minWidth === "auto" ? "0px" : c.minWidth });
          if (up && /flex/.test(up.display) && /column/.test(up.flexDirection)) Object.assign(set, { "flex-basis": "auto", "flex-shrink": "0" });
          if (/absolute|fixed/.test(c.position)) Object.assign(set, { position: "absolute", bottom: "auto" });
          was.push([e, e.style.cssText, set]); }
        for (const [e, , set] of was) for (const [k, v] of Object.entries(set)) e.style.setProperty(k, v, "important");
        // 가상 스크롤처럼 펼쳐도 아래가 비는 상자는 되돌린다.
        const r = box.getBoundingClientRect(), from = r.top + r.height * 0.6, clear = (v) => /^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(v);
        const filled = [...box.querySelectorAll("*")].some((e) => { const k = e.getBoundingClientRect(); if (!(k.height > 0 && k.bottom > from && k.top < r.bottom) || k.height > r.height * 0.9) return false; if (e.matches("img, svg, canvas, video, iframe, input, textarea, button") || (!e.childElementCount && e.textContent.trim())) return true; const c = getComputedStyle(e); return k.top >= from && (c.backgroundImage !== "none" || !clear(c.backgroundColor) || c.borderTopWidth !== "0px"); });
        if (filled && page() > full + 40) return JSON.stringify({ full: page(), more: false });
        for (const [e, css] of was) e.style.cssText = css;
        return JSON.stringify({ full, more: true }); })()`,
    ))!,
  ) as { full: number; more: boolean };

/**
 * 스크롤해야 나타나는 구역(첫 화면 아래에서 자리만 차지하고 투명한 큰 상자)을 보이게 한다. 스크립트가 돌지 않아 그대로 두면 빈칸으로 찍힌다.
 * 올려야 나오는 단추·다음 슬라이드·숨긴 안내처럼 일부러 감춘 것은 두려고, 나타나는 움직임의 흔적이 있고 옆의 것을 덮지 않는 넓은 상자만 고른다.
 */
const REVEAL_JS = (fold: number) => String.raw`(() => { const box = (e) => e.getBoundingClientRect(), seen = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
// 올리면 보이게 하는 규칙(:hover)의 대상은 올려야 나오는 것이다.
const lifted = new Set(), scan = (rules) => { for (const r of rules) { if (r.selectorText?.includes(":hover") && r.style.opacity && r.style.opacity !== "0") try { for (const e of document.querySelectorAll(r.selectorText.replaceAll(":hover", ""))) lifted.add(e); } catch {} if (r.cssRules?.length) scan(r.cssRules); } };
for (const sheet of document.styleSheets) try { scan(sheet.cssRules); } catch {}
const covers = (e, r) => [...e.parentElement.children].some((k) => { if (k === e || !seen(k)) return false; const q = box(k), p = box(e.parentElement); if (getComputedStyle(k).position === "absolute" && q.width >= p.width * 0.9 && q.height >= p.height * 0.9) return false; return Math.min(r.right, q.right) - Math.max(r.left, q.left) > 4 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > Math.min(r.height, q.height) * 0.2; });
for (const e of document.body.querySelectorAll("*")) { const s = getComputedStyle(e); if (s.opacity !== "0" || !/static|relative/.test(s.position)) continue; const r = box(e);
  if (r.top + scrollY <= ${fold} * 0.8 || r.width * r.height <= 10000 || lifted.has(e) || e.matches("input, [class*=animate-pulse], [class*=animate-spin], [class*=skeleton i]") || e.closest("[role=alert], [role=status], [aria-live], [aria-hidden=true], [aria-busy=true], [inert]")) continue;
  const moves = s.transform !== "none" || s.translate !== "none" || e.style.opacity !== "" || s.animationName !== "none" || e.hasAttribute("data-aos") || /reveal|fade|appear|animate|in-?view/i.test(e.getAttribute("class") ?? "");
  const fades = /all|opacity/.test(s.transitionProperty) && parseFloat(s.transitionDuration) > 0 && r.height >= 120 && [...e.parentElement.children].filter((k) => Math.abs(box(k).top - r.top) < 4).reduce((sum, k) => sum + box(k).width, 0) >= e.parentElement.clientWidth * 0.6;
  if (!moves && !fades) continue;
  // 밀어 둔 자리가 아니라 제자리에서 옆의 것과 겹치는지 본다.
  const before = e.style.cssText; for (const [k, v] of [["transition", "none"], ["animation", "none"], ["transform", "none"], ["translate", "none"], ["opacity", "1"]]) e.style.setProperty(k, v, "important");
  if (covers(e, box(e))) e.style.cssText = before; else if (e.style.visibility === "hidden") e.style.setProperty("visibility", "visible", "important");
} return ""; })()`;

/** down 이면 서버가 꺼졌거나 열리지 않는 페이지다(그림 없음). */
export type PhoneShot = { id: number; url: string; width: number; height: number; cut: boolean; tiles: { height: number; webp: string }[]; down?: boolean };
/** 페이지가 열리지 않아 Chrome 의 오류 화면이 떠 있으면 그 주소. */
async function deadUrl(pageUrl: string) {
  const page = await openCdp(pageUrl);
  try {
    if (!(await evaluate(page, "location.href"))?.startsWith("chrome-error:")) return null;
    const { currentIndex, entries } = (await page.call("Page.getNavigationHistory")) as { currentIndex: number; entries: { url: string }[] };
    return entries[currentIndex]?.url ?? "";
  } finally {
    page.close();
  }
}
/** reload 면 진짜 페이지를 새로 고친 뒤 찍는다. 저절로 바뀌지 않는 페이지(HMR 이 없는 서버)는 고쳐도 떠 있는 화면이 그대로다. */
export const phoneShot = (workspaceId: string, pageUrl: string, width?: number, reload = false) =>
  queued(async (): Promise<PhoneShot> => {
    if (reload) await refresh(pageUrl);
    // 그사이 서버가 다시 켜졌을 수 있어 한 번 새로 고쳐 본다.
    if ((await deadUrl(pageUrl)) !== null) {
      if (!reload) await refresh(pageUrl);
      const url = await deadUrl(pageUrl);
      if (url !== null) return { id: 0, url, width: 0, height: 0, cut: false, tiles: [], down: true };
    }
    await shown.get(workspaceId)?.close();
    shown.delete(workspaceId);
    const opened = await reopen(pageUrl, { tag: true, width });
    try {
      const { cdp, dump } = opened;
      const { full, more } = await unfold(opened);
      await evaluate(cdp, REVEAL_JS(dump.height));
      const height = Math.min(MAX_HEIGHT, full), tiles: PhoneShot["tiles"] = [];
      // 휴대폰에 보내는 양과 앱이 펴 둘 그림 크기를 함께 줄인다(webp 는 jpeg 의 절반).
      const dots = width ? dump.dpr : full > 4800 ? 1 : 1.5;
      for (let y = 0; y < height; y += TILE) {
        const clip = { x: 0, y, width: dump.width, height: Math.min(TILE, height - y), scale: dots / dump.dpr };
        tiles.push({ height: clip.height, webp: (await cdp.call("Page.captureScreenshot", { format: "webp", quality: 75, captureBeyondViewport: true, clip })).data as string });
      }
      shown.set(workspaceId, Object.assign(opened, { id: ++shots }));
      return { id: shots, url: dump.url, width: dump.width, height, cut: more || full > height, tiles };
    } catch (error) {
      await opened.close();
      throw error;
    }
  });

export type PhonePick = { detail: string; outermost: boolean; rect: { x: number; y: number; width: number; height: number } } | null;
/** 그림(id)의 (x, y)에 있는 요소(up 이면 그만큼 바깥 상자)의 정보를 진짜 페이지에서 읽는다. 그새 다시 찍었거나 그림을 찍은 뒤 화면이 바뀌어 찾지 못하면 null. */
export const phonePick = (workspaceId: string, pageUrl: string, { id, x, y, up }: { id: number; x: number; y: number; up: number }) =>
  queued(async (): Promise<PhonePick> => {
    const now = shown.get(workspaceId);
    if (now?.id !== id) return null;
    const { cdp, width } = now;
    const at = await evaluate(
      cdp,
      String.raw`(() => { scrollTo({ left: 0, top: ${y} < innerHeight ? 0 : ${y} - innerHeight / 2, behavior: "instant" });
        let e = document.elementFromPoint(${x}, ${y} - scrollY); while (e?.shadowRoot) { const inner = e.shadowRoot.elementFromPoint(${x}, ${y} - scrollY); if (!inner || inner === e) break; e = inner; }
        const out = (e) => e.parentElement ?? e.getRootNode().host;
        while (e && !e.hasAttribute("data-ab-n")) e = out(e);
        const tap = e?.closest("button, a, [role=button], [role=tab]") ?? e?.closest("svg"); if (tap?.hasAttribute("data-ab-n")) e = tap;
        const last = (e) => e === document.body || e === document.documentElement || !out(e) || out(e) === document.body; for (let i = 0; i < ${up} && e && !last(e); i++) e = out(e);
        if (!e) return ""; const r = e.getBoundingClientRect(); return JSON.stringify({ n: +e.getAttribute("data-ab-n"), outermost: last(e), rect: { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height } }); })()`,
    ).catch(() => "");
    if (!at) return null;
    const { n, outermost, rect } = JSON.parse(at) as { n: number; outermost: boolean; rect: NonNullable<PhonePick>["rect"] };
    const page = await openCdp(pageUrl);
    try {
      const detail = await evaluate(page, `(() => { const el = window.__abShotEls?.[${n}]?.deref(); if (!el?.isConnected) return ""; ${DETAIL_JS} return detail(el); })()`);
      if (!detail) return null;
      return { outermost, detail: width ? detail.replace(/^styles: /m, `viewport: 휴대폰 폭 ${width}px 로 보며 골랐습니다(아래 styles 와 element 의 크기는 PC 폭의 값)\nstyles: `) : detail, rect };
    } finally {
      page.close();
    }
  });
