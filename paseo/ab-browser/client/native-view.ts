import { type Device, deviceOf } from "../shared/device";
import { icon, presetIcon, presetMenuHtml, TOOLBAR_CSS } from "../shared/icons";
import { AUDIT_JS, auditList } from "../shared/audit";
import { LOCAL_RE } from "../shared/react-hook";
import { SCAN_JS } from "../shared/scan";
import type { ComponentOption, PageIcon, TabView } from "../shared/contracts";
import type { PageLook } from "../shared/looks";
import { createFresh, FRESH_HTML } from "./fresh";
import { createLooks, LOOKS_CSS, LOOKS_HTML } from "./looks";
import { type HostRoute, hostPartition, isRemoteHost } from "./host-route";
import { connectLocalCdp, type LocalCdp } from "./local-cdp";
import { calmly, CLEAN, type Before, shoot, whereJs } from "./before";
import { composeMotion, type Frame, MOTION_END_JS, MOTION_JS } from "./motion";
import { closeNoteBox, pickSummary, plainAsk, showNoteBox } from "./note-box";
import { createTune, plainNote, startTune, TUNE_CSS, TUNE_NOTE, tuneCancelJs, tuneCommitJs, tuneKeepJs, tuneLikeJs, type TuneOther, tunePeekJs, tuneRoomJs, type Tune, type TuneRedo } from "./tune";
import { SYSTEM_NAME } from "../shared/design-system";
import { DETAIL_JS } from "../shared/detail";
import { createReview, pinJs, pinsJs, REVIEW_CSS, REVIEW_HTML, THEME_JS, themeOf, type SentPick } from "./review";
import { reportUse } from "./web";

/*
 * 네이티브 브라우저 탭(데스크톱 앱 전용 DOM 코드). Electron webview 를 직접 띄우고 툴바를 webview API 로 다룬다.
 * agent-browser 는 플러그인 서버의 CDP 프록시를 거쳐 이 webview 에 붙으므로, 사용자와 에이전트가 같은 진짜 브라우저 화면을 본다.
 * webview 는 Paseo 내장 브라우저와 같은 파티션(persist:paseo-browser)이라 로그인이 이어진다.
 *
 * 탭을 바꾸면 패널이 내려가도 페이지가 살아 있도록, 내장 브라우저처럼 화면 전체를 body 아래 상주 영역에 두고
 * 패널이 보이는 동안만 패널 자리에 겹쳐 그린다(webview 를 DOM 에서 옮기면 페이지가 다시 로드된다).
 * 패널이 없어도(에이전트가 다른 워크스페이스에서 쓸 때) 서버 요청으로 상주 화면을 먼저 만들 수 있다.
 */

type Colors = { surface0: string; surface1: string; surface2: string; border: string; foreground: string; foregroundMuted: string; accent: string; accentForeground: string; statusWarning: string; statusSuccess: string };

interface El {
  id: string;
  style: { cssText: string; display: string; setProperty(name: string, value: string): void };
  innerHTML: string;
  textContent: string | null;
  title: string;
  value: string;
  clientWidth: number;
  clientHeight: number;
  disabled: boolean;
  classList: { toggle(name: string, force?: boolean): void; add(name: string): void; remove(name: string): void };
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  addEventListener(type: string, listener: (event: { key?: string; isMainFrame?: boolean; isComposing?: boolean; target?: unknown }) => void): void;
  offsetLeft: number;
  offsetWidth: number;
  offsetHeight: number;
  appendChild(child: El): void;
  contains(node: unknown): boolean;
  querySelector(selector: string): El;
  querySelectorAll(selector: string): ArrayLike<El>;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  select(): void;
  blur(): void;
  remove(): void;
  focus(): void;
  setPointerCapture?(id: number): void;
  showPopover?(): void;
  hidePopover?(): void;
  parentElement: El | null;
}
type NativeImage = { toDataURL(): string; isEmpty(): boolean; getSize(): { width: number; height: number }; resize(o: { width?: number; height?: number; quality?: "good" | "better" | "best" }): NativeImage };
type KeyPress = { key: string; isComposing?: boolean; preventDefault(): void };
type Pointer = { clientX: number; clientY: number; pointerId: number };
interface Webview extends El {
  src: string;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  reloadIgnoringCache(): void;
  stop(): void;
  clearHistory(): void;
  executeJavaScript(code: string): Promise<unknown>;
  getWebContentsId(): number;
  capturePage(rect: { x: number; y: number; width: number; height: number }): Promise<NativeImage>;
  sendInputEvent(event: { type: "mouseLeave"; x: number; y: number }): void;
}
declare const document: { createElement(tag: string): El; getElementById(id: string): El | null; body: El; activeElement: unknown; visibilityState: string; elementsFromPoint(x: number, y: number): El[] };
declare const ResizeObserver: new (cb: () => void) => { observe(el: El): void; disconnect(): void };
declare const MutationObserver: new (cb: () => void) => { observe(el: El, o: { attributes?: boolean; attributeFilter?: string[]; childList?: boolean; subtree?: boolean }): void; disconnect(): void };
declare const navigator: { userAgent: string; clipboard?: { writeText(text: string): Promise<void> } } | undefined;
declare function matchMedia(query: string): { matches: boolean };
declare function requestAnimationFrame(cb: () => void): number;
declare function cancelAnimationFrame(id: number): void;

export type Picked = { id: string; n: number };

/** 패널이 붙을 때마다 바꿔 끼우는 동작. 패널이 없을 때 만든 상주 화면은 패널이 붙기 전까지 툴바를 쓸 일이 없다. */
export type PanelHooks = {
  colors: Colors;
  devtoolsUrl(): Promise<string>;
  /** 고른 요소 정보를 작성창에 넣었으면 그 첨부의 id 와 번호. 넣을 작성창이 없으면 null. old 가 그 작성창에 있으면 같은 번호로 바꾸고, send 면 붙인 뒤 보낸다. */
  onPick(detail: string, note: string, extra?: { old?: Picked; send?: boolean; tuned?: number }): (Picked & { swapped: boolean }) | null;
  /** 작성창에 쓰던 글이나 다른 첨부(except 빼고)가 있는지. */
  hasDraft(except?: string): boolean;
  /** 요소를 고르다 끝냈을 때 작성창으로 포커스를 옮긴다. */
  focusComposer(): void;
  /** 캡처 이미지와 요청(움직임 녹화면 기록 글도)을 작성창에 붙였으면 true. */
  onCapture(png: string, note: string, url: string, size: string, motion?: string): Promise<boolean>;
};

/** 패널이 없어도(숨긴 상주 화면) 쓰는 서버 요청. 플러그인이 시작할 때 채운다. */
type ServerCalls = {
  /** 이 webview 가 url 을 열 준비가 됐음(ready)·문서가 바뀌었음(open)·다 떴음(done)을 알리고 CDP targetId 를 받는다. url 은 서버가 연다. */
  attached(report: { workspaceId: string; page: string; target?: string; url?: string; state: "ready" | "open" | "done" }): Promise<{ target?: string }>;
  /** page 는 첫 주소를 띄우기 전 빈 페이지의 주소. */
  setMedia(workspaceId: string, scheme: "light" | "dark" | "no-preference", page?: string): Promise<unknown>;
  setDevice(workspaceId: string, device: Device, page?: string): Promise<unknown>;
  setView(workspaceId: string, view: TabView): Promise<unknown>;
  pickLook(workspaceId: string, id: string, index: number | null, note: string): Promise<unknown>;
  reportRoute(report: { route: "direct" | "relay"; probeMs?: number; loadMs?: number }): Promise<unknown>;
  /** 움직임 녹화를 시작하거나, 끝내고 찍힌 장면을 받는다. */
  recordMotion(workspaceId: string, run: "start" | "stop"): Promise<Frame[]>;
  /** 고른 요소를 그린 컴포넌트(안쪽부터)의 옵션. */
  componentOptions(workspaceId: string, names: string[]): Promise<{ name?: string; options: ComponentOption[] }>;
  /** 이 레포가 쓰는 lucide 아이콘. */
  pageIcons(workspaceId: string): Promise<PageIcon[]>;
  /** since 뒤에 그 주소의 화면 코드가 바뀌었는지. */
  screenEdited(workspaceId: string, since: number, url: string): Promise<boolean>;
  /** 데몬 맥의 그 포트가 열렸으면 true. 닫혀 있으면 열릴 때까지 잠깐 기다렸다가 답한다. */
  waitPort(port: number): Promise<boolean>;
  /** 그 워크스페이스에서 브라우저 탭이 닫혔는지. 앱이 워크스페이스를 모르면(연결 끊김 등) false. */
  tabClosed(workspaceId: string): boolean;
  /** 에이전트가 띄운 탭이 있는데 사용자가 새 탭 메뉴로 또 열었으면 에이전트가 띄운 쪽을 닫는다. */
  closeExtraTab(workspaceId: string): void;
  /** dispatch-board 의 「브라우저 열기」 창(앱 서버 켜기)을 띄운다. */
  openAppServers(workspaceId: string): void;
  /** 그 세션 작성창에 붙어 있는 이 플러그인 첨부의 id. */
  attachmentIds(agentId: string): string[];
};
let calls: ServerCalls;
export function useServer(next: ServerCalls) {
  calls = next;
}

const MAX_IMAGE_EDGE = 1568;

/**
 * ⌘[ ⌘] 뒤로·앞으로, ⌥⌘I 개발자도구(Windows 는 Alt+← →, Ctrl+Shift+I). 브라우저 단축키라 webview 페이지에는 없어, 문서마다 한 번 심는다(자판 배열과 상관없게 code 로 본다).
 * 개발자도구는 탭 쪽 일이라 콘솔 신호(DEVTOOLS_SIGNAL)로 알린다.
 */
const DEVTOOLS_SIGNAL = "__ab-browser:devtools";
const NAV_KEYS_JS = `window.__abNavKeys || (window.__abNavKeys = true, addEventListener("keydown", (e) => {
  if (!/Mac/.test(navigator.userAgent)) {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyI") { e.preventDefault(); console.debug(${JSON.stringify(DEVTOOLS_SIGNAL)}); }
    else if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) { e.preventDefault(); e.code === "ArrowLeft" ? history.back() : history.forward(); }
    return;
  }
  if (e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && e.code === "KeyI") { e.preventDefault(); console.debug(${JSON.stringify(DEVTOOLS_SIGNAL)}); return; }
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.code === "BracketLeft") { e.preventDefault(); history.back(); }
  else if (e.code === "BracketRight") { e.preventDefault(); history.forward(); }
}, true))`;

/** 페이지를 열지 못했을 때 빈 화면 대신 까닭을 보이는 안내와, 움직임 녹화 중임을 보이는 막대. */
const DOWN_CSS = `
.abx-down{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:24px;text-align:center;background:var(--ab-bg);word-break:keep-all;overflow-wrap:anywhere}
.abx-down.on{display:flex}
.abx-down-t{font-size:15px;font-weight:600}
.abx-down-n{color:var(--ab-muted)}
.abx-down-b{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:10px}
.abx-down-b button{height:32px;padding:0 14px;border:1px solid var(--ab-line);border-radius:8px;background:transparent;color:var(--ab-fg);font:inherit;cursor:pointer}
.abx-down-b button:hover{background:var(--ab-hover)}
.abx-down-b .main{border-color:transparent;background:var(--ab-accent);color:var(--ab-accent-fg)}
.abx-cover{position:absolute;display:none;pointer-events:none;background:0 0/100% 100% no-repeat;box-shadow:0 0 0 2px #f59e0b,0 6px 20px rgba(0,0,0,.35);z-index:3}
.abx-cover::after{content:"고치기 전";position:absolute;right:0;bottom:100%;margin-bottom:4px;padding:2px 6px;border-radius:4px;background:#f59e0b;color:#1c1917;font:600 11px/16px -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap}
.abx-rec{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);display:none;align-items:center;gap:8px;max-width:calc(100% - 16px);box-sizing:border-box;padding:6px 6px 6px 12px;border-radius:10px;background:rgba(24,24,27,.96);color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.3);word-break:keep-all}
.abx-rec.on{display:flex}
.abx-rec span{white-space:nowrap}
.abx-rec i{flex:none;width:8px;height:8px;border-radius:50%;background:#ef4444}
.abx-rec button{flex:none;height:28px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:#d4d4d8;font:inherit;cursor:pointer}
.abx-rec button:hover{background:rgba(255,255,255,.12)}
.abx-rec .main{background:#fafafa;color:#18181b;font-weight:600}
.abx-rec .main:hover{background:#e4e4e7}
.abx-down-b .main:hover{background:var(--ab-accent);filter:brightness(1.1)}
`;

/** 좁은 칸에서는 주소 칸을 둘째 줄로 내린다(뷰어 페이지에는 기준 칸이 없어 쓰지 않는다). */
const NARROW_CSS = `
@container abx (max-width:420px){.abx-bar{height:auto;flex-basis:auto;flex-wrap:wrap;justify-content:space-between;gap:4px 8px;padding:4px 8px}.abx-url{order:1;flex:1 1 100%}}
@container abx (max-width:360px){.abx-profile span:not(.abx-dot){display:none}.abt-row{gap:3px}.abt-name{flex-basis:26px}.abt-row.four{grid-template-columns:26px 1fr 1fr auto}.abt-k{padding:0 0 0 4px}.abt-s button{width:16px}.abt-b{padding:0 5px}.abt-c{padding:0 6px 0 4px;gap:4px}}
`;

const NOTE_COLORS = { bg: "var(--ab-field)", fg: "var(--ab-fg)", muted: "var(--ab-muted)", line: "var(--ab-line)", field: "var(--ab-bg)", accent: "var(--ab-accent)", accentFg: "var(--ab-accent-fg)" };

/** 「<디자인 시스템> 아닌 것」에서 고른 요소에 미리 채우는 요청. */
const RAW_NOTE = `${SYSTEM_NAME} 컴포넌트로 바꿔 주세요`;
/** 「모두 한 번에 첨부」 한 목록의 요소 이름. 칩에는 첫 빈칸 앞까지만 나와 줄지 않는 빈칸으로 잇는다. */
const RAW_ALL = `${SYSTEM_NAME}\u00a0아닌\u00a0것`;
const ODD_ALL = "어긋난\u00a0것";
const isAll = (detail: string) => [RAW_ALL, ODD_ALL].some((name) => detail.includes(`\nelement: ${name} `));
/** 쓰는 동안 고른 요소를 끌기 시작했을 때 pickJs 가 돌려주는 값. */
const DRAG = "__ab-browser:drag";

/*
 * 요소 선택. note 면 요청을 쓰는 동안이다: 지금 요소는 그대로 두고 다른 요소를 짚을 때만 점선으로 알리며, 페이지의 링크·단추는 눌리지 않는다. 선택 상자를 요소의 outline 이 아니라 페이지 맨 위 고정 상자로 그려 조상의 overflow 에 잘리지 않게 한다.
 * 누르면 붙여 넣을 상세 정보로, Esc 면 null, 코드가 취소하면 false 로 끝나는 Promise 다.
 */
const pickJs = (note: boolean) => `new Promise((resolve) => {
  if (window.__abPickCancel) window.__abPickCancel();
  const box = document.createElement("div"), tip = document.createElement("div");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;${note ? "border:1px dashed #3b82f6" : "border:2px solid #3b82f6;background:rgba(59,130,246,.12)"};border-radius:2px;display:none";
  tip.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;padding:3px 8px;border-radius:6px;background:rgba(24,24,27,.96);color:#fff;font:500 11px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:nowrap;max-width:calc(100vw - 8px);box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;display:none";
  document.documentElement.append(box, tip);
  ${DETAIL_JS}
  // 고치기 전 모습을 찍는 동안에는 페이지가 마우스를 받지 않게 해 두므로(before.ts), 훑는 사이만 풀어 가려진 것과 눌리는 자리를 제대로 본다.
  // 아래쪽 알약: 디자인 시스템으로 그리지 않은 단추·입력칸·표(주황)와 이 화면에서 어긋난 것(분홍)의 수. 누르면 점선으로 모두 짚는다(다시 고를 때도 켜 둔 채).
  const local = ${LOCAL_RE}.test(location.hostname), passes = (v) => { for (const b of document.querySelectorAll("[data-ab-pin=off-pass]")) b.style.pointerEvents = v; }, scan = () => { if ((${note} && !window.__abOffOn) || !local) return []; const calm = window.${CLEAN}?.sheet; if (calm) calm.disabled = true; passes("none"); try { return ${SCAN_JS}; } finally { passes("auto"); if (calm) calm.disabled = false; } };
  /** 「일부러」 를 띄워 둔 요소. 다시 훑어 점선을 새로 그려도 그대로 띄운다. */
  let lit = null;
  const raws = (${note} && !window.__abRawOn) || !systemUsed() ? [] : [...document.querySelectorAll("button,input,textarea,select,table,[role]")].filter(rawOf); let odds = scan();
  const oddOf = (el) => odds.find((o) => o.el === el), marks = [], dock = document.createElement("div"); let live = true;
  const pile = (flag, pin, label, bg, ink, els) => { const make = (tag) => { const d = document.createElement("div"); d.setAttribute("data-ab-pin", pin + "-" + tag); d.style.cssText = "padding:6px 12px;border-radius:999px;font:600 12px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.25);" + (tag === "chip" ? "background:" + bg + ";color:" + ink : "background:#1c1917;color:#fff"); return d; }; return { flag, pin, label, bg, els, chip: make("chip"), all: make("all") }; };
  const piles = [pile("__abRawOn", "raw", "${SYSTEM_NAME} 아닌 것", "#f59e0b", "#1c1917", () => raws), pile("__abOffOn", "off", "어긋난 것", "#ec4899", "#fff", () => odds.map((o) => o.el))];
  // 일부러 그렇게 둔 것은 넘기면 이 브라우저에서 다시 짚지 않는다(세션이 받는 목록에서도 빠진다).
  const back = pile("", "off", "", "", "", () => []).all; back.setAttribute("data-ab-pin", "off-back"); const pass = (ids) => { try { ids ? localStorage.setItem("ab-odd-ok", JSON.stringify([...JSON.parse(localStorage.getItem("ab-odd-ok") ?? "[]"), ...ids])) : localStorage.removeItem("ab-odd-ok"); } catch {} odds = scan(); mark(); };
  dock.setAttribute("data-ab-pin", "dock"); dock.style.cssText = "position:fixed;z-index:2147483647;left:0;right:0;bottom:12px;display:flex;flex-direction:column;align-items:center;gap:6px;pointer-events:none"; document.documentElement.append(dock);
  const mark = () => { for (const m of marks.splice(0)) m.node.remove(); const rows = [document.createElement("div"), document.createElement("div")]; for (const d of rows) d.style.cssText = "display:flex;flex-wrap:wrap;justify-content:center;gap:6px;pointer-events:auto";
    for (const p of piles) { const n = p.els().length, on = !!window[p.flag]; if (!n) continue; p.chip.textContent = p.label + " " + n + "개 " + (on ? "표시 중 · 끄기" : "보기"); p.all.textContent = n + "개 모두 한 번에 첨부"; p.all.style.color = p.pin === "raw" ? "#fbbf24" : "#f9a8d4"; if (on && n > 1) rows[0].append(p.all); if (on && p.pin === "off" && odds.passed?.length) { back.textContent = "넘긴 " + odds.passed.length + "개 다시 보기"; rows[0].append(back); } rows[1].append(p.chip); if (!on) continue;
      for (const el of p.els()) { const m = document.createElement("div"); m.setAttribute("data-ab-pin", p.pin); m.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;border-radius:4px;border:2px dashed " + p.bg + ";background:" + p.bg + "14"; document.documentElement.append(m); marks.push({ el, node: m }); if (p.pin !== "off") continue; const b = document.createElement("div"); b.setAttribute("data-ab-pin", "off-pass"); b.textContent = "일부러"; b.style.cssText = "position:absolute;display:none;right:-2px;bottom:100%;padding:2px 8px;border-radius:999px;background:#1c1917;color:#f9a8d4;font:600 11px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap;cursor:pointer;pointer-events:auto"; b.__abOdd = el; if (el === lit) b.style.display = "block"; m.append(b); marks.at(-1).pass = b; } }
    dock.replaceChildren(...rows.filter((d) => d.children.length)); };
  const follow = () => { if (!live) return; for (const m of marks) { const r = m.el.getBoundingClientRect(); Object.assign(m.node.style, { display: m.el.isConnected && r.width ? "block" : "none", left: r.left - 3 + "px", top: r.top - 3 + "px", width: r.width + 6 + "px", height: r.height + 6 + "px" }); } requestAnimationFrame(follow); };
  // 어긋난 것은 보이는 부분만 보므로 굴리기를 멈추거나 페이지가 바뀌면 다시 찾는다.
  let looking; const relook = () => { clearTimeout(looking); looking = setTimeout(() => { if (!live) return; const was = odds; odds = scan(); if (was.length !== odds.length || odds.some((o, i) => o.el !== was[i].el || o.say !== was[i].say)) mark(); }, 250); };
  const eye = new MutationObserver(relook); if (local) eye.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style"] });
  mark(); follow();
  // 같은 컴포넌트가 같은 모양으로 여러 번 그린 것은 한 줄로 묶는다.
  const listed = () => { const groups = new Map(); for (const el of raws) { const text = detail(el), field = (k) => (text.split("\\n").find((l) => l.startsWith(k + ": ")) ?? "").slice(k.length + 2), key = [rawOf(el), field("component"), el.tagName, el.className].join("|"); const group = groups.get(key); if (group) group.n++; else groups.set(key, { n: 1, say: [rawOf(el) + " 후보", field("component") || field("element"), field("text") && "「" + field("text").slice(0, 30) + "」", "selector: " + field("selector")].filter(Boolean).join(" · ") }); }
    return ["[브라우저 요소] " + location.href, "element: ${RAW_ALL} " + raws.length + "개", ...[...groups.values()].map((g, i) => i + 1 + ". " + (g.n > 1 ? "(" + g.n + "개) " : "") + g.say)].join("\\n"); };
  const oddList = () => ["[브라우저 요소] " + location.href, "element: ${ODD_ALL} " + odds.length + "개", ...odds.map((o, i) => { const text = detail(o.el), field = (k) => (text.split("\\n").find((l) => l.startsWith(k + ": ")) ?? "").slice(k.length + 2); return i + 1 + ". " + [o.kind + ": " + o.say, field("component") || field("element"), field("text") && "「" + field("text").slice(0, 30) + "」", "selector: " + field("selector")].filter(Boolean).join(" · "); })].join("\\n");
  // 쓰는 중에 화면을 거의 다 덮는 바탕을 누른 것은 요소를 고른 것이 아니다.
  const blank = (el) => { const r = el.getBoundingClientRect(), w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0); return el === document.body || el === document.documentElement || w * h > innerWidth * innerHeight * .8; };
  // 아이콘은 안쪽 선 하나가 아니라 그림 전체를 고른다. 큰 그림(차트)은 누른 조각을 고른다.
  const under = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY), svg = el?.closest("svg"), r = svg?.getBoundingClientRect(); const got = r && r.width <= 64 && r.height <= 64 ? svg : el;
    // 점선을 켜 두었으면 점선 친 낮은 줄은 그 안의 글이나 아이콘을 눌러도 줄을 고른다.
    return (got && window.__abOffOn && odds.find((o) => o.el !== got && o.el.contains(got) && o.el.getBoundingClientRect().height <= 80)?.el) || got; };
  // 쓰는 동안 고른 요소를 누른 채 끌면 순서 옮기기다.
  let held = null; const onIt = (e) => ${note} && !!window.__abTune && !!e.target?.nodeType && !!window.__abPicked?.contains(e.target);
  const grab = (e) => { held = e.button === 0 && onIt(e) ? [e.clientX, e.clientY] : null; stop(e); };
  const move = (e) => { if (held && !e.buttons) held = null; if (held && Math.hypot(e.clientX - held[0], e.clientY - held[1]) > 6) return done(${JSON.stringify(DRAG)}); if (${note}) document.documentElement.style.cursor = onIt(e) ? "grab" : "crosshair";
    const el = under(e); if (!el || el === box || el === tip) return;
    // 「일부러」 는 가리킨 것에만 띄운다(점선마다 띄우면 옆 요소를 가린다).
    lit = marks.filter((m) => m.pass && (m.pass === el || m.el.contains(el))).at(-1)?.el ?? null; for (const m of marks) if (m.pass) m.pass.style.display = m.el === lit ? "block" : "none";
    if (dock.contains(el) || el.__abOdd) return hide();
    if (${note} && (el === window.__abPicked || blank(el))) return hide();
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: r.left - 2 + "px", top: r.top - 2 + "px", width: r.width + 4 + "px", height: r.height + 4 + "px" });
    const who = identity(el), size = Math.round(r.width) + "×" + Math.round(r.height);
    tip.textContent = (who ? who + " · " + size : name(el) + "  " + size) + (raws.includes(el) ? " · ${SYSTEM_NAME} 아님" : "") + (window.__abOffOn && oddOf(el) ? " · " + oddOf(el).say : "");
    Object.assign(tip.style, { display: "block", left: "4px" }); Object.assign(tip.style, { left: Math.max(4, Math.min(r.left, innerWidth - tip.offsetWidth - 4)) + "px", top: (r.top > 28 ? r.top - 26 : r.bottom + 6) + "px" }); };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const hide = () => { box.style.display = "none"; tip.style.display = "none"; };
  const click = (e) => { stop(e); const el = under(e); const on = piles.find((p) => p.chip === el || p.all === el); if (on) { if (on.chip === el) { window[on.flag] = !window[on.flag]; return mark(); } const text = on.pin === "raw" ? listed() : oddList(); window[on.flag] = false; return done(text); } if (el === back) return pass(null); if (el?.__abOdd) return pass([oddOf(el.__abOdd)?.id].filter(Boolean)); if (el === dock) return; window.__abReady = window.__abOffOn && oddOf(el) ? oddOf(el).ask : window.__abRawOn && raws.includes(el) ? ${JSON.stringify(RAW_NOTE)} : ""; if (${note} && (!el || el === window.__abPicked || blank(el))) return; window.__abNext = el; done(el ? detail(el) : null); };
  // 누르는 순간 열리는 메뉴도 막는다. pointerdown 은 기본 동작을 두어야 뒤따르는 mousedown 이 온다.
  const mute = (e) => e.stopPropagation(), quiet = ["pointerdown", "pointerup", "touchstart", "touchend"], still = ["mouseup", "dblclick", "auxclick"];
  const key = (e) => { if (e.key === "Escape") { stop(e); done(null); } };
  const done = (v) => { window.__abPickCancel = null; live = false; clearTimeout(looking); eye.disconnect(); for (const m of [box, tip, dock, ...marks.map((m) => m.node)]) m.remove(); removeEventListener("scroll", relook, true); removeEventListener("resize", relook);
    removeEventListener("mousemove", move, true); removeEventListener("mousedown", grab, true); removeEventListener("click", click, true);
    for (const t of quiet) removeEventListener(t, mute, true); for (const t of still) removeEventListener(t, stop, true); removeEventListener("keydown", key, true); removeEventListener("scroll", hide, true); document.documentElement.style.cursor = ""; resolve(v); };
  window.__abPickCancel = () => done(false);
  addEventListener("mousemove", move, true); addEventListener("mousedown", grab, true); addEventListener("click", click, true);
  for (const t of quiet) addEventListener(t, mute, true); for (const t of still) addEventListener(t, stop, true); addEventListener("keydown", key, true); addEventListener("scroll", hide, true); addEventListener("scroll", relook, true); addEventListener("resize", relook); document.documentElement.style.cursor = "crosshair";
})`;

/** 앞에 첨부한 요청을 이만큼 뒤까지 다시 쓰게 둔다. 보낸 결과를 보고 「얘도」 하는 일이 잦다. */
const ASK_AGAIN_MS = 30 * 60_000;
let lastAsk: { text: string; at: number } | null = null;
/** 방금 누른 요소를 고른 요소로 삼고, [이미 붙인 첨부의 id, 점선으로 짚은 요소면 미리 채울 요청] 을 돌려준다. */
const TAKE_JS = `(() => { window.__abPicked = window.__abNext; return [window.__abPins ? window.__abPins.of(window.__abPicked) : "", window.__abReady || ""]; })()`;

/** 바깥·안쪽으로 옮겨 고른 요소의 상세 정보. */
const PICKED_JS = `(() => { const el = window.__abPicked; if (!el || !el.isConnected) return null; ${DETAIL_JS} return detail(el); })()`;

/** 고른 요소를 감싼 요소를 누른 것으로 친다. */
const OUTER_JS = `(() => { const el = window.__abPicked && window.__abPicked.parentElement; if (!el || !el.isConnected) return null; window.__abNext = el; ${DETAIL_JS} return detail(el); })()`;

const PICK_CANCEL_JS = "window.__abPickCancel && window.__abPickCancel()";

/*
 * 프로필: Paseo 내장 브라우저의 프로필 목록(데스크톱 앱 브리지 paseoDesktop.browser)과 저장소를 그대로 쓴다.
 * 기본은 persist:paseo-browser, 이름 붙은 프로필은 persist:paseo-profile-<slug> 라 내장 브라우저에서 한 로그인이 이어진다.
 * 워크스페이스마다 고른 프로필을 localStorage 에 둔다.
 */
type ProfileEntry = { slug: string; name: string; color: string };
type ProfileResult = { ok: true; profile: ProfileEntry } | { ok: false; code: string };
declare const window:
  | {
      addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void;
      paseoDesktop?: {
        browser?: {
          listProfiles?(): Promise<ProfileEntry[]>;
          createProfile?(input: { name: string; color?: string }): Promise<ProfileResult>;
          registerAttachedBrowser?(input: { browserId: string; serverId: string; workspaceId: string; webContentsId: number; partition: string }): Promise<unknown>;
          unregisterWorkspaceBrowser?(browserId: string): Promise<unknown>;
          openDevTools?(browserId: string): Promise<unknown>;
        };
        events?: { on(event: string, handler: (payload: unknown) => void): Promise<() => void> };
      };
    }
  | undefined;
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;
const storage = typeof localStorage === "undefined" ? undefined : localStorage;
const DEFAULT_PROFILE = "default";
const partitionOf = (slug: string) => (slug === DEFAULT_PROFILE ? "persist:paseo-browser" : `persist:paseo-profile-${slug}`);
/** upstream styles/identity-colors.ts 의 색. 순서도 같아야 새 프로필 색이 내장 브라우저와 같게 골라진다. */
const PROFILE_COLORS: Record<string, string> = {
  violet: "#7a6aa8", sky: "#3d7ea6", emerald: "#388068", orange: "#a4673a", pink: "#b05c80",
  indigo: "#6a70b8", teal: "#368080", red: "#b06260", amber: "#8f7838", blue: "#5179b0",
};
const PROFILE_ERRORS: Record<string, string> = { duplicate: "같은 이름의 프로필이 있습니다", reserved: "쓸 수 없는 이름입니다", invalid: "이름이 올바르지 않습니다", io: "프로필을 저장하지 못했습니다" };
/*
 * 탭 상태(주소·뷰포트 프리셋·테마·개발자도구 열림)를 워크스페이스마다 localStorage 에 둔다.
 * Paseo 를 새로고침하거나 플러그인을 다시 불러오면 webview 가 새로 만들어지는데, 그때 이 값으로 되살린다.
 * (페이지 안의 입력값·스크롤·뒤로 가기 기록은 webview 와 함께 사라진다.)
 */
type SavedState = { url?: string; preset?: string; scheme?: number; devtools?: boolean };
const stateKey = (workspaceId: string) => `ab-browser:state:${workspaceId}`;
function loadState(workspaceId: string): SavedState {
  try {
    return JSON.parse(storage?.getItem(stateKey(workspaceId)) ?? "{}") ?? {};
  } catch {
    return {};
  }
}
/**
 * 탭 params 의 주소(url·revision)는 탭과 함께 저장돼 Paseo 를 새로고침하면 다시 들어온다.
 * 이미 처리한 요청이면 false 를 돌려 되살린 주소를 옛 요청 주소로 덮지 않게 한다.
 */
export function freshUrlRequest(workspaceId: string, url: string, revision: number): boolean {
  const key = `ab-browser:handled:${workspaceId}`;
  const id = `${revision}|${url}`;
  if (storage?.getItem(key) === id) return false;
  storage?.setItem(key, id);
  return true;
}
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

declare const atob: (data: string) => string;
declare const File: new (parts: unknown[], name: string, options: { type: string }) => unknown;
declare const DataTransfer: new () => { items: { add(file: unknown): void } };
declare const KeyboardEvent: new (type: string, init: Record<string, unknown>) => unknown;
declare const ClipboardEvent: new (type: string, init: { clipboardData: unknown; bubbles: boolean; cancelable: boolean }) => unknown;

/**
 * PNG(base64)를 포커스된 입력칸에 붙여 넣기로 보낸다. Paseo 작성창은 붙여 넣은 이미지를 이미지 첨부로 받는다.
 * 플러그인 첨부 API 는 글 첨부만 있어 이 길로 진짜 이미지를 붙인다.
 */
export function pasteImageIntoFocused(png: string): boolean {
  const target = document.activeElement as { dispatchEvent?(event: unknown): boolean } | null;
  if (!target?.dispatchEvent) return false;
  const raw = atob(png);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  const data = new DataTransfer();
  data.items.add(new File([bytes], `browser-capture-${Date.now()}.png`, { type: "image/png" }));
  target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  return true;
}

/**
 * 포커스된 Paseo 작성창에서 Enter 를 누른 것처럼 보낸다(플러그인 API 에 보내기가 없다). 「전송 단축키」 가 ⌘+Enter 라 맨 Enter 를
 * 작성창이 받지 않으면 ⌘/Ctrl+Enter 를 보낸다. 작성창이 아니면 false.
 */
export function sendFocused(): boolean {
  const target = document.activeElement as { closest?(selector: string): unknown; dispatchEvent(event: unknown): boolean } | null;
  if (!target?.closest?.('[data-testid="message-input-root"]')) return false;
  const mac = !!navigator?.userAgent.includes("Mac");
  const enter = (mod: boolean) => target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey: mod && mac, ctrlKey: mod && !mac, bubbles: true, cancelable: true }));
  if (enter(false)) enter(true);
  return true;
}

/** webview 는 데스크톱 앱(Electron)에만 있다. 다른 기기의 웹 앱은 스트림 뷰어를 쓴다. */
export const ELECTRON = typeof navigator !== "undefined" && /Electron\//.test(navigator.userAgent);

const HOST_ID = "ab-browser-resident";
// 플러그인을 다시 불러오면 앞 코드가 만든 상주 화면은 옛 동작을 물고 있어 지운다. 다음에 쓸 때 새로 만든다.
if (ELECTRON) document.getElementById(HOST_ID)?.remove();

/**
 * 등록한 webview(browserId)별 ⌘L·새 창 처리. 앱 이벤트 구독은 한 번만 하고, 다시 불러오면 앞 코드의 구독을 끊고
 * 앞 코드가 등록한 browserId 도 레지스트리에서 지운다(위에서 지운 옛 webview 의 등록이 남지 않게).
 */
const browserEvents = new Map<string, { focusUrl(): void; open(url: string): void }>();
const registeredIds = new Set<string>();
if (ELECTRON && window?.paseoDesktop?.events) {
  const g = globalThis as { __abBrowserEventsOff?: Array<() => void>; __abBrowserIds?: Set<string> };
  for (const id of g.__abBrowserIds ?? []) void window.paseoDesktop.browser?.unregisterWorkspaceBrowser?.(id).catch(() => {});
  g.__abBrowserIds = registeredIds;
  for (const off of g.__abBrowserEventsOff ?? []) off();
  const offs: Array<() => void> = (g.__abBrowserEventsOff = []);
  const on = (event: string, handler: (payload: Record<string, unknown>) => void) =>
    void window?.paseoDesktop?.events?.on(event, (p) => handler((p ?? {}) as Record<string, unknown>)).then((off) => offs.push(off), () => {});
  on("browser-shortcut", (p) => p.action === "focus-url" && browserEvents.get(String(p.browserId))?.focusUrl());
  on("browser-new-tab-request", (p) => typeof p.url === "string" && browserEvents.get(String(p.sourceBrowserId))?.open(p.url));
}

/**
 * 숨긴 상주 화면: 마지막 자리·크기 그대로 앱 화면 뒤(z-index:-1, 내장 브라우저 상주 영역과 같은 방식)에 투명하게 둔다.
 * 1px 로 줄이거나 화면 밖으로 빼면 페이지를 그리지 않아 에이전트의 스크린샷이 응답하지 않는다.
 * 자리를 옮기면(예전엔 왼쪽 위 0,0) webview 가 몇 프레임 늦게 사라지며 세션 전환 때 왼쪽에 비쳐 보여, 자리는 그대로 둔다.
 */
const parked = (pos: string) => `${pos};overflow:hidden;pointer-events:none;opacity:0;z-index:-1`;
const INITIAL_POS = "position:fixed;left:0;top:0";

type Pin = SentPick & { id: string; agent: string | null };
type Resident = { surface: El; root: El; hooks: PanelHooks | null; announce(): void; reload(ignoreCache: boolean): void; navigate(url: string, app?: string): void; follow(url: string): void; setView(view: TabView): void; setLook(look: PageLook | null): void; setColors(c: Colors): void; keepPins(ids: string[], agents: readonly string[]): void; running(ids: readonly string[] | null): void; busy(now: boolean | null): void; stopPick(): void; showTuned(on: boolean): void; restore(): void; dispose(): void; pos: string };
const residents = new Map<string, Resident>();

function residentHost() {
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    document.body.appendChild(host);
  }
  return host;
}

/** 에이전트의 새로고침을 그 워크스페이스 webview 에서 한다. 상주 화면이 없으면 아무것도 하지 않는다. */
export function reloadResident(workspaceId: string, ignoreCache: boolean) {
  residents.get(workspaceId)?.reload(ignoreCache);
}

export const closeExtraTab = (workspaceId: string) => calls.closeExtraTab(workspaceId);

/** 그 워크스페이스의 상주 화면을 없앤다. 다시 열면 저장한 주소로 새로 뜬다. */
export function removeResident(workspaceId: string) {
  residents.get(workspaceId)?.dispose();
  residents.delete(workspaceId);
}

/**
 * 탭이 닫힌 상주 화면을 없앤다. 탭 전환·워크스페이스 이동으로 패널만 내려간 것은 탭이 남아 있어 그대로 둔다.
 * 숨은 탭은 패널 없이 닫힐 수 있어, 패널이 붙거나 내려갈 때 전부 본다(레이아웃 구독은 앱 상태가 바뀔 때마다 워크스페이스 수만큼 돌아 쓰지 않는다).
 */
export function removeClosed() {
  for (const workspaceId of [...residents.keys()]) if (calls.tabClosed(workspaceId)) removeResident(workspaceId);
}

/*
 * 다른 기기의 앱: 에이전트는 데몬 맥 앱의 webview 를 조작하므로 이 기기의 webview 에는 아무것도 열리지 않는다.
 * 서버가 알려 준 에이전트의 마지막 주소를 따라간다(주소만 같고, 클릭·입력한 상태는 오지 않는다).
 * 상주 화면이 아직 없으면 기억해 두었다가 패널이 붙을 때 연다.
 */
export type AgentPage = { url: string; at: number };
const agentPages = new Map<string, AgentPage>();
export function followAgent(workspaceId: string, page?: AgentPage) {
  if (page && page.at > (agentPages.get(workspaceId)?.at ?? 0)) agentPages.set(workspaceId, page);
  const next = agentPages.get(workspaceId);
  const resident = residents.get(workspaceId);
  const key = `ab-browser:followed:${workspaceId}`;
  if (!next || !resident || Number(storage?.getItem(key) ?? 0) >= next.at) return;
  storage?.setItem(key, String(next.at));
  resident.follow(next.url);
}

/** 데몬이 알려 준 테마·뷰포트. 상주 화면이 아직 없으면 저장해 두었다가 만들 때 쓴다. */
export function applyView(workspaceId: string, view: TabView) {
  const resident = residents.get(workspaceId);
  if (resident) resident.setView(view);
  else storage?.setItem(stateKey(workspaceId), JSON.stringify({ ...loadState(workspaceId), ...view }));
}

/** 데몬이 알려 준 화면 위 시안. 상주 화면이 아직 없으면 기억해 두었다가 만들 때 얹는다. */
const pageLooks = new Map<string, PageLook>();
export function applyLook(workspaceId: string, look: PageLook | null) {
  if (look) pageLooks.set(workspaceId, look);
  else pageLooks.delete(workspaceId);
  residents.get(workspaceId)?.setLook(look);
}

/** 그 워크스페이스의 상주 화면. 없으면 blankUrl 로 webview 를 띄운다. */
export function ensureResident(workspaceId: string, blankUrl: string, serverId: string): Resident {
  const known = residents.get(workspaceId);
  if (known) return known;
  const surface = document.createElement("div");
  surface.style.cssText = parked(INITIAL_POS);
  surface.setAttribute("inert", "");
  const root = document.createElement("div");
  // 크기는 px 로 둔다. 숨겨 둔 동안에도 마지막 크기로 그려야 에이전트의 스냅샷·스크린샷이 그 크기로 나온다.
  root.style.cssText = "container:abx/inline-size;position:relative;width:1280px;height:800px;display:flex;flex-direction:column;background:var(--ab-bg);color:var(--ab-fg);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif";
  root.innerHTML = `
<style>${TOOLBAR_CSS}${REVIEW_CSS}${LOOKS_CSS}${TUNE_CSS}${DOWN_CSS}${NARROW_CSS}</style>
<div class="abx-bar">
  <div class="abx-grp">
    <button class="abx-btn" data-k="back" data-tip="뒤로" aria-label="뒤로" disabled>${icon("back")}</button>
    <button class="abx-btn" data-k="forward" data-tip="앞으로" aria-label="앞으로" disabled>${icon("forward")}</button>
    <button class="abx-btn" data-k="reload" data-tip="새로고침" aria-label="새로고침">${icon("reload")}</button>
  </div>
  <input class="abx-url" data-k="url" spellcheck="false" placeholder="주소 입력 후 Enter" aria-label="주소">
  <button class="abx-btn abx-profile" data-k="profile" data-tip="프로필 (로그인·쿠키 따로 쓰기)" aria-label="프로필" aria-haspopup="menu" aria-expanded="false">${icon("user")}<span data-k="profileName">기본</span>${icon("chevron", 12)}</button>
  <div class="abx-grp">
    <button class="abx-btn" data-k="preset" data-tip="뷰포트 크기" aria-label="뷰포트 크기" aria-haspopup="menu" aria-expanded="false"><span data-k="presetIcon">${icon("fit")}</span>${icon("chevron", 12)}</button>
    <button class="abx-btn" data-k="scheme" data-tip="테마: 기본" aria-label="테마">${icon("schemeAuto")}</button>
    <button class="abx-btn" data-k="devtools" data-tip="개발자도구" aria-label="개발자도구">${icon("devtools")}</button>
    <button class="abx-btn" data-k="pick" data-tip="요소 선택" aria-label="요소 선택">${icon("pick")}</button>
    <button class="abx-btn" data-k="capture" data-tip="영역 캡처" aria-label="영역 캡처">${icon("capture")}</button>
    <button class="abx-btn" data-k="motion" data-tip="움직임 녹화 (깜빡임·애니메이션)" aria-label="움직임 녹화">${icon("motion")}</button>
  </div>
</div>
<div class="abx-menu" data-k="menu" role="menu" style="display:none;top:34px;right:8px"><button class="abx-item" role="menuitem" data-k="audit" title="휴대폰·중간·데스크톱 폭에서 페이지 끝까지 보고, 크기·간격·잘림·겹침이 어긋난 곳과, 앞서 본 다른 화면과 크기가 다른 단추·필터를 한 첨부로 붙입니다">${icon("pick")}<span>모든 폭에서 어긋난 것 찾기</span></button><div class="abx-menu-sep"></div>${presetMenuHtml()}</div>
<div class="abx-menu" data-k="pmenu" role="menu" style="display:none;top:34px"></div>
${REVIEW_HTML}${FRESH_HTML}${LOOKS_HTML}
<div style="flex:1;min-height:0;display:flex;flex-direction:column">
  <div data-k="stage" style="position:relative;flex:1;min-height:0;overflow:hidden">
    <div data-k="frame" style="position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:0 0"></div>
    <div class="abx-down" data-k="down" role="status">
      <div data-k="downTitle" class="abx-down-t"></div>
      <div data-k="downNote" class="abx-down-n"></div>
      <div class="abx-down-b"><button data-k="downServers" class="main">앱 서버 켜기</button><button data-k="downRetry">다시 열기</button></div>
    </div>
    <div class="abx-cover" data-k="cover" aria-hidden="true"></div>
    <div class="abx-rec" data-k="rec" role="status"><i></i><span data-k="recText"></span><button data-k="recCancel">취소</button><button data-k="recEnd" class="main">끝내기</button></div>
    <div data-k="toast" style="position:absolute;left:50%;bottom:16px;transform:translateX(-50%);display:none;padding:6px 12px;border-radius:8px;background:rgba(24,24,27,.96);color:#fff"></div>
  </div>
  <div data-k="dt" style="display:none;flex:0 0 45%;min-height:0;border-top:1px solid var(--ab-line)"></div>
</div>`;
  const $ = (k: string) => root.querySelector(`[data-k="${k}"]`);
  const [urlEl, presetBtn, presetIconEl, menu, stage, frame, toastEl, dt, pickBtn, schemeBtn, dtBtn, backBtn, forwardBtn, reloadBtn, profileBtn, pmenu, captureBtn, downEl, downTitle, downNote, downServers, downRetry, motionBtn, rec, recText, recEnd, recCancel, coverEl, auditBtn] =
    ["url", "preset", "presetIcon", "menu", "stage", "frame", "toast", "dt", "pick", "scheme", "devtools", "back", "forward", "reload", "profile", "pmenu", "capture", "down", "downTitle", "downNote", "downServers", "downRetry", "motion", "rec", "recText", "recEnd", "recCancel", "cover", "audit"].map($);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const toast = (text: string, ms = 1800) => {
    clearTimeout(toastTimer);
    toastEl.textContent = text;
    toastEl.style.display = "block";
    toastTimer = setTimeout(() => (toastEl.style.display = "none"), ms);
  };
  const on = (el: El, active: boolean) => el.classList.toggle("on", active);

  surface.appendChild(root);
  residentHost().appendChild(surface);

  let view: Webview;
  // 서버는 이 webview 의 빈 페이지 주소로 CDP 대상을 안다. 첫 주소(저장한 주소)도 서버가 열어, 에이전트의 이동과 순서가 엇갈리지 않는다.
  // 페이지에 표시를 심는 방법은 executeJavaScript 가 로드가 끝날 때까지 기다려 쓰지 않는다.
  let page = "";
  let target: string | undefined;
  let first: "waiting" | "ready" | "open" | "done" = "waiting"; // 첫 주소의 상태
  const announce = () => {
    if (remote || first === "waiting") return Promise.resolve(true);
    const from = view;
    return calls.attached({ workspaceId, page, target, url: pending, state: first }).then((r) => view !== from || !!(target = r.target));
  };
  /** 서버에 첫 주소를 열게 한다. 서버가 이 webview 를 모르면 직접 연다. */
  const openFirst = () => {
    const from = view;
    const direct = () => void (view === from && pending && view.loadURL(pending).catch(() => {}));
    announce().then((known) => known || direct(), direct);
  };
  let ready = false;
  let scriptable = false; // dom-ready 뒤라 executeJavaScript 를 부를 수 있다.
  let pending: string | undefined; // 아직 뜨지 않은 첫 주소
  const go = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    const url = /^([a-z][a-z0-9+.-]*:\/\/|(about|data|file|chrome|view-source|mailto|blob|javascript):)/i.test(text) ? text : (/^(localhost|127\.|\[::1\])/.test(text) ? "http://" : "https://") + text;
    if (!ready || (pending && !remote)) {
      pending = url;
      return void (ready && openFirst());
    }
    view.loadURL(url).catch(() => {});
  };
  // 처음 띄운 빈 페이지는 뒤로 가기 기록에서 지운다.
  const blankBase = blankUrl.split("?")[0];
  let cleared = false;
  const showUrl = () => {
    const url = view.getURL();
    const blank = url.startsWith(blankBase);
    if (!cleared && !blank) {
      cleared = true;
      view.clearHistory();
    }
    if (document.activeElement !== urlEl) urlEl.value = blank ? "" : url;
    // 되살릴 주소를 띄우기 전의 빈 페이지는 저장하지 않는다(덮어쓰면 새로고침 직후 다시 새로고침할 때 주소를 잃는다).
    if (!blank || !pending) save({ url: blank ? "" : url });
  };
  // 뒤로·앞으로는 갈 곳이 있을 때만 켜고, 불러오는 동안 새로고침 단추는 멈춤(X)으로 바꾼다.
  const syncNav = () => {
    backBtn.disabled = !view.canGoBack();
    forwardBtn.disabled = !view.canGoForward();
  };
  let loading = false;
  const setLoading = (next: boolean) => {
    loading = next;
    reloadBtn.innerHTML = icon(next ? "stop" : "reload");
    reloadBtn.setAttribute("data-tip", next ? "불러오기 멈춤" : "새로고침");
    reloadBtn.setAttribute("aria-label", next ? "불러오기 멈춤" : "새로고침");
  };

  /*
   * 페이지를 열지 못하면 webview 는 빈 화면만 남긴다. 그 위에 까닭을 덮고, 꺼진 개발 서버나 끊긴 인터넷은 돌아오면 저절로 다시 연다.
   * 다른 기기의 탭도 localhost 는 데몬 맥의 것이라 서버가 포트를 본다. 다음 페이지가 뜰 때까지 덮어 두어 다시 여는 동안 깜빡이지 않는다.
   */
  let down: { url: string } | null = null;
  const clearDown = () => {
    down = null;
    downEl.classList.remove("on");
  };
  const showDown = (url: string, code: number, reason: string) => {
    const { hostname, host, port, protocol } = new URL(url);
    const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(hostname);
    // 인증서·주소 형식 오류는 서버가 켜져도 그대로다. -324 는 켜지는 중인 서버가 답 없이 끊은 것이다.
    const off = local && ((code > -200 && code !== -107) || code === -324);
    const offline = code === -106;
    const mine = (down = { url });
    downTitle.textContent = off ? `${host} 서버가 ${code === -102 || remote ? "꺼져 있습니다" : "응답하지 않습니다"}` : offline ? "인터넷 연결이 끊겼습니다" : code === -105 ? `${host} 주소를 찾을 수 없습니다` : `${host || url} 페이지를 열지 못했습니다`;
    downNote.textContent = off ? "켜지면 이 주소를 저절로 다시 엽니다" : offline ? "연결되면 저절로 다시 엽니다" : code === -105 ? "주소를 확인하세요" : reason;
    downServers.style.display = off ? "" : "none";
    downEl.classList.add("on");
    if (document.activeElement !== urlEl) urlEl.value = url;
    if (offline) window?.addEventListener("online", () => down === mine && retryDown(), { once: true });
    if (off) void waitServer(mine, Number(port) || (protocol === "https:" ? 443 : 80));
  };
  const retryDown = () => {
    if (!down) return;
    downNote.textContent = "여는 중…";
    view.loadURL(down.url).catch(() => {});
  };
  /** 탭이 보이는 동안만 기다린다. */
  const waitServer = async (mine: { url: string }, port: number) => {
    while (down === mine) {
      // 포트는 열렸는데 답이 없는 서버를 쉬지 않고 다시 열지 않게 먼저 쉰다.
      await new Promise((r) => setTimeout(r, 1000));
      const seen = () => !surface.hasAttribute("inert") && document.visibilityState === "visible";
      const open = seen() && (await calls.waitPort(port).catch(() => false));
      if (down !== mine) return;
      if (open && seen()) return retryDown();
    }
  };
  downRetry.addEventListener("click", retryDown);
  downServers.addEventListener("click", () => calls.openAppServers(workspaceId));

  /*
   * webview 를 앱의 내장 브라우저 레지스트리에 등록한다. 등록하지 않으면 탭에 포커스가 있을 때 ⌘R 이 Paseo 창 전체를 새로 불러오고,
   * target=_blank·window.open 은 앱이 쌓아 두기만 해서 아무 일도 없다. 등록하면 앱이 ⌘R·⌘⇧R 로 이 페이지만 새로 불러오고,
   * ⌘L 과 새 창 요청을 이벤트로 보내 준다(앱은 레이아웃에 없는 browserId 의 요청을 무시하므로 여기서 받아 처리한다).
   */
  let browserId = "";
  const unregister = () => {
    if (!browserId) return;
    browserEvents.delete(browserId);
    registeredIds.delete(browserId);
    void window?.paseoDesktop?.browser?.unregisterWorkspaceBrowser?.(browserId).catch(() => {});
  };
  const register = (target: Webview, partition: string) => {
    const desktop = window?.paseoDesktop;
    if (!desktop?.browser?.registerAttachedBrowser) return;
    const id = `ab-browser-${workspaceId}-${target.getWebContentsId()}`;
    if (id === browserId) return;
    unregister();
    browserId = id;
    registeredIds.add(id);
    browserEvents.set(id, { focusUrl: () => (urlEl.focus(), urlEl.select()), open: (url) => go(url) });
    void desktop.browser.registerAttachedBrowser({ browserId: id, serverId, workspaceId, webContentsId: target.getWebContentsId(), partition }).catch(() => {});
  };

  /*
   * webview 를 그 프로필의 저장소(partition)로 띄운다. partition 은 띄운 뒤 바꿀 수 없어 프로필을 바꾸면 webview 를 새로 만든다.
   * 새 webview 는 CDP 대상도 새것이라 서버에 새로 알린다.
   */
  // 아래에서 정의하는 요소 선택·테마 상태를 webview 가 바뀔 때 맞추는 자리(정의 전에 mountView 가 처음 불리므로 변수로 둔다).
  let onNewDocument = () => {};
  let onLoaded = () => {};
  let onMoved = () => {};
  let newDocument = false;
  let onViewReady = (): Promise<unknown> => Promise.resolve();
  // 다른 기기에서는 호스트 터널이 열린 뒤에 webview 를 붙인다. 실패하면 새로고침 단추로 다시 시도한다.
  const remote = isRemoteHost(serverId);
  let cdp: Promise<LocalCdp> | null = null;
  let connectView = () => {};
  let route: "direct" | "relay" = "direct";
  const useRoute = ({ relay, probeMs }: HostRoute) => {
    route = relay ? "relay" : "direct";
    calls.reportRoute({ route, probeMs }).catch(() => {});
    if (relay) toast("맥에 직접 닿지 않아 느린 연결(릴레이)로 엽니다. Tailscale 이 켜져 있는지 보고 새로고침하세요", 6000);
  };
  const mountView = (slug: string, url: string) => {
    onNewDocument();
    clearDown();
    view?.remove();
    ready = false;
    scriptable = false;
    cdp?.then((c) => c.close(), () => {});
    cdp = null;
    cleared = false;
    target = undefined;
    first = "waiting";
    const firstIs = (state: "open" | "done") => {
      if (view !== next || !ready || first === state || first === "done" || next.getURL().startsWith(blankBase)) return;
      first = state;
      pending = undefined;
      announce().catch(() => {});
    };
    pending = url || undefined;
    setLoading(false);
    const next = document.createElement("webview") as Webview;
    next.setAttribute("allowpopups", "");
    next.style.cssText = "display:flex;width:100%;height:100%;border:0";
    let partition = "";
    let started = false;
    const blankLoaded = new Promise<void>((r) => next.addEventListener("did-stop-loading", () => r()));
    next.addEventListener("dom-ready", () => {
      register(next, partition);
      next.executeJavaScript(NAV_KEYS_JS).catch(() => {});
      scriptable = true;
      if (started) return;
      started = true;
      // 다른 기기의 webview 는 그 기기의 디버깅 포트로 테마를 건다. 빈 페이지 주소가 아직 이 webview 만의 것일 때 대상을 찾아 둔다.
      if (remote) (cdp = connectLocalCdp(next.src)).catch(() => {});
      // 테마 흉내를 먼저 걸고 첫 주소를 띄운다. 로드할 때 prefers-color-scheme 을 읽어 테마를 정하는 페이지가 기본 테마로 굳지 않게.
      // 흉내가 늦으면(대상 찾기는 최대 20초) 3초까지만 기다린다. 그동안 온 주소 요청은 pending 에 모인다.
      // 빈 페이지의 로드가 끝난 뒤에 옮긴다. 먼저 옮기면 loadURL 이 빈 페이지의 로드 완료를 첫 주소의 것으로 알고 끝난다.
      void Promise.all([blankLoaded, Promise.race([onViewReady(), new Promise((r) => setTimeout(r, 3000))])]).then(() => {
        if (view !== next) return;
        ready = true;
        first = pending ? "ready" : "done";
        if (!remote) return openFirst();
        const url = pending;
        pending = undefined;
        if (url) go(url);
      });
    });
    next.addEventListener("did-navigate", () => (clearDown(), showUrl(), syncNav(), firstIs("open")));
    // 녹화 중에 다른 문서로 옮기면 그 문서에서 이어 적는다.
    next.addEventListener("dom-ready", () => recording?.from === next && void next.executeJavaScript(MOTION_JS).catch(() => {}));
    next.addEventListener("did-fail-load", (e) => {
      const fail = e as { isMainFrame?: boolean; errorCode?: number; errorDescription?: string; validatedURL?: string };
      // -3 은 다른 주소로 옮기거나 멈춰서 그만둔 것이다.
      if (view === next && fail.isMainFrame && fail.errorCode !== -3 && fail.validatedURL) showDown(fail.validatedURL, fail.errorCode ?? 0, fail.errorDescription ?? "");
    });
    // 다른 문서로 가면 옛 문서의 요소 선택은 끝난 것으로 본다(답이 오지 않아 선택 단추가 켜진 채 남지 않게).
    next.addEventListener("did-start-navigation", (e) => {
      const nav = e as { isMainFrame?: boolean; isInPlace?: boolean; url?: string };
      if (nav.isMainFrame && down && nav.url !== down.url) clearDown();
      if (nav.isMainFrame && !nav.isInPlace) (onNewDocument(), (newDocument = true));
    });
    next.addEventListener("console-message", (e) => (e as { message?: string }).message === DEVTOOLS_SIGNAL && toggleDevtools());
    next.addEventListener("did-navigate-in-page", (e) => e.isMainFrame && (showUrl(), syncNav(), onMoved()));
    let loadingAt = 0;
    next.addEventListener("did-start-loading", () => ((loadingAt = Date.now()), setLoading(true)));
    next.addEventListener("did-stop-loading", () => {
      setLoading(false);
      syncNav();
      firstIs("done");
      if (newDocument) onLoaded(); // iframe 이 뜬 것은 뺀다.
      newDocument = false;
      if (remote && ready) calls.reportRoute({ route, loadMs: Date.now() - loadingAt }).catch(() => {});
    });
    view = next;
    const attach = (name: string) => {
      if (view !== next || partition) return;
      partition = name;
      next.setAttribute("partition", name);
      page = `${blankUrl}?v=${Math.random().toString(36).slice(2)}`;
      next.src = page;
      frame.appendChild(next);
    };
    connectView = () => {
      if (partition) {
        // 다른 기기에서는 그 사이 네트워크가 바뀌었을 수 있어 터널부터 지금 닿는 연결로 맞춘다.
        const reload = () => view === next && scriptable && view.reload();
        return void (remote ? hostPartition(serverId, slug).then(useRoute).then(reload, reload) : reload());
      }
      if (!remote) return attach(partitionOf(slug));
      toast("데몬 컴퓨터에 연결하는 중…");
      hostPartition(serverId, slug).then((r) => (useRoute(r), attach(r.partition)), (e: unknown) => view === next && toast(`연결 실패(새로고침으로 다시 시도): ${e instanceof Error ? e.message : String(e)}`, 10_000));
    };
    connectView();
  };
  const currentUrl = () => {
    const url = pending ?? (ready ? view.getURL() : "");
    return url.startsWith(blankBase) ? "" : url;
  };
  const profileKey = `ab-browser:profile:${workspaceId}`;
  // 앱(관리자·사용자 …)마다 마지막으로 고른 프로필. 로컬 앱은 모두 localhost 라 로그인 쿠키가 섞여 앱마다 프로필을 따로 쓴다.
  const appProfileKey = (name: string) => `ab-browser:app-profile:${name}`;
  let app: { name: string; origin: string } | null = null;
  let profile = storage?.getItem(profileKey) || DEFAULT_PROFILE;
  const saved = loadState(workspaceId);
  const save = (patch: SavedState) => {
    Object.assign(saved, patch);
    storage?.setItem(stateKey(workspaceId), JSON.stringify(saved));
  };
  mountView(profile, saved.url ?? "");

  backBtn.addEventListener("click", () => scriptable && view.canGoBack() && view.goBack());
  forwardBtn.addEventListener("click", () => scriptable && view.canGoForward() && view.goForward());
  reloadBtn.addEventListener("click", () => (loading ? view.stop() : connectView()));
  urlEl.addEventListener("focus", () => urlEl.select());
  urlEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      go(urlEl.value);
      urlEl.blur();
    } else if (e.key === "Escape") {
      showUrl();
      urlEl.blur();
    }
  });

  // 뷰포트 프리셋: webview 를 정한 크기로 두고 패널보다 크면 줄여 보여 준다.
  let lift = 0; // 요청 입력칸에 가린 요소를 보이려고 화면을 밀어 올린 양(페이지가 더 굴러가지 않을 때)
  const place = () => {
    const [w, h] = preset.split("x").map(Number);
    if (!w) return void (frame.style.cssText = `position:absolute;left:0;top:${-lift}px;width:100%;height:100%;transform-origin:0 0`);
    if (!stage.clientWidth) return; // 숨겨 둔 동안은 마지막 크기를 둔다.
    const scale = Math.min(stage.clientWidth / w, stage.clientHeight / h, 1);
    const left = Math.max(0, (stage.clientWidth - w * scale) / 2);
    frame.style.cssText = `position:absolute;left:${left}px;top:${-lift}px;width:${w}px;height:${h}px;transform-origin:0 0;transform:scale(${scale});outline:1px solid var(--ab-line)`;
  };
  // 프리셋 드롭다운: 단추 아래 메뉴를 열고, 고르면 아이콘과 체크를 바꾼다. 바깥을 누르거나 Esc 면 닫는다.
  let preset = saved.preset ?? "fit";
  const items = Array.from(menu.querySelectorAll("[data-preset]"));
  const markPreset = () => {
    let marked = false;
    for (const item of items) {
      const hit: boolean = !marked && item.getAttribute("data-preset") === preset;
      marked ||= hit;
      item.setAttribute("aria-checked", String(hit));
    }
    presetIconEl.innerHTML = icon(presetIcon(preset));
    on(presetBtn, preset !== "fit");
  };
  const setMenu = (open: boolean) => {
    menu.style.display = open ? "block" : "none";
    presetBtn.setAttribute("aria-expanded", String(open));
  };
  presetBtn.addEventListener("click", () => setMenu(menu.style.display === "none"));
  for (const item of items)
    item.addEventListener("click", () => {
      setMenu(false);
      calls.setView(workspaceId, { preset: item.getAttribute("data-preset") ?? "fit" }).catch((e: unknown) => toast("뷰포트: " + (e instanceof Error ? e.message : String(e))));
    });
  root.addEventListener("pointerdown", (e) => {
    if (menu.style.display !== "none" && !menu.contains(e.target) && !presetBtn.contains(e.target)) setMenu(false);
  });
  menu.addEventListener("keydown", (e) => e.key === "Escape" && setMenu(false));
  markPreset();
  const stageSize = new ResizeObserver(place);
  stageSize.observe(stage);

  // 프로필 메뉴: 열 때마다 목록을 다시 읽는다. 고르면 그 프로필 저장소로 webview 를 새로 띄우고 지금 주소를 다시 연다.
  const profiles = window?.paseoDesktop?.browser;
  let catalog: ProfileEntry[] = [];
  const showProfile = () => {
    const entry = catalog.find((p) => p.slug === profile);
    profileBtn.innerHTML = (entry ? `<span class="abx-dot" style="background:${PROFILE_COLORS[entry.color] ?? "var(--ab-muted)"}"></span>` : icon("user")) +
      `<span data-k="profileName">${escapeHtml(entry?.name ?? "기본")}</span>` + icon("chevron", 12);
    on(profileBtn, !!entry);
  };
  const setPmenu = (open: boolean) => {
    pmenu.style.display = open ? "block" : "none";
    profileBtn.setAttribute("aria-expanded", String(open));
    if (open) pmenu.style.setProperty("left", `${Math.max(8, profileBtn.offsetLeft + profileBtn.offsetWidth - 220)}px`);
  };
  const choose = (slug: string) => {
    setPmenu(false);
    if (slug === profile) return;
    profile = slug;
    storage?.setItem(profileKey, slug);
    showProfile();
    mountView(slug, currentUrl());
    // 개발자도구는 옛 webview 에 붙어 있어 닫고 다음에 새로 연다.
    dtFrame?.remove();
    dtFrame = null;
    dt.style.display = "none";
    save({ devtools: false });
    on(dtBtn, false);
  };
  /** 사용자가 메뉴에서 고른 프로필. 그 앱을 다음에 열 때도 쓴다. */
  const pickProfile = (slug: string) => {
    if (app && currentUrl().startsWith(app.origin)) storage?.setItem(appProfileKey(app.name), slug);
    choose(slug);
  };
  const renderPmenu = () => {
    const row = (slug: string, name: string, color: string | null) =>
      `<button class="abx-item" role="menuitemradio" data-slug="${escapeHtml(slug)}" aria-checked="${slug === profile}">` +
      (color ? `<span class="abx-dot" style="background:${PROFILE_COLORS[color] ?? "var(--ab-muted)"}"></span>` : icon("user")) +
      `<span>${escapeHtml(name)}</span><span class="abx-check">${icon("check", 14)}</span></button>`;
    pmenu.innerHTML = '<div class="abx-menu-title">프로필</div>' + row(DEFAULT_PROFILE, "기본", null) + catalog.map((p) => row(p.slug, p.name, p.color)).join("") +
      (profiles?.createProfile ? `<div class="abx-menu-sep"></div><label class="abx-new">${icon("plus")}<input data-k="newProfile" placeholder="새 프로필 이름 후 Enter" spellcheck="false"></label>` : "");
    for (const item of Array.from(pmenu.querySelectorAll("[data-slug]"))) item.addEventListener("click", () => pickProfile(item.getAttribute("data-slug") ?? DEFAULT_PROFILE));
    const input = pmenu.querySelector('[data-k="newProfile"]');
    input?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      const name = input.value.trim();
      if (!name || !profiles?.createProfile) return;
      const used = new Set(catalog.map((p) => p.color));
      const names = Object.keys(PROFILE_COLORS);
      const color = names.find((c) => !used.has(c)) ?? names[catalog.length % names.length];
      profiles.createProfile({ name, color }).then(
        (r) => {
          if (!r.ok) return toast(PROFILE_ERRORS[r.code] ?? "프로필을 만들지 못했습니다");
          catalog = [...catalog, r.profile];
          pickProfile(r.profile.slug);
          toast(`「${r.profile.name}」 프로필로 바꿨습니다`);
        },
        () => toast("프로필을 만들지 못했습니다"),
      );
    });
  };
  const loadProfiles = () =>
    (profiles?.listProfiles?.() ?? Promise.resolve([])).then(
      (list) => {
        catalog = list;
        // 지워진 프로필을 고르고 있었으면 기본으로 돌린다.
        if (profile !== DEFAULT_PROFILE && !list.some((p) => p.slug === profile)) choose(DEFAULT_PROFILE);
        showProfile();
      },
      () => {},
    );
  profileBtn.addEventListener("click", () => {
    if (pmenu.style.display !== "none") return setPmenu(false);
    renderPmenu();
    setPmenu(true);
    void loadProfiles().then(() => pmenu.style.display !== "none" && renderPmenu());
  });
  root.addEventListener("pointerdown", (e) => {
    if (pmenu.style.display !== "none" && !pmenu.contains(e.target) && !profileBtn.contains(e.target)) setPmenu(false);
  });
  pmenu.addEventListener("keydown", (e) => e.key === "Escape" && setPmenu(false));
  void loadProfiles();

  const resident: Resident = {
    surface,
    root,
    hooks: null,
    keepPins: () => {},
    running: () => {},
    busy: () => {},
    stopPick: () => {},
    showTuned: () => {},
    restore: () => {},
    dispose() {
      clearDown();
      recordOff();
      resident.stopPick();
      review.dispose();
      fresh.dispose();
      clicks.removeEventListener("click", onRemove, true);
      clearTimeout(toastTimer);
      stageSize.disconnect();
      unregister();
      cdp?.then((c) => c.close(), () => {});
      surface.remove();
      // 아직 기다리는 연결·첫 주소 띄우기가 떼어 낸 webview 를 만지지 않게 한다(모두 view === next 를 확인한다).
      view = document.createElement("webview") as Webview;
    },
    pos: INITIAL_POS,
    // 서버가 이 webview 의 대상을 모르면(빈 페이지 요청 때 놓침) 다시 띄워 알게 한다.
    announce: () => void announce().then((known) => known || mountView(profile, currentUrl()), () => {}),
    reload: (ignoreCache) => ready && (ignoreCache ? view.reloadIgnoringCache() : view.reload()),
    navigate(url, name) {
      app = name ? { name, origin: new URL(url).origin } : null;
      const kept = name ? storage?.getItem(appProfileKey(name)) : null;
      if (kept && kept !== profile) {
        choose(kept);
        void loadProfiles().then(() => toast(`이 앱에서 쓰던 「${catalog.find((p) => p.slug === profile)?.name ?? "기본"}」 프로필로 엽니다`));
      }
      // 안내에서 앱 서버를 켜면 그 앱의 첫 화면 대신 열려던 주소를 연다.
      go(down && new URL(url).pathname === "/" && new URL(down.url).origin === new URL(url).origin ? down.url : url);
    },
    setView(next) {
      if (next.preset !== undefined && next.preset !== preset) {
        preset = next.preset;
        shownPreset = null;
        save({ preset });
        markPreset();
        place();
      }
      if (next.preset !== undefined && deviceOf(next.preset) !== device) void applyDevice(deviceOf(next.preset), true);
      if (next.scheme !== undefined && next.scheme !== scheme) applyScheme(next.scheme);
    },
    setLook: () => {},
    follow: (url) => (ready ? view.getURL() : pending) !== url && go(url),
    setColors(c) {
      for (const [k, v] of Object.entries({ bg: c.surface0, fg: c.foreground, muted: c.foregroundMuted, line: c.border, field: c.surface1, hover: c.surface2, accent: c.accent, "accent-fg": c.accentForeground, warn: c.statusWarning, ok: c.statusSuccess }))
        root.style.setProperty(`--ab-${k}`, v);
    },
  };

  /*
   * 요소 선택은 하나를 첨부해도 끄지 않고 이어서 고르게 한다. Esc·버튼·메시지 전송·탭 숨김·다른 문서로 이동에 끝난다.
   * 첨부하면 포커스는 작성창에 가 있어(바로 Enter 로 보낼 수 있게) Esc 도 작성창에서 눌린다. Paseo 는 그 Esc 로 도는 에이전트를 멈추므로,
   * 고르는 동안 보이지 않는 popover 를 열어 둔다. Paseo 는 열린 popover 가 있으면 Esc 를 단축키로 쓰지 않는다(keyboard/internal/dom-popover.web.ts).
   */
  let picking = false;
  let noting = false;
  let pickRun = 0;
  let asks = 0;
  let picked = 0; // 이번에 고르기 시작한 뒤 첨부한 수
  let onLost: (() => void) | null = null; // 요청을 쓰는 중에 페이지가 바뀌면
  let onTheme: (() => Promise<unknown>) | null = null; // 요청을 쓰는 중에 테마를 바꾸면
  let watch: (() => void) | null = null; // 요청을 쓰는 동안 페이지 클릭을 다른 요소 고르기로 받는다
  let pins: Pin[] = []; // 이 화면에서 붙인 첨부 중 작성창에 남아 있는 것
  const guard = document.createElement("div");
  guard.setAttribute("popover", "manual");
  guard.setAttribute("aria-hidden", "true");
  guard.style.cssText = "position:fixed;inset:0 auto auto 0;width:0;height:0;margin:0;padding:0;border:0;overflow:hidden;pointer-events:none";
  root.appendChild(guard);
  const keys = globalThis as unknown as { addEventListener(t: "keydown", f: (e: KeyPress) => void, c: boolean): void; removeEventListener(t: "keydown", f: (e: KeyPress) => void, c: boolean): void };
  const pickOff = () => {
    if (!picking) return;
    picking = false;
    pickRun++;
    keys.removeEventListener("keydown", onPickKey, true);
    guard.hidePopover?.();
    on(pickBtn, false);
    pickBtn.setAttribute("data-tip", "요소 선택");
    // 요청을 쓰는 중이면 페이지 클릭을 막는 것은 입력칸이 닫힐 때까지 둔다.
    if (scriptable && !noting) void view.executeJavaScript(PICK_CANCEL_JS).catch(() => {});
  };
  const endPick = () => {
    pickOff();
    if (picked) resident.hooks?.focusComposer();
  };
  function onPickKey(e: KeyPress) {
    // 요청을 쓰는 중의 Esc 는 입력칸이 그 요소만 취소하고, 한글 조합 중의 Esc 는 조합을 끝내는 키다.
    if (e.key !== "Escape" || noting || e.isComposing) return;
    e.preventDefault();
    endPick();
  }
  const pickNext = () => {
    const run = ++pickRun;
    view.executeJavaScript(pickJs(false)).then(
      (detail) => run === pickRun && (typeof detail === "string" ? take(detail) : endPick()),
      () => run === pickRun && pickOff(),
    );
  };
  /** 디자인 시스템이 아닌 것이나 어긋난 것을 모두 적은 목록을 첨부 하나로 붙인다. 페이지에 핀은 붙이지 않는다. */
  const takeAll = (detail: string, said = "한 첨부로 붙였습니다", use = detail.includes(RAW_ALL) ? "raw-all" : "off-all", direct = false) => {
    // 쓰던 글이 있으면 함께 보내지지 않게 붙이기만 한다.
    const send = direct && !resident.hooks?.hasDraft();
    const raw = detail.includes(RAW_ALL);
    const item = resident.hooks?.onPick(detail, raw ? `아래 요소를 ${SYSTEM_NAME} 컴포넌트로 바꿔 주세요. ${SYSTEM_NAME} 로 바꾸면 안 되는 것은 까닭과 함께 남겨 주세요` : "아래 어긋난 것을 고쳐 주세요. 일부러 그렇게 둔 것은 까닭과 함께 남겨 주세요", { send });
    if (item) picked++;
    reportUse("ab-browser", use);
    toast(item ? (send ? "고쳐 달라고 보냈습니다" : `${said}. Enter 로 보내세요`) : "넣을 채팅 입력창이 없습니다", 3000);
    if (picking) pickNext();
    return !!item;
  };
  let auditing = false;
  auditBtn.addEventListener("click", () => {
    setMenu(false);
    if (auditing) return;
    auditing = true;
    toast("여러 폭에서 찾는 중입니다. 5초쯤 걸립니다", 20_000);
    view.executeJavaScript(`${LOCAL_RE}.test(location.hostname) ? ${AUDIT_JS}.then((found) => [location.href, found]) : null`).then((got) => {
      if (!got) return toast("개발 서버(localhost) 화면에서만 찾습니다", 3000);
      const [href, found] = got as [string, string];
      const { count, seen, text } = auditList(found);
      if (!count) return toast(seen > 1 ? `${seen - 1}가지 폭에서 어긋난 것을 찾지 못했습니다` : "지금 화면에서는 찾지 못했습니다. 이 페이지는 다른 폭으로 따로 열리지 않습니다", 4000);
      takeAll(`[브라우저 요소] ${href}\nelement: ${ODD_ALL} ${count}개\n${text}`, `어긋난 것 ${count}개를 한 첨부로 붙였습니다`, "audit");
    }).catch(() => toast("찾는 중에 페이지가 바뀌어 그만두었습니다")).finally(() => (auditing = false));
  });
  // 방금 누른 요소로 입력칸을 연다. 이미 첨부한 요소면 그 첨부를 이어서 고친다.
  const take = (detail: string) => {
    if (isAll(detail)) return void takeAll(detail);
    const run = ++asks;
    void view.executeJavaScript(TAKE_JS).catch(() => ["", ""]).then((taken) => {
      if (run !== asks) return;
      const [id, ready] = taken as [string, string];
      const old = pins.find((pin) => pin.id === id);
      askNote(old?.detail ?? detail, old ? { note: plainNote(old.note), redo: old.redo, old } : ready ? { note: ready, ready: true } : undefined);
      if (ready && ready !== RAW_NOTE) reportUse("ab-browser", "pick-off");
    });
  };
  // 고른 요소를 인용처럼 보여 주고 요청을 받은 뒤 함께 첨부한다.
  const askNote = (chosen: string, again?: { note: string; ready?: boolean; attached?(): void; redo?: TuneRedo; old?: Pin }) => {
    // 열려 있던 입력칸을 먼저 닫는다. 나중에 닫으면 그 취소가 새로 시작한 조절을 지운다. 쓰는 동안은 고르기를 멈춘다.
    closeNoteBox();
    noting = true;
    pickRun++;
    const run = ++asks;
    const js = (code: string) => view.executeJavaScript(code);
    // 조절하기 전 모습을 찍어 둔다. 앞에서 정한 값을 다시 거는 경우에는 걸기 전에 찍고, 첨부를 고치는 중이면 처음 찍은 것을 쓴다.
    const shot = js(PICK_CANCEL_JS).then(() => again?.old?.before ?? shoot(shotPage, "__abPicked")).catch(() => null);
    void (again?.redo && !again.old ? shot : Promise.resolve(null)).then(() => startTune(js, again?.redo, again?.old?.id)).then(async (state) => {
      if (run !== asks) return;
      // 판이 위에 뜨면 늦게 온 옵션 줄이 아래 단추를 밀어 잘못 누르게 한다. 처음 보는 컴포넌트는 옵션을 읽을 때까지(0.4초쯤) 기다렸다 띄운다.
      const optionsOf = (names: string[]) => calls.componentOptions(workspaceId, names);
      const early = state?.low && state.comps.length ? { names: state.comps.join(), options: optionsOf(state.comps) } : null;
      if (early) await Promise.race([early.options.catch(() => null), new Promise((done) => setTimeout(done, 700))]);
      if (run !== asks) return;
      let detail = chosen;
      // 입력칸을 연 채 테마를 바꾸면 그 뒤에 정한 색은 바뀐 테마의 것이다.
const retheme = () => js(THEME_JS).then((theme) => run === asks && themeOf(detail) && theme && (detail = detail.replace(/^theme: .*$/m, `theme: ${theme}`)));
      // 페이지가 테마 표시를 늦게 바꾸기도 한다.
      onTheme = () => retheme().then(() => void setTimeout(() => void retheme().catch(() => {}), 400));
      let tune: Tune | undefined;
      let matching: object | null = null;
      const { label, url } = pickSummary(detail);
      const next = () => {
        noting = false;
        onLost = watch = onTheme = null;
        lift = 0;
        place();
        if (picking) pickNext();
        else void js(PICK_CANCEL_JS).catch(() => {});
      };
      const cancel = () => {
        void js(tuneCancelJs).catch(() => {});
        next();
      };
      const attach = (text: string, send = false) => {
        const line = tune?.line() ?? "";
        const note = [text, line].filter(Boolean).join("\n");
        const full = line ? detail.replace("\n", `\n${TUNE_NOTE}\n`) : detail;
        // 바꿔 붙이는 첨부가 사라진 것을 보낸 것으로 보지 않게, 바꾸기 전에 목록에서 뺀다.
        const old = pins.find((pin) => pin.id === again?.old?.id);
        const others = pins;
        pins = pins.filter((pin) => pin !== old);
        const item = resident.hooks?.onPick(full, note, { old, send, tuned: text ? Object.keys(tune?.redo().props ?? {}).length : 0 });
        if (!item?.swapped) pins = others;
        if (item) {
          picked++;
          const pin: Pin = { id: item.id, agent: null, n: item.n, note, detail, path: "", want: tune?.wants(), redo: tune?.redo() };
          void shot.then((before) => (pin.before = before));
          pins.push(pin);
          void js(tuneCommitJs(item.id, item.swapped, tune?.redo().props ?? {})).catch(() => {});
          void js(pinJs(item.id, item.n)).then((path) => (pin.path = String(path)), () => {});
          if (item.swapped) void js(pinsJs(pins.map((p) => p.id))).catch(() => {});
          if (text && !(again?.ready && text === again.note)) lastAsk = { text: plainAsk(text), at: Date.now() };
          if (item.n > 1) reportUse("ab-browser", "pick-more");
          if (item.swapped) reportUse("ab-browser", "pick-edit");
          if (send) reportUse("ab-browser", "pick-send");
          if (line) reportUse("ab-browser", "tune");
          tune?.kept();
          if (!send) toast(item.swapped ? `${item.n}번을 고쳐 다시 첨부했습니다` : picking ? `${item.n}번으로 첨부했습니다. 이어서 고르거나 Enter 로 보내세요` : "채팅 입력창에 첨부했습니다");
          again?.attached?.();
          return next();
        }
        cancel();
        const copy = note ? `요청: ${note}\n\n${full}` : full;
        navigator?.clipboard?.writeText(copy).then(() => toast("작성창이 없어 클립보드에 복사했습니다"), () => toast("넣을 채팅 입력창이 없습니다"));
      };
      // 입력칸이 덮지 않은 쪽으로 요소를 옮긴다. 페이지가 더 굴러가지 않으면 남은 만큼 화면을 민다.
      const room = (box: { top: number; bottom: number }) => {
        if (!tune) return;
        const all = stage.getBoundingClientRect();
        const tall = frame.getBoundingClientRect().height || 1;
        const [from, to] = state?.low ? [box.bottom - all.top, tall] : [0, box.top - all.top];
        // 고치기 전 모습을 찍는 중에 굴리면 어긋난 자리가 찍힌다.
        void shot.then(() => (run === asks ? js(tuneRoomJs(from / tall, to / tall)) : 0)).then((left) => {
          const next = Math.round(Number(left) * tall);
          if (run !== asks || !noting || lift === next) return;
          lift = next;
          place();
        }, () => {});
      };
      /** 페이지에서 다른 곳을 누르게 하는 동안 「다른 요소로 옮기기」 를 멈춘다. 이미 멈춰 있으면 그만두고 null. */
      const borrow = () => {
        const was = matching;
        matching = was ? null : {};
        if (was) watch?.();
        return matching;
      };
      if (state)
        tune = createTune(js, state, () =>
          void js(PICKED_JS).then((moved) => {
            if (typeof moved !== "string") return;
            detail = moved;
            box.cite(pickSummary(moved).label);
            box.fit();
          }, () => {}),
          () => void js(OUTER_JS).then(move, () => {}),
          !!again?.old,
          (names) => (early?.names === names.join() ? early.options : optionsOf(names)),
          // 맞출 기준을 고르는 동안에는 누른 요소로 옮겨 가지 않는다. 다시 부르면 그만둔다.
          () => {
            const mine = borrow();
            if (!mine) return Promise.resolve(null);
            return js(pickJs(true)).then(async (found) => {
              if (matching !== mine) return null;
              const seen = typeof found === "string" ? await calmly(shotPage, "__abNext", () => js(tuneLikeJs)).catch(() => null) : null;
              if (matching !== mine) return null;
              matching = null;
              watch?.();
              if (typeof found !== "string") return null;
              const line = (key: string) => found.split("\n").find((l) => l.startsWith(`${key}: `))?.slice(key.length + 2) ?? "";
              const text = line("text");
              return { seen: seen as TuneOther["seen"], label: text ? `「${text.length > 14 ? `${text.slice(0, 14)}…` : text}」` : pickSummary(found).label.split(" · ")[0], selector: line("selector") };
            }, () => null);
          },
          again?.redo?.like,
          () => calls.pageIcons(workspaceId),
          (code) => {
            const mine = borrow();
            if (!mine || !code) return Promise.resolve(null);
            const back = (next: unknown) => {
              if (matching !== mine) return null;
              matching = null;
              watch?.();
              return next || null;
            };
            return js(code).then(back, () => back(null));
          },
        );
      const box = showNoteBox(stage, again?.old ? `${again.old.n}번 고치기 · ${label}` : label, url, NOTE_COLORS, attach, cancel, { looks: true, note: again?.note, last: !again && lastAsk && Date.now() - lastAsk.at < ASK_AGAIN_MS ? lastAsk.text : undefined, tune, top: state?.low, send: resident.hooks?.hasDraft(again?.old?.id) ? "모두 보내기" : "보내기", fit: room });
      onLost = () => tune?.lost();
      // 다른 요소로 옮긴다. 쓰던 것은 첨부하고, 손대지 않았으면 그냥 옮긴다.
      const move = (other: unknown) => {
        if (run !== asks || !noting || typeof other !== "string") return;
        // 미리 채운 요청은 그대로 보낼 수 있는 것이라, 점선을 이어서 누르면 하나씩 첨부된다.
        if (box.touched() || tune?.touched() || (again?.ready && !isAll(other))) box.finish();
        else closeNoteBox();
        take(other);
      };
      // 쓰는 동안 페이지에서 다른 요소를 눌렀을 때. 페이지에서 누른 Esc 면 null.
      watch = () => void js(pickJs(true)).then((other) => (other === DRAG ? void (run === asks && noting && tune?.drag()) : other === null && run === asks && noting ? closeNoteBox() : move(other)), () => {});
      watch();
    });
  };
  onNewDocument = () => {
    onLost?.();
    pickOff();
  };
  resident.stopPick = pickOff;
  resident.showTuned = (on) => {
    if (scriptable && (noting || pins.length)) void view.executeJavaScript(tunePeekJs(!on)).catch(() => {});
    // 보이지 않는 동안에는 에이전트의 클릭이 페이지에 그대로 가야 한다.
    if (on) watch?.();
    else if (scriptable && noting) void view.executeJavaScript(PICK_CANCEL_JS).catch(() => {});
  };
  // 작성창에서 요소 칩을 지우는 단추(ko·en 이름, i18n removeGithub)를 누른 때. 보낸 것과 지운 것을 가린다.
  let removedAt = 0;
  let checkedAt = 1; // 마지막으로 첨부를 맞춰 본 때
  const onRemove = (e: { target: { closest?(selector: string): unknown } | null }) => {
    if (e.target?.closest?.('[aria-label^="브라우저 요소 "][aria-label$=" 제거"], [aria-label^="Remove 브라우저 요소 "]')) removedAt = Date.now();
  };
  const clicks = globalThis as unknown as Record<"addEventListener" | "removeEventListener", (t: "click", f: typeof onRemove, c: boolean) => void>;
  clicks.addEventListener("click", onRemove, true);
  // 작성창에 남은 첨부에 맞춰 핀을 지운다. 핀마다 그 첨부가 든 작성창의 세션을 적어 두어, 다른 세션 작성창으로 옮겨 간 것과 보낸 것을 가린다.
  resident.keepPins = (ids, agents) => {
    if (!pins.length) return;
    const removed = removedAt >= checkedAt;
    checkedAt = Date.now();
    // 상위 세션처럼 다른 워크스페이스의 작성창일 수도 있어, 처음 한 번만 모든 세션에서 찾는다.
    for (const pin of pins) pin.agent ??= agents.find((agent) => calls.attachmentIds(agent).includes(pin.id)) ?? null;
    const attached = new Set([...ids, ...[...new Set(pins.map((pin) => pin.agent))].flatMap((agent) => (agent ? calls.attachmentIds(agent) : []))]);
    const gone = pins.filter((pin) => !attached.has(pin.id));
    if (!gone.length) return;
    pins = pins.filter((pin) => !gone.includes(pin));
    if (scriptable) void view.executeJavaScript(`${pinsJs(pins.map((p) => p.id))}; ${tuneKeepJs(pins.map((p) => p.id))}`).catch(() => {});
    if (!pins.length && !noting) pickOff();
    // 한 세션의 첨부가 한꺼번에 비면 보낸 것이다. 칩을 지웠거나 세션이 보관됐으면 아니다.
    for (const agent of removed ? [] : new Set(gone.map((pin) => pin.agent)))
      if (agent && agents.includes(agent) && !pins.some((pin) => pin.agent === agent)) review.sent(agent, gone.filter((pin) => pin.agent === agent));
  };
  const shotPage = { run: (code: string) => view.executeJavaScript(code), capture: (rect: { x: number; y: number; width: number; height: number }) => view.capturePage(rect), leave: () => view.sendInputEvent({ type: "mouseLeave", x: 0, y: 0 }) };
  let covering = 0;
  /** 겹친 동안에는 화면을 그릴 때마다 요소 자리를 다시 읽어, 페이지를 굴려도 따라간다. */
  const cover = (before: Before | null, run = ++covering, first = true): void => {
    if (!before) return void (coverEl.style.display = "none");
    void view.executeJavaScript(whereJs("__abReview")).then((r) => {
      const el = r as { x: number; y: number } | null;
      if (run !== covering) return;
      if (!el) return void (coverEl.style.display = "none");
      const s = stage.getBoundingClientRect();
      const f = frame.getBoundingClientRect();
      const scale = f.width / (frame.offsetWidth || f.width);
      if (first) coverEl.style.cssText = `display:block;width:${before.width * scale}px;height:${before.height * scale}px;background-image:url(${before.src})`;
      coverEl.style.setProperty("left", `${f.left - s.left + (el.x + before.dx) * scale}px`);
      coverEl.style.setProperty("top", `${f.top - s.top + (el.y + before.dy) * scale}px`);
      requestAnimationFrame(() => run === covering && cover(before, run, false));
    }, () => {});
  };
  const review = createReview({
    shoot: (before) => shoot(shotPage, "__abReview", before),
    cover: (before) => cover(before),
    bar: $("review"),
    run: (code) => (scriptable ? view.executeJavaScript(code) : Promise.reject(new Error("not ready"))),
    go,
    ask: (detail, note, attached, redo) => askNote(detail, { note, attached, redo }),
    toast,
  });
  resident.running = review.running;
  let shownPreset: string | null = null; // 새로 어긋난 것을 보이려고 폭을 바꾸기 전의 뷰포트
  const fresh = createFresh({
    bar: $("fresh"),
    run: (code) => (scriptable ? view.executeJavaScript(code) : Promise.reject(new Error("not ready"))),
    edited: (since, url) => calls.screenEdited(workspaceId, since, url),
    attach: (url, count, text) => takeAll(`[브라우저 요소] ${url}\nelement: ${ODD_ALL} ${count}개\n${text}`, `새로 어긋난 것 ${count}개를 한 첨부로 붙였습니다`, "fresh", true),
    width(px) {
      const next = px ? `${px}x${px === 390 ? 844 : 900}` : shownPreset;
      if (next === null || next === preset) return;
      shownPreset = px ? (shownPreset ?? preset) : null;
      preset = next;
      markPreset();
      place();
    },
  });
  resident.busy = fresh.busy;
  const looks = createLooks({
    bar: $("looks"),
    run: (code) => (scriptable ? view.executeJavaScript(code) : Promise.reject(new Error("not ready"))),
    url: () => (scriptable ? view.getURL() : ""), // 준비되기 전에 부르면 웹뷰가 예외를 던져 탭을 만들다 만다
    go,
    toast,
    answer: (id, index, note) => calls.pickLook(workspaceId, id, index, note),
  });
  resident.setLook = looks.set;
  looks.set(pageLooks.get(workspaceId) ?? null);
  onLoaded = () => (review.loaded(), fresh.loaded(), looks.loaded());
  onMoved = () => (looks.loaded(), fresh.loaded());
  pickBtn.addEventListener("click", () => {
    if (picking) return endPick();
    if (shade) endCapture();
    picking = true;
    picked = 0;
    on(pickBtn, true);
    pickBtn.setAttribute("data-tip", "요소 선택 끝내기 (Esc)");
    guard.showPopover?.();
    keys.addEventListener("keydown", onPickKey, true);
    pickNext();
  });

  /*
   * 영역 캡처: 탭 위에 덮개를 깔고 드래그한 사각형을 webview 화면 좌표로 바꿔 webview.capturePage 로 캡처한다.
   * CDP Page.captureScreenshot 의 clip 은 캡처하는 동안 화면을 한 프레임 밀어 깜빡이므로 쓰지 않는다.
   * 뷰포트 프리셋으로 줄여 보이는 중이면 frame 의 배율만큼 되돌려 계산한다. 그 뒤 요소 선택처럼 요청을 받아 함께 첨부한다.
   */
  let shade: El | null = null;
  const endCapture = () => {
    shade?.remove();
    shade = null;
    on(captureBtn, false);
    captureBtn.setAttribute("data-tip", "영역 캡처");
  };
  captureBtn.addEventListener("click", () => {
    if (shade) return endCapture();
    pickOff();
    on(captureBtn, true);
    captureBtn.setAttribute("data-tip", "영역 캡처 취소 (Esc)");
    const layer = document.createElement("div");
    shade = layer;
    layer.setAttribute("tabindex", "-1");
    layer.style.cssText = "position:absolute;inset:0;z-index:20;cursor:crosshair;background:rgba(0,0,0,.12);outline:none";
    layer.innerHTML =
      '<div data-k="sel" style="display:none"></div>' +
      '<div data-k="hint" style="position:absolute;left:50%;top:12px;transform:translateX(-50%);padding:4px 10px;border-radius:6px;background:rgba(24,24,27,.9);color:#fff;font:12px/1.4 -apple-system,sans-serif;pointer-events:none">캡처할 영역을 드래그하세요 · Esc 취소</div>';
    const sel = layer.querySelector('[data-k="sel"]');
    const hint = layer.querySelector('[data-k="hint"]');
    stage.appendChild(layer);
    layer.focus();
    let start: { x: number; y: number } | null = null;
    let box = { x: 0, y: 0, w: 0, h: 0 };
    const at = (e: Pointer) => {
      const r = stage.getBoundingClientRect();
      return { x: Math.min(Math.max(e.clientX - r.left, 0), r.width), y: Math.min(Math.max(e.clientY - r.top, 0), r.height) };
    };
    layer.addEventListener("keydown", (e) => e.key === "Escape" && endCapture());
    layer.addEventListener("pointerdown", (ev) => {
      const e = ev as unknown as Pointer;
      start = at(e);
      box = { x: start.x, y: start.y, w: 0, h: 0 };
      hint.style.display = "none";
      layer.setPointerCapture?.(e.pointerId);
    });
    layer.addEventListener("pointermove", (ev) => {
      if (!start) return;
      const p = at(ev as unknown as Pointer);
      box = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      layer.style.setProperty("background", "transparent");
      sel.style.cssText = `position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;border:1.5px solid var(--ab-accent);background:rgba(59,130,246,.08);box-shadow:0 0 0 9999px rgba(0,0,0,.25)`;
    });
    layer.addEventListener("pointerup", () => {
      if (!start) return;
      start = null;
      if (box.w < 4 || box.h < 4) return void (hint.style.display = "block");
      // stage 좌표를 페이지 CSS 좌표로: frame(배율 적용된 webview 상자)의 화면 위치와 배율을 되돌린다.
      const s = stage.getBoundingClientRect();
      const f = frame.getBoundingClientRect();
      const scale = f.width / (frame.offsetWidth || f.width);
      const raw = { x: (box.x + s.left - f.left) / scale, y: (box.y + s.top - f.top) / scale, width: box.w / scale, height: box.h / scale };
      // 줄여 보이는 프리셋에서는 webview 둘레에 여백이 있으므로 webview 안으로 잘라 낸다(밖을 넣으면 캡처가 어긋나거나 실패한다).
      const W = frame.offsetWidth || f.width / scale;
      const H = frame.offsetHeight || f.height / scale;
      const x0 = Math.max(0, raw.x), y0 = Math.max(0, raw.y);
      const clip = { x: x0, y: y0, width: Math.min(W, raw.x + raw.width) - x0, height: Math.min(H, raw.y + raw.height) - y0 };
      if (clip.width < 4 || clip.height < 4) return void (hint.style.display = "block");
      endCapture();
      const hooks = resident.hooks;
      if (!hooks) return;
      const url = view.getURL();
      const pageUrl = url.startsWith(blankBase) ? "" : url;
      const rect = { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(clip.width), height: Math.round(clip.height) };
      view
        .capturePage(rect)
        .then((img) => {
          if (img.isEmpty()) throw new Error("빈 화면입니다");
          // 레티나는 2배로 찍힌다. Claude 가 긴 변 1568px 로 줄여 읽으므로 그보다 크면 미리 줄여 첨부를 가볍게 한다.
          const { width, height } = img.getSize();
          const k = MAX_IMAGE_EDGE / Math.max(width, height);
          const out = k < 1 ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: "best" }) : img;
          return out.toDataURL().replace(/^data:image\/png;base64,/, "");
        })
        .then(
        (png) => {
          const size = `${Math.round(clip.width)}×${Math.round(clip.height)}`;
          showNoteBox(
            stage,
            `캡처 ${size}`,
            pageUrl,
            NOTE_COLORS,
            (note) => void hooks.onCapture(png, note, pageUrl, size).then((ok) => toast(ok ? "캡처를 채팅 입력창에 첨부했습니다" : "넣을 채팅 입력창이 없습니다")),
            undefined,
            { image: `data:image/png;base64,${png}`, placeholder: "이 화면에 대해 요청할 내용" },
          );
        },
        (e: unknown) => toast("캡처: " + (e instanceof Error ? e.message : String(e))),
      );
    });
  });

  const schemes = ["no-preference", "light", "dark"] as const;
  const schemeLabel = { "no-preference": "기본", light: "라이트", dark: "다크" };
  // 저장된 테마로 시작한다. 웹뷰를 새로 만들 때(Paseo·플러그인 새로고침, 프로필 변경) 첫 페이지 전에 다시 건다.
  // 값은 데몬이 갖는다. 단추는 데몬에 바꿔 달라고 하고, 데몬이 모든 앱에 알리면 각자 자기 webview 에 건다.
  let scheme = saved.scheme ?? 0;
  // 누를 때마다 라이트와 다크가 바뀐다. 시스템과 같은 쪽은 「기본」이라, 세 가지를 차례로 돌면 한 번은 화면이 그대로였다.
  const otherScheme = () => {
    const system = matchMedia("(prefers-color-scheme: dark)").matches ? 2 : 1;
    return (scheme || system) === system ? 3 - system : 0;
  };
  const showScheme = () => {
    schemeBtn.innerHTML = icon((["schemeAuto", "light", "dark"] as const)[scheme]);
    schemeBtn.setAttribute("data-tip", `테마: ${schemeLabel[schemes[scheme]]} (누르면 라이트·다크 바꾸기)`);
    on(schemeBtn, scheme !== 0);
  };
  showScheme();
  const schemeError = (e: unknown) => toast("테마: " + (e instanceof Error ? e.message : String(e)), 5000);
  const applyScheme = (next: number) => {
    scheme = next;
    save({ scheme });
    showScheme();
    const value = schemes[next];
    // 빈 페이지가 뜨기 전이면 뜬 뒤 onViewReady 가 건다.
    if (!remote && !scriptable) return Promise.resolve();
    return (remote ? (cdp ?? Promise.reject(new Error("탭이 아직 연결되지 않았습니다"))).then((c) => c.setMedia(next ? value : "")) : calls.setMedia(workspaceId, value, ready ? undefined : page)).then(() => onTheme?.()).catch(schemeError);
  };
  /*
   * 움직임 녹화: 사용자가 페이지를 만지는 동안 데몬이 바뀐 장면을 모으고 페이지가 누름·레이아웃 시프트를 적는다. 끝내면 볼 만한 장면을
   * 한 장으로 이어 붙여 요청과 함께 첨부한다. 막대는 webview 밖에 있어 찍히지 않는다. 다른 기기의 webview 는 데몬이 찍을 수 없어 단추를 감춘다.
   */
  const RECORD_MS = 10_000;
  let recording: { began: number; timer: ReturnType<typeof setInterval>; from: Webview } | null = null;
  let starting = false;
  if (remote) motionBtn.style.display = "none";
  const recordOff = () => {
    starting = false;
    if (recording) clearInterval(recording.timer);
    recording = null;
    on(motionBtn, false);
    rec.classList.remove("on");
  };
  const fail = (e: unknown) => toast("움직임 녹화: " + (e instanceof Error ? e.message : String(e)), 5000);
  const endRecording = async () => {
    if (!recording) return;
    const { began, from } = recording;
    recordOff();
    toast("장면을 고르는 중…", 10_000);
    const [frames, entries] = await Promise.all([calls.recordMotion(workspaceId, "stop"), from.executeJavaScript(MOTION_END_JS).catch(() => [])]);
    const motion = await composeMotion(frames, entries as Parameters<typeof composeMotion>[1], began);
    if (!motion) return toast("녹화하는 동안 화면이 바뀌지 않았습니다", 4000);
    toastEl.style.display = "none";
    const url = from.getURL();
    const pageUrl = url.startsWith(blankBase) ? "" : url;
    const size = `움직임 ${motion.seconds.toFixed(1)}초 · 장면 ${motion.scenes}개${motion.shifts ? ` · 레이아웃 시프트 ${motion.shifts}번` : ""}`;
    showNoteBox(
      stage,
      size,
      pageUrl,
      NOTE_COLORS,
      (note) => {
        reportUse("ab-browser", "motion");
        void resident.hooks?.onCapture(motion.png, note, pageUrl, size, motion.log).then((ok) => toast(ok ? "움직임을 채팅 입력창에 첨부했습니다" : "넣을 채팅 입력창이 없습니다"));
      },
      undefined,
      { image: `data:image/png;base64,${motion.png}`, placeholder: "이 움직임에 대해 요청할 내용" },
    );
  };
  motionBtn.addEventListener("click", () => {
    if (recording) return void endRecording().catch(fail);
    if (!scriptable || starting) return;
    pickOff();
    endCapture();
    closeNoteBox();
    const from = view;
    starting = true;
    on(motionBtn, true);
    calls.recordMotion(workspaceId, "start").then(
      async () => {
        await from.executeJavaScript(MOTION_JS).catch(() => {});
        const began = Date.now();
        const left = () => {
          const s = Math.floor((Date.now() - began) / 1000);
          recText.textContent = `녹화 중 ${s}/${RECORD_MS / 1000}초${stage.clientWidth > 460 ? " · 문제가 보이게 페이지를 움직여 보세요" : ""}`;
          if (Date.now() - began >= RECORD_MS) void endRecording().catch(fail);
        };
        recording = { began, timer: setInterval(left, 250), from };
        starting = false;
        left();
        rec.classList.add("on");
      },
      (e) => (recordOff(), fail(e)),
    );
  });
  recEnd.addEventListener("click", () => void endRecording().catch(fail));
  recCancel.addEventListener("click", () => {
    if (!recording) return;
    void recording.from.executeJavaScript(MOTION_END_JS).catch(() => {});
    recordOff();
    void calls.recordMotion(workspaceId, "stop").catch(() => {});
  });
  // 모바일·태블릿 프리셋은 UA 와 터치도 흉내 낸다. 점검하느라 잠깐 바꾼 폭(fresh.width)은 preset 만 바꾸고 이 값은 두어 페이지를 흔들지 않는다.
  let device = deviceOf(preset);
  const applyDevice = (next: Device, tell = false): Promise<unknown> => {
    device = next;
    if (!remote && !scriptable) return Promise.resolve();
    // 쓰던 화면 상태를 잃지 않게 새로고침은 사용자에게 맡긴다.
    return (remote ? (cdp ?? Promise.reject(new Error("탭이 아직 연결되지 않았습니다"))).then((c) => c.setDevice(next)) : calls.setDevice(workspaceId, next, ready ? undefined : page)).then(
      () => tell && ready && toast(`${{ phone: "모바일", tablet: "태블릿", none: "데스크톱" }[next]} UA·터치 설정으로 바꿨습니다. 새로고침하면 페이지에 모두 적용됩니다`, 4000),
      (e: unknown) => toast("기기 흉내: " + (e instanceof Error ? e.message : String(e)), 5000),
    );
  };
  schemeBtn.addEventListener("click", () => void calls.setView(workspaceId, { scheme: otherScheme() }).catch(schemeError));
  // webview 를 새로 만들면 테마·기기 흉내가 풀리므로 다시 건다.
  // 다른 기기에서는 첫 주소로 넘어가면 CDP 대상을 찾을 수 없어, 기본 테마여도 연결이 끝나기를 기다린다.
  onViewReady = () => Promise.all([scheme !== 0 ? applyScheme(scheme) : (cdp ?? Promise.resolve()).catch(() => {}), device !== "none" && applyDevice(device)]);

  let dtFrame: El | null = null;
  const toggleDevtools = () => {
    // 탭 안 개발자도구는 데몬 맥의 디버깅 포트를 쓴다. 다른 기기에서는 앱의 개발자도구 창을 연다.
    if (remote) return void window?.paseoDesktop?.browser?.openDevTools?.(browserId).catch(() => toast("개발자도구를 열지 못했습니다"));
    const open = dt.style.display === "none";
    if (!open || dtFrame) {
      dt.style.display = open ? "block" : "none";
      save({ devtools: open });
      return on(dtBtn, open);
    }
    resident.hooks?.devtoolsUrl().then(
      (src) => {
        dtFrame = document.createElement("iframe");
        dtFrame.title = "개발자도구";
        dtFrame.style.cssText = "width:100%;height:100%;border:0;display:block;background:#fff";
        dtFrame.setAttribute("src", src);
        dt.appendChild(dtFrame);
        dt.style.display = "block";
        save({ devtools: true });
        on(dtBtn, true);
      },
      (e: unknown) => toast("개발자도구: " + (e instanceof Error ? e.message : String(e))),
    );
  };
  dtBtn.addEventListener("click", toggleDevtools);

  // 개발자도구는 서버 요청이 필요해 패널이 처음 붙을 때(hooks 가 생길 때) 되살린다.
  let restored = false;
  resident.restore = () => {
    if (restored || remote || !resident.hooks) return;
    restored = true;
    // 개발자도구는 webview 의 CDP 대상이 서버에 잡힌 뒤라야 열려, 첫 문서를 띄운 뒤에 연다.
    if (saved.devtools) setTimeout(() => dt.style.display === "none" && toggleDevtools(), 1500);
  };

  residents.set(workspaceId, resident);
  return resident;
}

/**
 * 패널(host)이 붙어 있는 동안 상주 화면을 패널 자리에 겹쳐 그린다. 패널이 숨으면(크기 0) 다시 숨긴다.
 * 패널은 레이아웃이 바뀌면 크기 변화 없이도 자리가 옮겨져 프레임마다 자리를 맞춘다. 다만 매 프레임 getBoundingClientRect 가
 * 스타일 재계산을 부르므로, 자리가 1초(60프레임) 그대로면 멈췄다가 크기·스타일·DOM 변화나 창 크기 변화가 오면 다시 돈다.
 */
export function presentResident(resident: Resident, host: unknown, hooks: PanelHooks): () => void {
  resident.hooks = hooks;
  resident.setColors(hooks.colors);
  resident.restore();
  const anchor = host as El;
  const { surface, root } = resident;
  let last = "";
  let frame = 0;
  let still = 0;
  let sleeping = false;
  const park = () => {
    resident.stopPick();
    // 보이지 않는 동안 에이전트가 이 화면을 찍거나 읽을 수 있어, 미리 바꾼 모습을 걷어 둔다.
    resident.showTuned(false);
    surface.style.cssText = parked(resident.pos);
    surface.setAttribute("inert", "");
  };
  // 브라우저 화면은 앱 뿌리 위에 겹쳐 있어, 좁은 창의 아래 시트·왼쪽 서랍처럼 앱 뿌리 안에서 뜨는 것까지 가린다.
  // 패널 가운데에 앱의 다른 것이 올라와 있으면 비켜 준다. 앱 뿌리 밖(body)에 뜨는 메뉴·모달은 원래 위에 보인다.
  let app: El = anchor;
  while (app.parentElement && app.parentElement !== document.body) app = app.parentElement;
  const covered = (r: { left: number; top: number; width: number; height: number }) => {
    const top = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2).find((el) => app.contains(el));
    return !!top && !top.contains(anchor) && !anchor.contains(top);
  };
  const tick = () => {
    const r = anchor.getBoundingClientRect();
    const visible = r.width > 0 && r.height > 0 && !covered(r);
    const next = visible ? `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` : "parked";
    if (next !== last) {
      const hidden = last === "" || last === "parked";
      last = next;
      if (visible) {
        if (hidden) resident.showTuned(true);
        resident.pos = next;
        surface.style.cssText = `${next};overflow:hidden`;
        surface.removeAttribute("inert");
        root.style.setProperty("width", `${r.width}px`);
        root.style.setProperty("height", `${r.height}px`);
      } else park();
      still = 0;
    } else if (++still > 60) return void (sleeping = true);
    frame = requestAnimationFrame(tick);
  };
  const wake = () => {
    still = 0;
    if (!sleeping) return;
    sleeping = false;
    frame = requestAnimationFrame(tick);
  };
  const ro = new ResizeObserver(wake);
  for (let n: El | null = anchor; n; n = n.parentElement) ro.observe(n);
  // 레이아웃 애니메이션(react-native-web 은 style 을 바꿔 움직인다)·패널 추가·삭제로 크기 변화 없이 자리가 옮겨지는 경우.
  const mo = new MutationObserver(wake);
  mo.observe(document.body, { attributes: true, attributeFilter: ["style", "class"], childList: true, subtree: true });
  const win = globalThis as unknown as { addEventListener(t: string, f: () => void, c?: boolean): void; removeEventListener(t: string, f: () => void, c?: boolean): void };
  const events = ["resize", "transitionrun", "animationstart", "scroll"];
  for (const t of events) win.addEventListener(t, wake, true);
  tick();
  return () => {
    ro.disconnect();
    mo.disconnect();
    for (const t of events) win.removeEventListener(t, wake, true);
    cancelAnimationFrame(frame);
    // 같은 상주 화면을 다른 패널이 이미 받아 갔으면(중복 탭을 닫을 때) 숨기지 않는다.
    if (resident.hooks !== hooks) return;
    resident.hooks = null;
    park();
  };
}
