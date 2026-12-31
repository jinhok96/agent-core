/*
 * 바로 조절(네이티브 탭 전용). 고른 요소의 글자·여백·크기·색·자리를 요청 입력칸에서 바꾸면 페이지에 바로 보이고,
 * 첨부하면 바꾼 값(전 → 후)이 요청에 붙는다. 바꾼 모습은 첨부가 작성창에 남아 있는 동안만 두고, 보내거나 칩을 지우면 원래대로 되돌린다
 * (보낸 뒤에도 두면 세션이 고친 결과가 덮인 값에 가려진다).
 */

import type { ComponentOption, PageIcon } from "../shared/contracts";
import { findIcons } from "./icon-words";
import { SYSTEM, SYSTEM_PREFIX } from "../shared/design-system";
import { PATH_JS } from "../shared/page-path";
import { keys } from "./keys";
import { reportUse } from "./web";

/** 속성 이름은 CSS 그대로이고, 글은 `#text`, 아이콘은 `#icon`(바꾸기)·`#icon-before`·`#icon-after`(붙이기, 값은 [이름, 도형들] 의 JSON), 컴포넌트 옵션은 `@컴포넌트.옵션`(값은 JSON), 보이는 간격은 `~top`, 옮길 자리는 `#move`(값은 MoveTo 의 JSON), 마우스를 올렸을 때의 값은 `^color` 이다. */
export interface TuneState {
  /** 지금 계산된 값. translate 는 "x y"(px). */
  values: Record<string, string>;
  /** 색 속성의 #rrggbb. 투명이면 "". */
  hex: Record<string, string>;
  /** 간격(~top 등)을 만든 값들. 이미 바꾼 간격이면 바꾸기 전 것. */
  by: Record<string, string>;
  /** 이 요소의 margin 으로는 바뀌지 않는 간격. 없으면 "". */
  stuck: string;
  /** 바꾼 값. [속성, 전, 후, 후가 변수일 때 그 색] */
  changes: [string, string, string, string?][];
  /** 테두리를 새로 그을 때 쓸 이 페이지의 선 색 변수. 없으면 "". */
  line: string;
  /** 글자가 있는 요소인지, 간격이 먹는 요소(flex·grid)인지. */
  text: boolean;
  flow: boolean;
  /** 고른 순간 글 양옆에 남은 자리가 있었는지. 미리 보기로 달라지지 않는다. */
  roomy: boolean;
  /** 태그와 class 가 같은 요소 수(자신 포함)와 함께 바꾸는 중인지. */
  same: number;
  all: boolean;
  /** 이 상자 안에 되풀이되는 것들. 눌러 한꺼번에 고른다. */
  flock: { label: string; n: number }[];
  /** 상자 안의 것들을 한꺼번에 고른 것이면 그 상자의 선택자와 무엇인지. 아니면 null. */
  scope: { sel: string; label: string } | null;
  /** 바깥·안쪽으로 옮겨 고를 수 있는지. */
  outer: boolean;
  inner: boolean;
  /** 바꿀 수 있는 글(글 덩어리가 하나뿐일 때). 없으면 null. */
  words: string | null;
  /** 이 요소를 그린 디자인 시스템 컴포넌트의 함수 이름(안쪽부터). props 를 바꿔 볼 수 없는 페이지면 비어 있다. */
  comps: string[];
  /** 마우스를 올린 모습으로 두고 고치는 중인지. 이때 values·hex 는 올린 모습의 값이다. */
  hover: boolean;
  /** 고른 것이 아이콘(svg)인지와, 이 요소에 하나뿐인 아이콘의 lucide 이름(다른 그림이면 ""). 아이콘이 없거나 여럿이면 null. */
  svg: boolean;
  glyph: string | null;
  /** 줄지어 선 같은 종류 n 개가 모두 같은데 이것만 다른 크기. [속성, 이 요소, 나머지]. 없으면 null. */
  odd: { n: number; diff: [string, string, string][] } | null;
  /** 순서를 옮길 덩어리(글을 감싼 단추처럼 혼자 든 바깥 요소까지)가 나란한 것들 가운데 몇 번째인지. n 은 자기를 뺀 수, across 는 가로로 늘어선 것인지. */
  place: { i: number; n: number; across: boolean };
  /** 뱃지로 바꿔 볼 수 있는 글이면 off, 이미 뱃지 모양이면 on, 그 밖(단추·표 칸·긴 글)은 빈 글. */
  badge: "" | "on" | "off";
  /** 요소가 화면 아래쪽 절반에 있는지. 입력칸이 요소를 가리지 않게 위에 띄운다. */
  low: boolean;
}

export type PageColor = { name: string; hex: string };

/**
 * 페이지 안에서 도는 쪽. 층(layer) 하나가 첨부 하나의 바꾼 값이고, 다시 칠할 때마다 원래 인라인 값으로 되돌린 뒤 차례로 입힌다.
 * 고르는 중인 요소는 테두리로 짚는다.
 */
const PAGE_JS = `(window.__abTune ??= (() => {
  const layers = [], first = new Map(), ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const COLORS = ["color", "background-color", "border-top-color"], SIDES = ["top", "right", "bottom", "left"];
  const NUMS = ["font-size", "font-weight", "line-height", "gap", "width", "height", "min-width", "border-top-left-radius", ...SIDES.map((s) => "padding-" + s), ...SIDES.map((s) => "border-" + s + "-width")];
  const GAPS = SIDES.map((s) => "~" + s), WIDE = { ...Object.fromEntries(GAPS.map((k) => [k, ["margin-" + k.slice(1)]])), gap: ["row-gap", "column-gap"], "border-top-left-radius": ["top-left", "top-right", "bottom-right", "bottom-left"].map((c) => "border-" + c + "-radius"), "border-top-color": SIDES.map((s) => "border-" + s + "-color") };
  let cur = null, held = null, peek = false, ring = null, down = [], hovering = false;
  /* 컴포넌트 옵션: React 개발용 렌더러(shared/react-hook.ts)로 props 를 바꿔 다시 그린다.
   * bases 는 우리가 넘긴 props → 페이지가 준 props, bent 는 옵션을 바꿔 둔 요소 → 컴포넌트 이름들, texts 는 글 덩어리 → [페이지의 글, 우리가 쓴 글].
   * 페이지가 그사이 값을 바꾸면 지금 props·글이 우리 것이 아니게 되므로 그것을 원래 값으로 삼는다. */
  const bases = new WeakMap(), bent = new Map(), texts = new Map(), json = (v) => JSON.stringify(v ?? null), plain = (v) => ["string", "number", "boolean"].includes(typeof v);
  const nameOf = (t) => (t && typeof t !== "string" && (t.displayName || t.name || t.render?.name || t.type?.name)) || "", family = (n) => (n.replace(/^${SYSTEM_PREFIX}/, "").match(/^[A-Z][a-z0-9]*/) ?? [""])[0].toLowerCase();
  const fiber = (el) => { const k = Object.keys(el).find((k) => k.startsWith("__reactFiber$")); return k ? el[k] : null; };
  const renderer = () => [...(window.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values() ?? [])].find((r) => r.overrideProps);
  // React 는 fiber 를 두 벌 두고 번갈아 쓴다. 지금 화면에 붙은 쪽을 찾는다.
  const live = (f) => { if (!f.return) return f.stateNode?.current ?? f; if (!f.alternate) return f; for (let c = live(f.return).child; c; c = c.sibling) if (c === f || c === f.alternate) return c; return f; };
  // 감싼 쪽과 안쪽(Base UI) 컴포넌트의 이름이 같으면 바깥 것이다.
  const lift = (f) => { for (let o; (o = f._debugOwner) && "alternate" in o && nameOf(o.type) === nameOf(f.type);) f = o; return f; };
  const compOf = (el, name) => { for (let f = fiber(el)?.return; f; f = f.return) if (nameOf(f.type) === name) return live(lift(f)); return null; };
  const comps = (el) => { if (!renderer()) return []; const slots = new Set(), names = []; let last = null;
    for (let n = el.closest("[data-slot]"), i = 0; n && i < 10; n = n.parentElement?.closest("[data-slot]"), i++) slots.add(n.getAttribute("data-slot").split("-")[0]);
    for (let o = fiber(el)?._debugOwner, i = 0; o && i < 10; o = o._debugOwner ?? o.owner, i++) { const n = nameOf(o.type); if (/^${SYSTEM_PREFIX}[A-Z]/.test(n) || (n && slots.has(family(n)))) { if (!names.includes(n)) names.push(n); last = o; } else if (last) break; }
    // 묶음 부품(탭 하나)의 모양은 묶음(XxTabs.Root)이 정하므로 같은 묶음의 바깥 컴포넌트도 넣는다.
    if (last) for (let f = last.return, i = 0, fam = family(names.at(-1)); f && i < 60 && names.length < 5; f = f.return, i++) { const n = nameOf(f.type); if (n && family(n) === fam && !names.includes(n)) names.push(n); }
    return names; };
  const split = (k) => k.slice(1).split(".");
  const option = (el, k) => { const [n, p] = split(k), v = compOf(el, n)?.memoizedProps?.[p]; return plain(v) ? json(v) : "null"; };
  const textOf = (el) => { if ("value" in el && el.tagName !== "BUTTON" && el.tagName !== "LI") return null; const w = document.createTreeWalker(el, 4); let one = null; while (w.nextNode()) if (w.currentNode.nodeValue.trim()) { if (one) return null; one = w.currentNode; } return one && one.nodeValue.length <= 200 ? one : null; };
  // 다시 그리게 한 컴포넌트 수를 돌려준다. pendingProps 는 아직 그리기 전이어도 마지막에 넘긴 값이다.
  const bend = () => { const r = renderer(); if (!r) return 0; const want = new Map(); let n = 0;
    const at = (el, name) => { const f = compOf(el, name); if (f && !want.has(f)) want.set(f, {}); return f; };
    for (const [el, names] of bent) for (const name of names) at(el, name);
    bent.clear();
    if (!peek) for (const l of layers) for (const k in l.props) if (k[0] === "@") for (const el of l.els) { const [name, p] = split(k), f = at(el, name); if (!f) continue; want.get(f)[p] = JSON.parse(l.props[k]); (bent.get(el) ?? bent.set(el, new Set()).get(el)).add(name); }
    for (const [f, mine] of want) { const now = f.pendingProps ?? f.memoizedProps, base = bases.get(now) ?? now, props = Object.keys(mine).length ? { ...base, ...mine } : base;
      if (!Object.keys({ ...props, ...now }).some((k) => props[k] !== now[k])) continue;
      if (props !== base) bases.set(props, base);
      r.overrideProps(f, [], props); n++; }
    return n; };
  const write = () => { const old = new Map(texts); texts.clear();
    for (const [node, [was, put]] of old) if (node.nodeValue === put) node.nodeValue = was;
    if (peek) return;
    for (const l of layers) if ("#text" in l.props && l.node) { if (!l.node.isConnected) l.node = textOf(l.el) ?? l.node; const put = l.props["#text"]; texts.set(l.node, [texts.get(l.node)?.[0] ?? l.node.nodeValue, put]); l.node.nodeValue = put; } };
  // 페이지가 스스로 다시 그리면 바꿔 둔 옵션·글이 풀린다. React 가 그릴 때마다 화면에 나가기 전에 다시 건다.
  // 페이지가 곧바로 되돌리는 값이면 서로 되풀이하다 React 가 화면을 지운다(한 번에 이어서 50번까지, 한 바퀴에 우리 것과 페이지 것 두 번).
  // 페이지가 한 번도 쉬지 못하고 이어진 것이 12바퀴, 또는 0.5초에 80바퀴(1초에 120번 그리는 화면보다 많음)면 그 값은 포기하고, 다시 조절할 때까지 걸지 않는다.
  let since = 0, times = 0, chain = 0, quit = false;
  const again = () => { if (peek || quit || !layers.length) return; let did = 0;
    if (layers.some((l) => "#text" in l.props && l.node && (!l.node.isConnected || l.node.nodeValue !== l.props["#text"]))) { write(); did = 1; }
    if (bent.size && bend()) did = 1;
    if (glued.some((g) => !g.node.isConnected && g.el.isConnected) || !settled()) { paint(); did = 1; }
    if (!did) return; const t = performance.now(); if (t - since > 500) { since = t; times = 0; }
    if (!chain++) requestIdleCallback(() => (chain = 0));
    if (++times >= 80 || chain >= 12) quit = true; };
  const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (hook) { const on = hook.onCommitFiberRoot; hook.onCommitFiberRoot = function (...a) { const out = on?.apply(this, a); try { again(); } catch {} return out; }; }
  // props 를 바꾼 뒤 React 가 다시 그린 다음의 값을 읽는다.
  const soon = () => new Promise((done) => setTimeout(() => done(cur && read()), 0));
  const hex = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data;
    return d[3] < 8 ? "" : "#" + [d[0], d[1], d[2]].map((n) => n.toString(16).padStart(2, "0")).join(""); };
  /* 올렸을 때(^): 페이지의 :hover 규칙이 data-ab-hover 가 붙은 요소에도 먹게 바꾸고, 고른 요소와 그 바깥에 붙여 마우스 없이 올린 모습으로 둔다.
   * 층의 hot 이 올렸을 때의 값, cool 은 올리면 페이지가 스스로 바꾸는 속성이라 올린 동안 입히지 않는 평소 값이다. */
  const warm = (rules) => { for (const r of rules) { if (r.selectorText?.includes(":hover") && !r.selectorText.includes("data-ab-hover")) r.selectorText = r.selectorText.replace(/(?<!\\\\):hover/g, ":is(:hover,[data-ab-hover])"); if (r.cssRules) warm(r.cssRules); } };
  const calm = new CSSStyleSheet(); calm.replaceSync("*,*::before,*::after{transition:none!important}");
  // 바뀌는 동안의 값을 재지 않게 전환 효과를 멈추고 한다.
  const still = (job) => { document.adoptedStyleSheets = [...document.adoptedStyleSheets, calm]; const got = job(); getComputedStyle(document.documentElement).color; document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== calm); return got; };
  const mark = (el, on) => { if (on) for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) { try { warm(s.cssRules); } catch {} }
    for (const e of document.querySelectorAll("[data-ab-hover]")) e.removeAttribute("data-ab-hover"); if (on) for (let e = el; e; e = e.parentElement) e.setAttribute("data-ab-hover", ""); };
  const heat = (on) => still(() => { const keys = Object.keys(cur.props).filter((k) => !/^[@#~]/.test(k)); let was;
    if (on) { const kept = peek; peek = true; paint(); was = keys.map((k) => value(cur.el, k)); peek = kept; }
    mark(cur.el, on); hovering = on;
    if (on) { const kept = peek; peek = true; paint(); cur.cool = keys.filter((k, i) => value(cur.el, k) !== was[i]); peek = kept; }
    paint(); getComputedStyle(cur.el).color; });
  /* 아이콘: 이웃한 그림을 넣거나 svg 안 도형을 바꿔 끼운다. 다시 칠할 때마다 걷었다 다시 붙인다. */
  const ICONS = ["#icon", "#icon-before", "#icon-after"], NS = "http://www.w3.org/2000/svg", glued = [];
  const svgOf = (el) => { if (el instanceof SVGSVGElement) return el; const all = [...el.querySelectorAll("svg")].filter((e) => !e.hasAttribute("data-ab-icon")); return all.length === 1 ? all[0] : null; };
  const iconName = (svg) => [...svg.classList].find((c) => c.startsWith("lucide-") && c !== "lucide-icon")?.slice(7) ?? "";
  const shapes = (list) => list.map(([tag, attrs]) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; });
  const glue = (el, key, value) => { const [name, list] = JSON.parse(value);
    if (key === "#icon") { const svg = svgOf(el); if (!svg) return; const was = [...svg.childNodes], put = shapes(list); svg.replaceChildren(...put); glued.push({ el: svg, node: put[0], undo: () => put[0]?.parentNode === svg && svg.replaceChildren(...was) }); return; }
    const cs = getComputedStyle(el), size = parseFloat(cs.fontSize) >= 16 ? 20 : parseFloat(cs.fontSize) >= 13 ? 16 : 14, row = /flex|grid/.test(cs.display), before = key === "#icon-before", svg = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "data-ab-icon": name })) svg.setAttribute(k, v);
    svg.style.cssText = "flex:none;display:inline-block;vertical-align:-0.18em;width:" + size + "px;height:" + size + "px;" + (row && parseFloat(cs.columnGap) ? "" : before ? "margin-right:4px" : "margin-left:4px"); svg.append(...shapes(list));
    before ? el.prepend(svg) : el.append(svg); glued.push({ el, node: svg, undo: () => svg.remove() }); };
  /* 순서(#move): 요소를 나란한 것들 사이나 다른 상자로 옮겨 본다. 떠난 자리(hole)에는 주석을 남긴다.
   * React 는 제가 넣은 부모에서 지우고 끼우므로, 옮긴 동안 그 부모(home)의 지우기·끼우기는 주석 자리에서 일어나게 한다. */
  const shifts = [], spots = new Map(), raw = Node.prototype, CELL = "td,th,[role=cell],[role=gridcell],[role=columnheader]", TABLE = "table,[role=table],[role=grid]"; let plan = [];
  ${PATH_JS}
  const rest = (p, el) => [...p.children].filter((n) => n !== el && !n.hasAttribute("data-ab-icon") && !n.hasAttribute("data-ab-pin") && n.getClientRects().length > 0);
  const ahead = (list, el) => list.filter((n) => el.compareDocumentPosition(n) & 2).length;
  const called = (n) => { if (!n) return ""; const t = words(n) || ["aria-label", "title", "placeholder", "alt"].map((k) => n.getAttribute(k)).find(Boolean) || "", svg = n.matches("svg") ? n : n.querySelector("svg"); return t ? "「" + (t.length > 14 ? t.slice(0, 14) + "…" : t) + "」" : svg && iconName(svg) ? iconName(svg) + " 아이콘" : n.tagName.toLowerCase(); };
  const across = (n) => { const r = n.getBoundingClientRect(), o = rest(n.parentElement, n).map((c) => c.getBoundingClientRect()); if (o.length) return o.some((b) => b.top < r.bottom - 1 && b.bottom > r.top + 1 && (b.left >= r.right - 1 || b.right <= r.left + 1)); const cs = getComputedStyle(n.parentElement); return /flex/.test(cs.display) ? !cs.flexDirection.startsWith("column") : getComputedStyle(n).display.startsWith("inline"); };
  // 혼자 든 글이면 나란한 것이 나올 때까지 감싼 요소를 옮긴다(단추 속 글을 골라도 단추가 움직인다).
  const whole = (el) => { const cell = el.closest(CELL); let n = el; for (let i = 0; i < 4 && n !== cell && n.parentElement && n.parentElement !== document.body && !rest(n.parentElement, n).length && ![...n.parentElement.childNodes].some((c) => c.nodeType === 3 && c.nodeValue.trim()); i++) n = n.parentElement; return n === cell || (n.parentElement && rest(n.parentElement, n).length) ? n : el; };
  const target = (v) => { let el = spots.get(v); if (!el?.isConnected) { try { el = document.querySelector(JSON.parse(v).sel); } catch {} if (el) spots.set(v, el); } return el; };
  const fence = (p) => { if (Object.hasOwn(p, "removeChild")) return; const of = (n) => shifts.findIndex((s) => s.el === n && s.home === p), forget = (n) => { const i = of(n); if (i < 0) return false; shifts[i].hole.remove(); shifts.splice(i, 1); return true; };
    p.removeChild = (n) => { if (!forget(n)) return raw.removeChild.call(p, n); n.remove(); return n; };
    p.insertBefore = (n, at) => { forget(n); const i = at ? of(at) : -1; return raw.insertBefore.call(p, n, i < 0 ? at : shifts[i].hole); };
    p.appendChild = (n) => { forget(n); return raw.appendChild.call(p, n); }; };
  const shift = ({ el, ref, at, end }) => { const home = el.parentElement, to = at === "in" ? ref : ref.parentElement; if (!home || !to || el === ref || el.contains(to)) return; const hole = document.createComment("");
    raw.insertBefore.call(home, hole, el); shifts.push({ el, ref, at, home, to, hole, margin: end && [el.style.getPropertyValue("margin-left"), el.style.getPropertyPriority("margin-left")] }); fence(home);
    raw.insertBefore.call(to, el, at === "before" ? ref : at === "after" ? ref.nextSibling : null); if (end) el.style.setProperty("margin-left", "auto", "important"); };
  // 떠난 자리가 페이지에서 사라졌으면 그 요소도 지워진 것이다.
  const unplace = () => { for (const s of shifts.splice(0).reverse()) { if (s.margin) { s.margin[0] ? s.el.style.setProperty("margin-left", ...s.margin) : s.el.style.removeProperty("margin-left"); if (s.el.getAttribute("style") === "") s.el.removeAttribute("style"); }
    if (s.hole.parentNode) s.hole.replaceWith(s.el); else if (s.el.parentNode === s.to) s.el.remove(); for (const k of ["removeChild", "insertBefore", "appendChild"]) delete s.home[k]; } };
  // 한 층이 옮길 것들. 표의 칸이면 그 열을 모두, 「같은 모양 모두」 면 저마다의 묶음 안에서 같은 자리로 옮긴다.
  const travels = (l) => { const { at, end } = JSON.parse(l.props["#move"]), ref = target(l.props["#move"]), el = l.unit; if (!ref || !el.isConnected) return []; const out = [{ el, ref, at, end }], nth = (n) => [...n.parentElement.children].indexOf(n);
    if (el.matches(CELL)) { const row = el.parentElement, table = row.closest(TABLE); if (ref.parentElement === row && table) for (const r of table.querySelectorAll("tr,[role=row],colgroup")) if (r !== row && r.children.length === row.children.length && r.closest(TABLE) === table) out.push({ el: r.children[nth(el)], ref: r.children[nth(ref)], at }); return out; }
    if (l.els.length < 2) return out; let root = el.parentElement, up = 1, high = 0; for (; !root.contains(ref); up++) root = root.parentElement; for (let n = l.el; n !== el; n = n.parentElement) high++;
    const path = [], climb = (n, k) => { while (n && k--) n = n.parentElement; return n; }; for (let n = ref; n !== root; n = n.parentElement) path.unshift(nth(n));
    for (const e of l.els) { const mine = climb(e, high), top = climb(mine, up); if (e === l.el || !top || top === root) continue; const to = path.reduce((p, i) => p?.children[i], top); if (to?.tagName === ref.tagName) out.push({ el: mine, ref: to, at, end }); }
    return out; };
  const planned = () => (peek ? [] : layers.filter((l) => "#move" in l.props).flatMap((l) => [l.unit, l.props["#move"], l.els.length, l.unit.matches(CELL) ? l.unit.closest(TABLE)?.querySelectorAll("tr,[role=row]").length : 0]));
  const settled = () => { const want = planned(); return want.length === plan.length && want.every((v, i) => v === plan[i]) && (!want.length || shifts.length > 0) && shifts.every((s) => s.hole.isConnected && s.el.parentNode === s.to && (s.at === "in" || s.ref.compareDocumentPosition(s.el) & (s.at === "before" ? 2 : 4))); };
  // 옮긴 것이 그대로면 건드리지 않는다(다시 끼우면 포커스와 스크롤이 풀린다).
  const place = () => { if (settled()) return; unplace(); plan = planned(); if (!peek) for (const l of layers) if ("#move" in l.props) for (const one of travels(l)) shift(one); };
  // list(p 안의 나란한 것들) 의 j 번째 앞에 두는 값. 원래 자리면 null.
  const spotOf = (p, list, j, end = false) => { const el = cur.unit, gone = shifts.find((s) => s.el === el), home = gone?.home ?? el.parentElement, col = el.matches(CELL);
    if (p === home && !end && j === ahead(list, gone?.hole ?? el)) return null;
    const ref = list[j] ?? list[j - 1] ?? p, at = list[j] ? "before" : list.length ? "after" : "in", far = p !== home;
    const say = at === "in" ? called(p) + " 안" : end ? "오른쪽 끝" : far ? (list[j] ? called(list[j]) + " 앞" : called(list[j - 1]) + " 뒤") : j === 0 ? "맨 앞" : j === list.length ? "맨 뒤" : called(list[j]) + " 앞";
    const v = JSON.stringify({ sel: pathTo(ref), at, say, near: [called(list[j - 1]), called(list[j])], end, far, col, wrap: el === cur.el ? "" : el.tagName.toLowerCase() }); spots.set(v, ref); return v; };
  const hereOf = (list, i) => (!list.length ? "혼자" : i === 0 ? "맨 앞" : i === list.length ? "맨 뒤" : called(list[i - 1]) + " 뒤");
  // 가리킨 자리에서 옮길 곳을 찾는다. 같은 줄의 것이면 그 앞뒤, 다른 상자면 그 안의 앞뒤.
  const HOLD = "button,a,select,label,[role=button],[role=tab],[role=combobox],[role=checkbox]";
  const landing = (x, y) => { const el = cur.unit, mine = el.parentElement; let n = document.elementFromPoint(x, y); if (!n || el.contains(n) || n === document.documentElement) return null;
    n = n.closest("svg") ?? n; const hold = n.closest(HOLD); if (hold && !hold.contains(el)) n = hold;
    if (el.matches(CELL)) { const cell = n.closest(CELL), row = cell?.parentElement; if (!cell || row.children.length !== mine.children.length || row.closest(TABLE) !== mine.closest(TABLE)) return null; return edge(mine.children[[...row.children].indexOf(cell)], x, y, cell); }
    let sib = n; while (sib && sib.parentElement !== mine) sib = sib.parentElement;
    const boxy = (e) => rest(e, el).length > 1 && /flex|grid/.test(getComputedStyle(e).display), twin = sib && sib.tagName === el.tagName && sib.getAttribute("class") === el.getAttribute("class");
    if (sib && !twin && !sib.matches(HOLD) && [sib, ...sib.querySelectorAll("*")].slice(0, 60).some(boxy)) { const r = sib.getBoundingClientRect(), wide = across(sib), k = wide ? (x - r.left) / r.width : (y - r.top) / r.height; if (k > 0.2 && k < 0.8) sib = null; }
    if (sib) return edge(sib, x, y);
    const list = rest(n, el), text = [...n.childNodes].some((c) => c.nodeType === 3 && c.nodeValue.trim());
    if (list.length && !text) { const away = (b) => Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom)); return edge(list.map((c) => [c, away(c.getBoundingClientRect())]).sort((a, b) => a[1] - b[1])[0][0], x, y); }
    if (!list.length && !text && !n.matches("img,svg,video,canvas,iframe,input,textarea,hr") && n !== document.body) return { p: n, list: [], j: 0, end: false, r: n.getBoundingClientRect() };
    while (n.parentElement !== document.body && !n.parentElement.contains(el) && !rest(n.parentElement, n).length) n = n.parentElement; return n === document.body ? null : edge(n, x, y); };
  const edge = (ref, x, y, over = ref) => { const p = ref.parentElement, list = rest(p, cur.unit), at = list.indexOf(ref); if (at < 0 || ordered(p)) return null; const wide = across(ref) || (cur.unit.matches(CELL) && true), b = over.getBoundingClientRect(), near1 = wide ? x < b.left + b.width / 2 : y < b.top + b.height / 2, back = flipped(p), before = near1 !== back, j = at + (before ? 0 : 1);
    const cs = getComputedStyle(p), box = p.getBoundingClientRect(), right = box.right - (parseFloat(cs.paddingRight) || 0), end = wide && !back && j === list.length && cs.display.includes("flex") && x > b.right + 24 && right - b.right > cur.unit.getBoundingClientRect().width + 24;
    // 선은 두 요소 사이 가운데에 긋는다.
    const next = list[before ? at - 1 : at + 1]?.getBoundingClientRect(), a = wide ? (near1 ? b.left : b.right) : near1 ? b.top : b.bottom, o = next && (wide ? (near1 ? next.right : next.left) : near1 ? next.bottom : next.top), mid = end ? right : o !== undefined && Math.abs(o - a) < 60 && (wide ? next.top < b.bottom && next.bottom > b.top : true) ? (a + o) / 2 : a;
    return { p, list, j, end, line: wide ? [mid - 1.5, b.top - 2, 3, b.height + 4] : [b.left - 2, mid - 1.5, b.width + 4, 3] }; };
  // 거꾸로 늘어놓은 줄(row-reverse)과 순서를 CSS 로 정한 줄.
  const flipped = (p) => { const cs = getComputedStyle(p); return cs.display.includes("flex") && cs.flexDirection.endsWith("reverse"); };
  const ordered = (p) => /flex|grid/.test(getComputedStyle(p).display) && [...p.children].some((n) => getComputedStyle(n).order !== "0");
  const lit = (el) => el.matches(":hover,[data-ab-hover]");
  let glow = "";
  const over = () => { const hot = layers.filter((l) => l.hot); if (!hot.length) return; const now = hot.map((l) => l.els.map((e) => +lit(e)).join("")).join(); if (now !== glow) { glow = now; paint(); } };
  for (const type of ["pointerover", "pointerout"]) document.addEventListener(type, () => requestAnimationFrame(over), { capture: true, passive: true });
  /* 없애기(#gone): 고른 것이 단추 속 글이면 단추째로, 표의 칸이면 그 열을 모두 감춘다. 칸 안에 든 것은 칸을 두고 그것만 감춘다. */
  const lump = (el) => { const u = whole(el), cell = el.closest(CELL); if (u !== cell || u === el) return u; let n = el; while (n.parentElement !== cell) n = n.parentElement; return n; };
  const lane = (cell) => { const row = cell.parentElement, table = row.closest(TABLE), i = [...row.children].indexOf(cell); return table ? [...table.querySelectorAll("tr,[role=row],colgroup")].filter((r) => r.closest(TABLE) === table && r.children.length === row.children.length).map((r) => r.children[i]) : [cell]; };
  const cuts = (l) => [...new Set(l.els.map(lump).flatMap((u) => (u.matches(CELL) ? lane(u) : [u])))];
  const cutName = (el) => { const u = lump(el); return u.matches(CELL) ? called(lane(u).find((n) => n.tagName !== "COL")) + " 열을 모두" : u === el ? "이 요소를" : "이 요소를 감싼 " + u.tagName.toLowerCase() + " 째로"; };
  const paint = () => {
    for (const [el, props] of first) { for (const [k, o] of props) o[0] ? el.style.setProperty(k, o[0], o[1]) : el.style.removeProperty(k); if (el.getAttribute("style") === "") el.removeAttribute("style"); }
    first.clear(); quit = false; for (const one of glued.splice(0).reverse()) one.undo();
    place(); bend(); write();
    if (peek) return;
    for (const l of layers) for (const key of ICONS) if (key in l.props) for (const el of l.els) glue(el, key, l.props[key]);
    // 같은 모양 모두에 준 간격은 그쪽에 똑같이 이웃이 있는 것만 바꾼다(목록의 첫 줄은 사이 간격이 아니다).
    for (const l of layers) for (const el of l.els) for (const [key, to] of lit(el) ? [...flat(l.props, el).filter(([k]) => !l.cool?.includes(k)), ...Object.entries(l.hot?.props ?? {})] : flat(l.props, el)) if (key[0] !== "@" && key[0] !== "#" && (key[0] !== "~" || el === l.el || l.kin[key]?.includes(el))) for (const k of WIDE[key] ?? [key]) {
      const kept = first.get(el) ?? first.set(el, new Map()).get(el);
      if (!kept.has(k)) kept.set(k, [el.style.getPropertyValue(k), el.style.getPropertyPriority(k)]);
      el.style.setProperty(k, to, "important");
      // 줄 속 글(inline)은 너비·높이가 먹지 않는다.
      if ((k === "width" || k === "height") && getComputedStyle(el).display === "inline") { if (!kept.has("display")) kept.set("display", [el.style.getPropertyValue("display"), el.style.getPropertyPriority("display")]); el.style.setProperty("display", "inline-block", "important"); }
      // 선 모양이 none 이면 두께를 줘도 보이지 않는다.
      const line = /^border-(\\w+)-width$/.exec(k)?.[1], shape = "border-" + line + "-style";
      if (line && parseFloat(to) && getComputedStyle(el).getPropertyValue(shape) === "none") { if (!kept.has(shape)) kept.set(shape, [el.style.getPropertyValue(shape), el.style.getPropertyPriority(shape)]); el.style.setProperty(shape, "solid", "important"); }
    }
    for (const [l, els] of layers.filter((l) => "#gone" in l.props).map((l) => [l, cuts(l)])) for (const el of els) { const kept = first.get(el) ?? first.set(el, new Map()).get(el); if (!kept.has("display")) kept.set("display", [el.style.getPropertyValue("display"), el.style.getPropertyPriority("display")]); el.style.setProperty("display", "none", "important"); } tipping(); };
  /* 뱃지(#badge): 값은 BadgeTo. 견본의 모양을 한꺼번에 입히고, 따로 고친 값이 그 위에 온다. */
  const shape = (el) => { const cs = getComputedStyle(el), css = Object.fromEntries(LOOK.map((k) => [k, cs.getPropertyValue(k)])); css["box-shadow"] = value(el, "box-shadow"); const at = el.getBoundingClientRect(); css.height = Math.round(at.height * 10) / 10 + "px"; if (Math.abs(at.width - at.height) < 2) css["min-width"] = css.height; return css; };
  // 견본이 그대로 있으면 지금 색으로 입힌다(테마를 바꾸면 견본의 색도 바뀐다).
  const badgeCss = (v) => { const { sel, css } = JSON.parse(v); let el; try { el = sel && document.querySelector(sel); } catch {} if (!el || !el.getClientRects().length || layers.some((l) => l.els.includes(el))) return css; const now = shape(el); return now.height === css.height && now["font-size"] === css["font-size"] ? { ...css, ...now } : css; };
  const themed = () => layers.some((l) => "#badge" in l.props) && !peek && requestAnimationFrame(paint);
  new MutationObserver(themed).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "data-mode", "data-color-scheme", "style"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", themed);
  const flat = (props, el) => [...("#badge" in props ? Object.entries(badgeCss(props["#badge"])) : []), ...Object.entries(props), ...("#fit" in props ? Object.entries(fitCss(el, props["#fit"])) : []), ...("#dir" in props ? Object.entries(dirCss(el, props["#dir"])) : []), ...("#align" in props ? Object.entries(alignCss(el, props["#align"])) : [])];
  /* 너비를 말로(#fit): 가로로 늘어선 것은 남는 자리를 차지하게, 그 밖은 감싼 상자만큼. */
  const fitCss = (el, v) => { const p = getComputedStyle(el.parentElement), row = /flex/.test(p.display) && !p.flexDirection.startsWith("column"), inline = getComputedStyle(el).display === "inline" ? { display: "inline-block" } : {};
    return v === "꽉 채움" ? { ...inline, "max-width": "none", ...(row ? { "flex-grow": "1", "flex-shrink": "1", "flex-basis": "0%", width: "auto" } : { width: "100%", "box-sizing": "border-box" }) } : { ...inline, width: "fit-content", "min-width": "0px", "flex-grow": "0", "flex-basis": "auto" }; };
  const fitted = (el, v) => still(() => { const was = el.getAttribute("style"), w = el.getBoundingClientRect().width; for (const [k, to] of Object.entries(fitCss(el, v))) el.style.setProperty(k, to, "important"); const now = el.getBoundingClientRect().width; was === null ? el.removeAttribute("style") : el.setAttribute("style", was); return Math.abs(w - now) <= 1.5; });
  /* 글 정렬(#align): 만든 방법(text-align·justify-content)이 아니라 글 양옆에 남은 자리로 본다. 남은 자리가 없으면 "". */
  const alignOf = (el) => { if (!words(el) || "value" in el && el.tagName !== "BUTTON" && el.tagName !== "LI") return ""; const cs = getComputedStyle(el), box = el.getBoundingClientRect(), line = document.createRange(), n = (k) => parseFloat(cs.getPropertyValue(k)) || 0; if (cs.display === "inline") return ""; line.selectNodeContents(el); const t = line.getBoundingClientRect(), a = t.left - box.left - n("border-left-width") - n("padding-left"), b = box.right - n("border-right-width") - n("padding-right") - t.right; return a + b < 8 ? "" : Math.abs(a - b) <= 2 ? "가운데" : a < b ? "왼쪽" : "오른쪽"; };
  const alignCss = (el, v) => { const cs = getComputedStyle(el), side = { 왼쪽: "left", 가운데: "center", 오른쪽: "right" }[v], end = { 왼쪽: "flex-start", 가운데: "center", 오른쪽: "flex-end" }[v]; return { "text-align": side, ...(!/flex|grid/.test(cs.display) ? {} : cs.flexDirection.startsWith("column") && /flex/.test(cs.display) ? { "align-items": end } : { "justify-content": end }) }; };
  /* 툴팁(#tip): 요소나 그것을 감싼 단추에 이미 달린 글. 컴포넌트가 문자열로 받은 것(디자인 시스템 툴팁의 content)과 title 을 본다. 글을 못 읽으면 "있음". */
  const tipOf = (el) => { let some = ""; for (const n of new Set([el, el.closest(CONTROL) ?? el, ...[...el.querySelectorAll("*")].slice(0, 30)])) { if (n.closest("svg") && n.closest("svg") !== n) continue; if (n.getAttribute("title")) return n.getAttribute("title"); for (let f = fiber(n)?.return, i = 0; f && f.tag !== 5 && i < 40; f = f.return, i++) { if (!/tooltip/i.test(nameOf(f.type))) continue; const p = f.memoizedProps ?? {}, said = [p.content, p.label, p.title, p.text].find((v) => typeof v === "string" && v); if (said) return said; some = "있음"; } if (/tooltip-trigger/.test(n.getAttribute("data-slot") ?? "")) some = "있음"; } return some; };
  let bubble = null;
  const tipping = () => { const l = peek ? null : cur && "#tip" in cur.props ? cur : layers.find((l) => l !== cur && l.props["#tip"] && l.els.some((e) => e.matches(":hover"))), said = l?.props["#tip"], el = l && (l.els.find((e) => l !== cur && e.matches(":hover")) ?? l.el), at = el?.isConnected && (glued.find((g) => g.el === el)?.node ?? el).getBoundingClientRect();
    if (!said || !at || at.width + at.height === 0) { bubble?.remove(); bubble = null; return; }
    if (!bubble) { bubble = document.createElement("div"); bubble.setAttribute("data-ab-pin", "tip"); bubble.setAttribute("aria-hidden", "true"); bubble.append(document.createElement("span"), document.createElement("i")); bubble.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;width:max-content;max-width:240px;padding:4px 8px;border-radius:6px;font-size:12px;line-height:16px;font-weight:400;text-align:left;overflow-wrap:break-word"; bubble.lastChild.style.cssText = "position:absolute;width:8px;height:8px;margin-left:-4px;transform:rotate(45deg);background:inherit"; document.documentElement.append(bubble); }
    const cs = getComputedStyle(document.body); if (bubble.firstChild.textContent !== said) bubble.firstChild.textContent = said; Object.assign(bubble.style, { background: cs.color, color: ground(document.body), fontFamily: cs.fontFamily });
    const b = bubble.getBoundingClientRect(), mid = (at.left + at.right) / 2, left = Math.max(4, Math.min(innerWidth - b.width - 4, mid - b.width / 2)), up = at.top - b.height - 8 >= 0; bubble.style.left = left + "px"; bubble.style.top = (up ? at.top - b.height - 8 : at.bottom + 8) + "px"; Object.assign(bubble.lastChild.style, { left: mid - left + "px", top: up ? "auto" : "-3px", bottom: up ? "-3px" : "auto" }); };
  for (const type of ["pointerover", "pointerout", "scroll"]) document.addEventListener(type, () => layers.some((l) => "#tip" in l.props) && requestAnimationFrame(tipping), { capture: true, passive: true });
  /* 안에 든 것의 방향(#dir). 나란한 것이 둘 이상인 flex·grid 만. */
  const dirOf = (el) => { const cs = getComputedStyle(el); if (!/flex|grid/.test(cs.display) || rest(el).length < 2) return ""; return (/flex/.test(cs.display) ? cs.flexDirection.startsWith("column") : !/column/.test(cs.gridAutoFlow) && cs.gridTemplateColumns.split(" ").length < 2) ? "세로" : "가로"; };
  const dirCss = (el, v) => { const cs = getComputedStyle(el), down = v === "세로"; return /grid/.test(cs.display) ? { "grid-auto-flow": down ? "row" : "column", "grid-template-columns": down ? "minmax(0, 1fr)" : "none" } : { "flex-direction": down ? "column" : "row", ...(down && cs.alignItems === "center" ? { "align-items": "flex-start" } : {}) }; };
  const EDGES = SIDES.flatMap((s) => ["width", "style", "color"].map((k) => "border-" + s + "-" + k)), CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"].map((c) => "border-" + c + "-radius");
  const LOOK = ["color", "background-color", "box-shadow", "font-size", "font-weight", "line-height", "height", ...SIDES.map((s) => "padding-" + s), ...EDGES, ...CORNERS];
  const FIT = { display: "inline-flex", "align-items": "center", "justify-content": "center", "box-sizing": "border-box", width: "fit-content", "min-width": "0px", "flex-grow": "0", "flex-shrink": "0", "white-space": "nowrap" };
  // 짧은 글을 바탕이나 네 쪽 선으로 감싼 작은 상자. 누르는 것(단추·입력칸)은 뱃지로 보지 않는다.
  // 안쪽 그림자로 그은 선(Tailwind 의 inset-ring). 디자인 시스템의 outline 이 이렇게 그린다.
  const ringed = (el) => /0px 0px 0px [\\d.]+px inset/.test(value(el, "box-shadow"));
  const pill = (el) => { const cs = getComputedStyle(el), r = el.getBoundingClientRect(), slot = el.getAttribute("data-slot") === "badge"; if (r.height < 12 || r.height > (slot ? 44 : 30) || r.width < 12 || r.width > 200 || cs.visibility === "hidden") return false; if (slot) return true; const said = words(el); if (/^[⌘⌥⇧⌃]/.test(said) || el.closest("kbd,[role=tooltip],[role=menuitem],[role=option]") || el.matches("a") || (Math.abs(r.width - r.height) < 2 && !/^\\d/.test(said))) return false;
    if (el.closest("button,[role=button],[role=tab],input,select,textarea,kbd,code,pre,[contenteditable=true]") === el) return false;
    const h = hex(cs.backgroundColor), lined = ringed(el) || SIDES.every((s) => parseFloat(cs.getPropertyValue("border-" + s + "-width")));
    return parseFloat(cs.borderTopLeftRadius) >= 2 && parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + (r.width - r.height < 4 ? 4 : 0) >= 4 && (lined || (!!h && cs.backgroundColor !== getComputedStyle(el.parentElement).backgroundColor && h !== ground(el.parentElement))); };
  const badgeName = (el) => { const all = comps(el).filter((n) => /badge|tag|chip|pill|label/i.test(n)); return all[0] ?? ""; };
  const badgeFit = (want, el) => { const cs = getComputedStyle(el), off = []; const n = (k) => Math.abs((parseFloat(cs.getPropertyValue(k)) || 0) - (parseFloat(want[k]) || 0)) <= 0.6;
    if (hex(cs.backgroundColor) !== hex(want["background-color"])) off.push("바탕색"); if (want.color && hex(cs.color) !== hex(want.color)) off.push("글자색"); if (want.height !== "auto" && Math.abs(el.getBoundingClientRect().height - parseFloat(want.height)) > 1) off.push("높이");
    if (want.height !== "auto" && !n("border-top-left-radius")) off.push("모서리"); if (!n("border-top-width") || (want["box-shadow"] && ringed(el) !== / inset/.test(want["box-shadow"]))) off.push("테두리"); if (want["font-size"] && !n("font-size")) off.push("글자 크기"); return off; };
  const iconNow = (el, k) => { const all = [...(el instanceof SVGSVGElement ? [el] : el.querySelectorAll("svg"))].filter((e) => !e.hasAttribute("data-ab-icon")); const one = k === "#icon-after" ? all.at(-1) : all[0]; return one ? iconName(one) : ""; };
  const words = (el) => (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
  const value = (el, k) => { const cs = getComputedStyle(el), v = cs.getPropertyValue(k);
    // 테두리색은 선이 있는 쪽 것, 그림자는 Tailwind 가 끼워 넣는 투명한 겹을 뺀 것.
    if (k === "border-top-color") return cs.getPropertyValue("border-" + (SIDES.find((s) => parseFloat(cs.getPropertyValue("border-" + s + "-width"))) ?? "top") + "-color");
    if (k === "box-shadow") return v.split(/,(?![^(]*\\))/).map((s) => s.trim()).filter((s) => s && !s.startsWith("rgba(0, 0, 0, 0)")).join(", ") || "none";
    if (k === "translate") { const p = v === "none" ? [] : v.split(" "); return (parseFloat(p[0]) || 0) + " " + (parseFloat(p[1]) || 0); }
    if (k === "line-height" && v === "normal") return Math.round(parseFloat(cs.fontSize) * 1.2) + "px";
    if ((k === "width" || k === "height") && v === "auto") return Math.round(el.getBoundingClientRect()[k] * 10) / 10 + "px";
    if (k === "min-width" && !v.endsWith("px")) return "0px";
    if (k === "gap") return (v.split(" ")[0] === "normal" ? "0px" : v.split(" ")[0]);
    return v; };
  /* 보이는 간격(~top 등): 그쪽으로 가장 가까운 이웃이나, 이웃이 없으면 눈에 보이는 가장자리(선·바탕·그림자·스크롤)를 가진 바깥 상자까지의 거리. by 는 그 거리를 만든 값들. */
  const ground = (el) => { for (; el; el = el.parentElement) { const h = hex(getComputedStyle(el).backgroundColor); if (h) return h; } return "#ffffff"; };
  // 눈에 보이는 가장자리(선·바탕·그림자·스크롤)가 있는 상자인지.
  const solid = (el, cs, s) => parseFloat(cs.getPropertyValue("border-" + s + "-width")) || /auto|scroll/.test(/top|bottom/.test(s) ? cs.overflowY : cs.overflowX) || cs.backgroundImage !== "none" || value(el, "box-shadow") !== "none" || (hex(cs.backgroundColor) && hex(cs.backgroundColor) !== ground(el.parentElement));
  const near = (el, s) => { const tall = s === "top" || s === "bottom", far = s === "bottom" || s === "right", o = { top: "bottom", bottom: "top", left: "right", right: "left" }[s], lo = tall ? "left" : "top", hi = tall ? "right" : "bottom", by = [], seen = el.getBoundingClientRect()[s];
    // 화면에 붙어 따라오는(sticky) 것은 굴리기 전 자리에서 잰다.
    const stuck = [el, ...(el.parentElement?.children ?? [])].filter((e, i) => (!i || e !== el) && getComputedStyle(e).position === "sticky").map((e) => { const was = [e, e.style.getPropertyValue("position"), e.style.getPropertyPriority("position"), e.getAttribute("style")]; e.style.setProperty("position", "relative", "important"); for (const k of ["top", "bottom", "left", "right"]) e.style.setProperty(k, "auto", "important"); return was; });
    const me = el.getBoundingClientRect(), moved = seen - me[s];
    const px = (n, k, cs) => (k.startsWith("margin") && n.computedStyleMap?.().get(k)?.value === "auto" ? "auto" : Math.round(parseFloat(cs.getPropertyValue(k)) * 10) / 10);
    const add = (list, who, k, n, cs = getComputedStyle(n)) => { const v = px(n, k, cs); if (v) list.push(who + k + " " + v); };
    const out = (at, kin = false) => { for (const [e, , , css] of stuck) css === null ? e.removeAttribute("style") : e.setAttribute("style", css); return { px: Math.round((far ? at - me[s] : me[s] - at) * 10) / 10, at: at + moved, by: by.join(" · "), kin }; };
    const box = (c) => { if (c.nodeType === 1) return c.getBoundingClientRect(); if (c.nodeType !== 3 || !c.nodeValue.trim()) return null; const g = document.createRange(); g.selectNodeContents(c); return g.getBoundingClientRect(); };
    const beside = (b) => b && b.width && b.height && b[lo] < me[hi] - 0.5 && b[hi] > me[lo] + 0.5, floats = (c) => c.nodeType === 1 && /absolute|fixed/.test(getComputedStyle(c).position);
    // 옆 요소가 안 보이는 상자면 안쪽 여백을 지나 눈에 보이는 것까지 들어간다.
    const edge = (c, b, who) => { const from = []; if (c.nodeType !== 1) return { at: b[o], from }; const cs = getComputedStyle(c); add(from, who, "margin-" + o, c, cs);
      if (/^(img|svg|video|canvas|input|textarea|select|button|iframe|hr|table)$/i.test(c.tagName) || solid(c, cs, o)) return { at: b[o], from };
      add(from, who, "padding-" + o, c, cs); const pad = parseFloat(cs.getPropertyValue("padding-" + o)) || 0; let at = far ? b[o] + pad : b[o] - pad, inner = null;
      if (![...c.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim())) for (const n of c.children) { const r = box(n); if (!beside(r) || floats(n) || (inner && (far ? r[o] >= inner.at : r[o] <= inner.at))) continue; const e = edge(n, r, "옆 요소 안쪽의 "); if (!inner || (far ? e.at < inner.at : e.at > inner.at)) inner = e; }
      if (inner) { at = far ? Math.max(b[o], inner.at) : Math.min(b[o], inner.at); from.push(...inner.from); } return { at, from }; };
    for (let n = el, up = 0; ; up++) { const p = n.parentElement, own = up > 1 ? up + "단계 위 요소의 " : up ? "부모의 " : "", its = up ? up + 1 + "단계 위 요소의 " : "부모의 "; add(by, own, "margin-" + s, n); if (!p) return out(me[s]);
      let best = null, who = null;
      for (const c of p.childNodes) { if (c === n) continue; const b = box(c); if (!beside(b)) continue; const d = far ? b[o] - me[s] : me[s] - b[o]; if ((far ? b[s] <= me[s] + 1 : b[s] >= me[s] - 1) || (best !== null && d >= best) || floats(c)) continue;
        // 안 보이는 여백 위로는 겹쳐 올라갈 수 있으니 상자가 아니라 보이는 끝으로 가른다.
        const e = edge(c, b, "옆 요소의 "), gap = far ? e.at - me[s] : me[s] - e.at; if (gap >= -1 && (best === null || gap < best)) { best = gap; who = e; } }
      const cs = getComputedStyle(p);
      if (who) { by.push(...who.from); if (/flex|grid/.test(cs.display)) add(by, its, tall ? "row-gap" : "column-gap", p, cs); return out(who.at, true); }
      add(by, its, "padding-" + s, p, cs);
      const line = parseFloat(cs.getPropertyValue("border-" + s + "-width")) || 0, rolls = /auto|scroll/.test(tall ? cs.overflowY : cs.overflowX);
      if (p === document.body || solid(p, cs, s)) { const b = p.getBoundingClientRect(); if (!rolls) return out(far ? b[s] - line : b[s] + line);
        const start = tall ? b.top + p.clientTop - p.scrollTop : b.left + p.clientLeft - p.scrollLeft; return out(far ? start + (tall ? p.scrollHeight : p.scrollWidth) : start); }
      n = p; } };
  // 첨부해 둔 다른 요소의 미리 보기를 걷고 잰다. 그 margin 은 코드에 없는 값이라 출처에 섞이면 안 된다.
  const bare = (job) => { const undo = []; for (const [el, props] of first) if (cur && !cur.els.includes(el)) { const keys = [...props].filter(([k]) => /^(margin|padding|row-gap|column-gap)/.test(k)); if (!keys.length) continue;
      undo.push(["transition", el, el.style.getPropertyValue("transition"), el.style.getPropertyPriority("transition")]); el.style.setProperty("transition", "none", "important");
      for (const [k, [v, w]] of keys) { undo.push([k, el, el.style.getPropertyValue(k), "important"]); v ? el.style.setProperty(k, v, w) : el.style.removeProperty(k); } }
    const got = job(); for (const [k, el, v, w] of undo.reverse()) { if (k === "transition") getComputedStyle(el).marginTop; v ? el.style.setProperty(k, v, w) : el.style.removeProperty(k); } return got; };
  // 그 간격이 되게 하는 margin. 가운데 정렬처럼 준 만큼 움직이지 않는 자리는 몇 번 맞춰 본다. 움직이지 않으면 null.
  const solve = (el, s, want) => { const k = "margin-" + s, kept = ["transition", k].map((p) => [p, el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]); el.style.setProperty("transition", "none", "important");
    const from = parseFloat(getComputedStyle(el).getPropertyValue(k)) || 0; let m = from, d = near(el, s).px, rate = 1, moved = false;
    for (let i = 0; i < 5 && Math.abs(want - d) > 0.3; i++) { const to = m + (want - d) / rate; el.style.setProperty(k, to + "px", "important"); let now = near(el, s).px;
      // 옆 요소의 margin 과 겹쳐 조금으로는 안 움직이면 겹침을 넘겨 놓고 다시 맞춘다.
      if (Math.abs(now - d) < 0.1) { if (moved) break; m = want > d ? m + want : Math.min(m, 0) - d; el.style.setProperty(k, m + "px", "important"); now = near(el, s).px; if (Math.abs(now - d) < 0.1) break; moved = true; d = now; continue; }
      moved = true; rate = (now - d) / (to - m); m = to; d = now; }
    for (const [p, v, w] of kept) v ? el.style.setProperty(p, v, w) : el.style.removeProperty(p);
    return moved || Math.abs(want - d) <= 0.3 ? { px: d, margin: Math.round(m * 100) / 100 + "px" } : null; };
  const same = (el) => { const c = el.getAttribute("class"); return c && c.trim() ? [...document.getElementsByTagName(el.tagName)].filter((e) => e.getAttribute("class") === c && e.getClientRects().length).slice(0, 300) : [el]; };
  let beat = 0;
  // 간격 칸에 마우스를 올린 동안 페이지에 그 거리를 분홍 선과 숫자로 보인다.
  let ruling = null, rule = null;
  const measure = () => { if (!ruling || !cur?.el.isConnected || peek) { rule?.remove(); rule = null; return; }
    if (!rule) { rule = document.createElement("div"); rule.setAttribute("data-ab-pin", "rule"); rule.setAttribute("aria-hidden", "true"); rule.append(document.createElement("span")); rule.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;background:#ec4899"; rule.firstChild.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(6px,-50%);padding:1px 5px;border-radius:4px;background:#ec4899;color:#fff;font:600 11px/15px -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap"; document.documentElement.append(rule); }
    const s = ruling, r = cur.el.getBoundingClientRect(), n = near(cur.el, s), tall = s === "top" || s === "bottom", a = Math.min(n.at, r[s]), size = Math.max(1, Math.abs(n.at - r[s]));
    Object.assign(rule.style, tall ? { left: (r.left + r.right) / 2 - 1 + "px", top: a + "px", width: "2px", height: size + "px" } : { left: a + "px", top: (r.top + r.bottom) / 2 - 1 + "px", width: size + "px", height: "2px" });
    rule.firstChild.textContent = String(Math.round(n.px)); rule.firstChild.style.transform = tall ? "translate(6px,-50%)" : "translate(-50%,6px)"; };
  const follow = (mine) => { if (ring !== mine) return;
    measure(); if (cur && "#tip" in cur.props) tipping();
    if (++beat % 30 === 0) again();
    if (cur) { const r = cur.el.getBoundingClientRect(); Object.assign(ring.style, { display: cur.el.isConnected && !peek && r.width + r.height > 0 ? "block" : "none", left: r.left - 3 + "px", top: r.top - 3 + "px", width: r.width + 6 + "px", height: r.height + 6 + "px" }); } requestAnimationFrame(() => follow(mine)); };
  const facts = (el) => { const values = {}, hexes = {};
    for (const k of [...NUMS, "translate", "box-shadow", "text-decoration-line", "opacity", "stroke-width"]) values[k] = value(el, k);
    for (const k of COLORS) { values[k] = value(el, k); hexes[k] = hex(values[k]); }
    const names = comps(el); for (const n of names) for (const [p, v] of Object.entries(compOf(el, n)?.memoizedProps ?? {})) if (plain(v)) values["@" + n + "." + p] = json(v);
    if (!SIDES.some((s) => parseFloat(values["border-" + s + "-width"]))) hexes["border-top-color"] = "none";
    return { values, hex: hexes, comps: names, text: !!(el.innerText || el.textContent || "").trim() || "value" in el }; };
  // 옆에 되풀이되는 같은 종류(형제이거나, 형제 상자의 같은 자리)와 견주어 혼자 다른 크기를 찾는다. 글에 따라 달라지는 너비·높이는 보지 않는다.
  const CONTROL = "button,input,select,[role=button],[role=tab],[role=combobox],[data-slot=badge]", ITEM = "li,a,td,th,summary,label";
  const odd = (el) => { const icon = el.matches("svg,img"), kind = icon || el.matches(CONTROL + "," + ITEM), slot = el.getAttribute("data-slot"), seen = (n) => n.getClientRects().length > 0, path = [];
    const keys = icon ? ["width", "height", "stroke-width"] : [...(el.matches(CONTROL) ? ["height"] : []), "font-size", "border-top-left-radius"];
    for (let at = el, up = 0; up < 5 && at.parentElement && at !== document.body; path.unshift(at.tagName), at = at.parentElement, up++) {
      if (!up && !kind && !slot) continue;
      const peers = [...at.parentElement.children].filter((n) => n !== at && n.tagName === at.tagName && !n.hasAttribute("data-ab-pin")).map((n) => path.reduce((n, tag, i) => { if (!n) return n; const same = [...n.children].filter((c) => c.tagName === tag); return same.length === 1 || i < path.length - 1 ? same[0] : same.find((c) => c.getAttribute("class") === el.getAttribute("class")) ?? same[0]; }, n)).filter((n) => n && n !== el && seen(n) && n.getAttribute("data-slot") === slot && (n.type ?? "") === (el.type ?? ""));
      if (peers.length < 2) continue;
      const diff = keys.map((k) => { const of = (n) => icon && k !== "stroke-width" ? n.getBoundingClientRect()[k] : parseFloat(getComputedStyle(n)[k]) || 0, mine = of(el), rest = peers.map(of); return rest.every((v) => Math.abs(v - rest[0]) < 0.3) && Math.abs(mine - rest[0]) >= 0.5 ? [k, mine + (k === "stroke-width" ? "" : "px"), rest[0] + (k === "stroke-width" ? "" : "px")] : null; }).filter(Boolean);
      if (!diff.length) return null;
      // 크기 옵션이 다른 컴포넌트면 옵션으로 맞춘다.
      const [a, b] = [facts(el).values, facts(peers[0]).values], size = Object.keys(b).find((k) => k[0] === "@" && k.endsWith(".size") && a[k] !== b[k] && peers.every((n) => facts(n).values[k] === b[k]));
      return { n: peers.length, diff: size ? [[size, a[size] ?? "null", b[size]]] : diff }; }
    return null; };
  // 뱃지로 바꿔 볼 만한 짧은 글. 아이콘이나 굵은 글이 섞여 있어도 된다.
  const wordy = (el) => { const t = words(el); return !!t && t.length <= 40 && el.getBoundingClientRect().height <= 60 && el.querySelectorAll("*").length <= 12 && !el.querySelector(CONTROL); };
  const read = () => { const el = cur.el, cs = getComputedStyle(el), r = el.getBoundingClientRect(), { values, hex: hexes, comps: names, text } = facts(el), by = {};
    for (const s of SIDES) { const n = near(el, s).px; values["~" + s] = (Math.abs(n) >= 100 ? Math.round(n) : n) + "px"; } values["#dir"] = dirOf(el); values["#align"] = alignOf(el); values["#tip"] = cur.tip;
    bare(() => { for (const s of SIDES) by["~" + s] = cur.by["~" + s] ?? near(el, s).by; });
    return { values, hex: hexes, by, stuck: cur.stuck, line: ["--color-border", "--border", "--border-color", "--color-line", "--line"].find((n) => CSS.supports("color", cs.getPropertyValue(n).trim() || "x")) ?? "", svg: el instanceof SVGSVGElement, glyph: svgOf(el) && iconName(svgOf(el)), hover: hovering, changes: [["", cur], ["^", cur.hot]].flatMap(([at, l]) => (l ? Object.keys(l.props).filter((k) => l.from[k] !== l.show[k]).map((k) => { if (k in hexes && !!at === hovering) l.tint[k] = hexes[k]; return [at + k, l.from[k], l.show[k], ...(COLORS.includes(k) && !l.show[k].startsWith("#") ? [l.tint[k] ?? hexes[k]] : [])]; }) : [])),
      words: cur.node?.isConnected ? cur.node.nodeValue.trim() : null, comps: names, text, flow: /flex|grid/.test(cs.display), roomy: cur.roomy, same: cur.same.length, all: cur.els.length > 1, flock: cur.flock.map((f) => ({ label: f.label, n: f.els.length })), scope: cur.scope,
      badge: "#badge" in cur.props ? cur.was : el.matches(CELL + ",button,input,select,textarea,label,svg,img") || !wordy(el) ? "" : pill(el) ? "on" : "off",
      outer: !!el.parentElement && el.parentElement !== document.documentElement, inner: down.length > 0, odd: cur.odd, place: (() => { const p = cur.unit.parentElement ?? el, list = ordered(p) ? [] : rest(p, cur.unit), i = ahead(list, cur.unit); return { i: flipped(p) ? list.length - i : i, n: list.length, across: !!cur.unit.parentElement && (cur.unit.matches(CELL) || across(cur.unit)) }; })(), low: (r.top + r.bottom) / 2 > innerHeight / 2 }; };
  /* 상자 안에 되풀이되는 것(글 전부, 같은 컴포넌트·단추, 모양이 같은 글). 「얘네 글자 14」 처럼 여럿을 말할 때는 감싼 상자를 고른다. */
  const flock = (box) => { const all = [...box.querySelectorAll("*")].slice(0, 400).filter((e) => e.getClientRects().length && !e.closest("[data-ab-pin],svg")), out = [], held = all.filter((e) => e.matches(CONTROL)), texts = all.filter((e) => !e.closest(CONTROL) && [...e.childNodes].some((c) => c.nodeType === 3 && c.nodeValue.trim()));
    const by = (list, key) => { const m = new Map(); for (const e of list) { const k = key(e); m.set(k, [...(m.get(k) ?? []), e]); } return [...m.entries()].filter(([, els]) => els.length > 1).sort((a, b) => b[1].length - a[1].length); };
    if (box.matches(CONTROL)) return out;
    if (texts.length > 1) out.push({ label: "글", els: texts });
    for (const [k, els] of by(held, (e) => comps(e).length ? "@" + (comps(e).find((n) => /^${SYSTEM_PREFIX}/.test(n)) ?? comps(e)[0]) : { BUTTON: "단추", INPUT: "입력칸", SELECT: "선택칸" }[e.tagName] || e.tagName.toLowerCase())) out.push({ label: k, els });
    for (const [, els] of by(texts, (e) => e.tagName + " " + e.getAttribute("class"))) if (els.length < texts.length) out.push({ label: called(els[0]) + " 같은 글", els });
    return out.slice(0, 4); };
  const gather = (one, box) => { cur.same = one.els; cur.els = one.els; cur.scope = { sel: pathTo(box), label: one.label }; cur.flock = []; };
  let hints = [];
  const hint = (els) => { for (const d of hints) d.remove(); hints = els.map((e) => { const d = document.createElement("div"), r = e.getBoundingClientRect(); d.setAttribute("data-ab-pin", "hint"); d.setAttribute("aria-hidden", "true"); d.style.cssText = "position:fixed;pointer-events:none;box-sizing:border-box;z-index:2147483645;border:1px dashed #3b82f6;border-radius:3px;background:rgba(59,130,246,.12);left:" + (r.left - 2) + "px;top:" + (r.top - 2) + "px;width:" + (r.width + 4) + "px;height:" + (r.height + 4) + "px"; document.documentElement.append(d); return d; }); };
  const begin = (el) => { hint([]); cur = { id: "", el, unit: whole(el), node: textOf(el), els: [el], same: same(el), props: {}, from: {}, show: {}, by: {}, kin: {}, tint: {}, stuck: "", odd: odd(el), tip: tipOf(el), roomy: !!alignOf(el), flock: flock(el), scope: null }; layers.push(cur); window.__abPicked = el;
    if (!ring) { ring = document.createElement("div"); ring.setAttribute("data-ab-pin", "tune"); ring.setAttribute("aria-hidden", "true");
      ring.style.cssText = "position:fixed;pointer-events:none;box-sizing:border-box;z-index:2147483645;border:1px solid #3b82f6;border-radius:3px;box-shadow:0 0 0 1px rgba(255,255,255,.6)"; document.documentElement.append(ring); follow(ring); } };
  const lay = (l, props) => { for (const k in props) { const v = props[k]; if (v === null) { delete l.props[k]; delete l.by?.[k]; continue; }
      if (k[0] === "~") continue;
      if (!(k in l.from) || !(k in l.props)) l.from[k] = k[0] === "@" ? option(cur.el, k) : k === "#text" ? cur.node?.nodeValue.trim() ?? "" : k === "#icon" ? iconNow(cur.el, k) : k === "#move" ? hereOf(rest(cur.unit.parentElement, cur.unit), ahead(rest(cur.unit.parentElement, cur.unit), cur.unit)) : k === "#gone" ? cutName(cur.el) : k === "#fit" ? Math.round(cur.el.getBoundingClientRect().width) + "px" : k === "#dir" ? dirOf(cur.el) : k === "#align" ? alignOf(cur.el) || "왼쪽" : k === "#tip" ? cur.tip : k[0] === "#" ? "" : COLORS.includes(k) ? hex(value(cur.el, k)) || "투명" : value(cur.el, k).replace(/(\\.\\d\\d)\\d+/g, "$1");
      if (k === "#badge" && !(k in l.props)) l.was = pill(cur.el) ? "on" : "off";
      l.show[k] = v; l.props[k] = k === "translate" ? v.split(" ").map((n) => n + "px").join(" ") : v; } };
  const put = (all) => { cur.stuck = ""; const props = {}, hot = {}; for (const k in all) k[0] === "^" ? (hot[k.slice(1)] = all[k]) : (props[k] = all[k]);
    if (Object.keys(hot).length) { const was = hovering; cur.hot ??= { props: {}, from: {}, show: {}, tint: {} }; if (!was) heat(true); lay(cur.hot, hot); if (!was) { still(() => { paint(); for (const k in cur.hot.props) if (COLORS.includes(k)) cur.hot.tint[k] = hex(value(cur.el, k)); }); heat(false); } if (!Object.keys(cur.hot.props).length) cur.hot = null; }
    lay(cur, props);
    // 간격은 다른 값을 입힌 모습에서 잰다.
    for (const k of GAPS) if (props[k]) { paint(); const s = k.slice(1);
      if (!(k in cur.props)) { const n = bare(() => near(cur.el, s)); cur.from[k] = n.px + "px"; cur.by[k] = n.by; cur.kin[k] = cur.same.filter((e) => near(e, s).kin === n.kin); }
      const got = solve(cur.el, s, parseFloat(props[k])); if (got) { cur.props[k] = got.margin; cur.show[k] = got.px + "px"; } else { cur.stuck = k; if (!(k in cur.props)) delete cur.by[k]; } } };
  // 옮긴 자리에서는 간격의 전 값과 그것을 만든 값이 달라지므로 다시 잰다.
  const carry = (props) => { const gaps = {}; for (const k of GAPS) if (k in cur.props) { gaps[k] = cur.show[k]; for (const m of [cur.props, cur.from, cur.show, cur.by, cur.kin]) delete m[k]; } return { ...props, ...gaps }; };
  const drop = () => { hint([]); if (cur && hovering) heat(false); if (cur) layers.splice(layers.indexOf(cur), 1); if (held) layers.push(held); cur = held = null; ring?.remove(); ring = null; peek = false; ruling = null; measure(); };
  return {
    // id 는 이어서 고칠 첨부. 그 층을 걷어 두고 처음 값부터 다시 재며, 취소하면 되돌려 놓는다.
    start(id) { if (!window.__abPicked?.isConnected) return null; if (cur) drop(); down = []; held = (id && layers.find((l) => l.id === id)) || null; if (held) { layers.splice(layers.indexOf(held), 1); paint(); } const kept = held; begin(window.__abPicked); return kept ? soon() : read(); },
    // 요소를 화면 높이의 a~b(0~1) 안으로 굴려 옮긴다. 더 굴릴 수 없어 남은 거리를 같은 비율로 돌려준다(확대한 페이지는 px 가 다르다).
    room(a, b) { const el = cur?.el; if (!el?.isConnected) return 0; const r = el.getBoundingClientRect(), lo = a * innerHeight + 10, hi = b * innerHeight - 10; if (hi - lo < 40 || (r.top >= lo && r.bottom <= hi) || (r.top <= lo && r.bottom >= hi)) return 0;
      let left = r.height > hi - lo || r.top < lo ? r.top - lo : r.bottom - hi; const root = document.scrollingElement;
      const roll = (p) => { const was = p.scrollTop; p.scrollTo({ top: was + left, behavior: "instant" }); left -= p.scrollTop - was; };
      for (let p = el.parentElement; p; p = p.parentElement) if (p !== root && p !== document.body && /auto|scroll/.test(getComputedStyle(p).overflowY)) roll(p);
      if (root) roll(root); return Math.abs(left) < 1 ? 0 : left / innerHeight; },
    // 값이 null 이면 그 속성을 원래대로 둔다. 다른 속성을 바꿔 따라 변한 값과 섞이지 않게 전 값은 처음 바꿀 때 읽는다.
    set(props) { if (!cur) return null; put("#move" in props && props["#move"] !== (cur.props["#move"] ?? null) ? { ...carry({}), ...props } : props); paint(); return Object.keys(props).some((k) => k[0] === "@") ? soon() : read(); },
    // 마우스를 올린 모습으로 두거나 푼다.
    hover(on) { if (!cur) return null; heat(on); return read(); },
    // 맞출 기준으로 방금 누른 요소의 값.
    like() { const el = window.__abNext; return el?.isConnected && el !== cur?.el ? facts(el) : null; },
    // 이 페이지에서 쓰는 뱃지 모양(많이 쓰는 것부터)과, 이 글의 색으로 만든 기본 모양 둘.
    badges() { if (!cur) return null; const found = new Map(), mine = new Set(layers.flatMap((l) => ("#badge" in l.props ? l.els : [])));
      for (const el of document.body.querySelectorAll("span,div,b,strong,em,small,sup,i,p,a,li,mark,[data-slot=badge]")) { if (el.childElementCount > 2 || mine.has(el) || el === cur.el || el.closest("[data-ab-pin]")) continue; const t = el.textContent.trim(); if (!t || t.length > 16 || !el.getClientRects().length || !pill(el)) continue;
        const css = shape(el), id = [css["background-color"], css.color, css["border-top-width"], css["border-top-color"], css["box-shadow"], css["border-top-left-radius"], css["font-size"], css.height].join(); const one = found.get(id); if (one) { one.n++; continue; }
        const comp = badgeName(el), slot = el.getAttribute("data-slot") === "badge", opts = comp ? Object.entries(compOf(el, comp)?.memoizedProps ?? {}).filter(([k, v]) => plain(v) && /variant|color|tone|size|status|appearance|intent|type|shape/i.test(k)).map(([k, v]) => k + " " + v).join(" · ") : "";
        found.set(id, { n: 1, sure: !!comp || slot, text: t, comp: comp || (slot ? "Badge" : ""), opts, sel: pathTo(el), css: { ...FIT, ...css } }); }
      const list = [...found.values()].sort((a, b) => b.sure - a.sure || b.n - a.n).slice(0, 12), base = list[0]?.css ?? { height: "22px", "border-top-left-radius": "6px", "padding-left": "8px", "padding-right": "8px", "font-size": "12px", "font-weight": "500" }, ink = value(cur.el, "color"), mix = (n) => "color-mix(in srgb, " + ink + " " + n + "%, transparent)";
      const made = (line) => ({ ...FIT, "box-shadow": "none", color: ink, "background-color": line ? "transparent" : mix(12), "font-size": base["font-size"], "font-weight": base["font-weight"], "line-height": "1", height: base.height, "padding-top": "0px", "padding-bottom": "0px", "padding-left": base["padding-left"], "padding-right": base["padding-right"], ...Object.fromEntries(SIDES.flatMap((s) => [["border-" + s + "-width", line ? "1px" : "0px"], ["border-" + s + "-style", "solid"], ["border-" + s + "-color", mix(30)]])), ...Object.fromEntries(CORNERS.map((k) => [k, base["border-top-left-radius"]])) });
      return { ground: ground(cur.el.parentElement), looks: [...list, { n: 0, text: "연하게", comp: "", opts: "", sel: "", css: made(false) }, { n: 0, text: "테두리만", comp: "", opts: "", sel: "", css: made(true) }] }; },
    // 떠나기 전 부모와 형제(page-path.ts 가 선택자를 셀 때 쓴다).
    up: (n) => shifts.find((s) => s.el === n)?.home, kids: (p) => (shifts.length ? [...p.childNodes].flatMap((c) => { const s = c.nodeType === 8 ? shifts.find((s) => s.hole === c) : null; return s ? [s.el] : c.nodeType === 1 && !shifts.some((s) => s.el === c) ? [c] : []; }) : undefined),
    // 나란한 것들 사이에서 한 칸(-1·1) 또는 끝(-2·2)까지 옮긴다.
    go(way) { if (!cur?.unit.parentElement) return null; const p = cur.unit.parentElement; if (flipped(p)) way = -way; const list = rest(p, cur.unit), i = ahead(list, cur.unit), j = way === -2 ? 0 : way === 2 ? list.length : Math.min(list.length, Math.max(0, i + way)); if (j !== i || Math.abs(way) === 2) { put(carry({ "#move": spotOf(p, list, j) })); paint(); } return read(); },
    // 옮길 곳을 페이지에서 고른다. drag 면 누른 채 끌던 것이라 놓는 곳이 그 자리다. 그만두면 false.
    aim(drag) { window.__abPickCancel?.(); if (!cur) return false; return new Promise((resolve) => { const line = document.createElement("div"), tip = document.createElement("div"); let quit = false;
      for (const d of [line, tip]) { d.setAttribute("data-ab-pin", "aim"); d.setAttribute("aria-hidden", "true"); d.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;display:none;background:#3b82f6;" + (d === line ? "border-radius:2px;box-shadow:0 0 0 1px rgba(255,255,255,.7)" : "padding:3px 8px;border-radius:6px;color:#fff;font:600 11px/16px -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap"); document.documentElement.append(d); }
      const show = (e) => { if (drag && !e.buttons) return finish(false); const to = landing(e.clientX, e.clientY); for (const d of [line, tip]) d.style.display = to ? "block" : "none"; if (!to) return; const v = spotOf(to.p, to.list, to.j, to.end), [x, y, w, h] = to.line ?? [to.r.left, to.r.top, to.r.width, to.r.height];
        Object.assign(line.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px", opacity: to.line ? 1 : 0.25 }); tip.textContent = v ? JSON.parse(v).say + "으로".slice(/[뒤]$/.test(JSON.parse(v).say) ? 1 : 0) : "원래 자리"; Object.assign(tip.style, { left: Math.max(4, Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 4)) + "px", top: Math.max(4, Math.min(e.clientY + 16, innerHeight - tip.offsetHeight - 4)) + "px" }); };
      const stop = (e) => { e.preventDefault(); e.stopPropagation(); }, mute = (e) => e.stopPropagation();
      const land = (e) => { const to = landing(e.clientX, e.clientY); if (!to) return drag && finish(false); put(carry({ "#move": spotOf(to.p, to.list, to.j, to.end) })); paint(); finish(read()); };
      const click = (e) => { stop(e); if (!drag) land(e); }, up = (e) => { stop(e); if (drag) land(e); }, key = (e) => { if (e.key === "Escape") { stop(e); finish(false); } };
      const on = [["mousemove", show], ["click", click], ["mouseup", up], ["keydown", key], ...["mousedown", "dblclick", "auxclick"].map((t) => [t, stop]), ...["pointerdown", "pointerup", "touchstart", "touchend"].map((t) => [t, mute])];
      const finish = (v) => { if (quit) return; quit = true; window.__abPickCancel = null; line.remove(); tip.remove(); document.documentElement.style.cursor = ""; for (const [t, f] of on) if (t !== "click" || !drag) removeEventListener(t, f, true); if (drag) setTimeout(() => removeEventListener("click", click, true), 60); resolve(v); };
      window.__abPickCancel = () => finish(false); for (const [t, f] of on) addEventListener(t, f, { capture: true, passive: false }); document.documentElement.style.cursor = drag ? "grabbing" : "copy"; }); },
    // 상자 안의 i 번째 묶음을 한꺼번에 고른다. on 이 아니면 어디인지 짚기만 한다(-1 이면 걷는다).
    group(i, on) { const one = cur?.flock[i], box = cur?.el; if (!on || !one) { hint(one?.els ?? []); return null; } const r = ring; ring = null; layers.splice(layers.indexOf(cur), 1); paint(); ring = r; begin(one.els[0]); gather(one, box); return soon(); },
    // 이어서 고칠 때 그 묶음을 다시 잡는다.
    scoped({ sel, label }) { let box; try { box = document.querySelector(sel); } catch {} const one = cur && box && flock(box).find((f) => f.label === label && f.els.includes(cur.el)); if (one) gather(one, box); return cur && read(); },
    all(on) { if (!cur) return null; cur.els = on ? cur.same : [cur.el]; paint(); return soon(); },
    rule(side) { ruling = side; measure(); },
    peek(on) { peek = on; paint(); },
    move(out) { if (!cur || (out ? !cur.el.parentElement : !down.length)) return null; if (hovering) heat(false); const el = out ? cur.el.parentElement : down.pop(); if (out) down.push(cur.el); const r = ring; ring = null; layers.splice(layers.indexOf(cur), 1); paint(); ring = r; begin(el); return soon(); },
    colors(prop) { const names = new Set(), scan = (rules) => { for (const r of rules) { if (r.cssRules && !r.selectorText) { try { scan(r.cssRules); } catch {} } else if (r.style && /(^|,)\\s*(:root|:host|html|body|\\.dark|\\.light|\\[data-)/.test(r.selectorText ?? "")) for (const k of r.style) if (k.startsWith("--")) names.add(k); } };
      for (const s of document.styleSheets) { try { scan(s.cssRules); } catch {} }
      const cs = getComputedStyle(cur?.el ?? document.documentElement), want = prop === "color" ? /text|fg|foreground|content|label|(^|-)ink(-|$)/i : prop === "background-color" ? /bg|background|surface|fill/i : /border|line|stroke|divider|outline/i;
      const out = []; for (const n of names) { const v = cs.getPropertyValue(n).trim(); if (v && !/^[\\d.]+$/.test(v) && CSS.supports("color", v)) { const h = hex(v); if (h) out.push({ name: n, hex: h }); } }
      const fit = (c) => (want.test(c.name) ? 0 : 1); return out.sort((a, b) => fit(a) - fit(b)).slice(0, 120); },
    // swapped 가 아니면 고치던 첨부도 그대로 남아 있다. made 는 정한 값이다. 올려서 미리 보기만 한 값은 뺀다.
    commit(id, swapped, made) { if (!cur) return; const l = cur, shown = { ...l.show, ...Object.fromEntries(Object.entries(l.hot?.show ?? {}).map(([k, v]) => ["^" + k, v])) }, keys = [...Object.keys(l.props), ...Object.keys(l.hot?.props ?? {}).map((k) => "^" + k)]; put({ ...Object.fromEntries(keys.filter((k) => !(k in made)).map((k) => [k, null])), ...Object.fromEntries(Object.entries(made).filter(([k, v]) => !keys.includes(k) || shown[k] !== v)) }); if (hovering) heat(false); if (held && !swapped) layers.push(held); held = null; if (!Object.keys(l.props).length && !l.hot) { drop(); return paint(); } l.id = id; cur = null; ring?.remove(); ring = null; peek = false; ruling = null; hint([]); measure(); paint(); },
    cancel() { drop(); paint(); },
    // 보낸 뒤 확인할 때: 조절한 값과 지금 값이 다른 속성 [속성, 지금 값]
    check(want) { const el = window.__abReview; if (!el) return null; const hot = want.filter(([k]) => k[0] === "^"); if (hot.length && !hovering) return [...this.check(want.filter(([k]) => k[0] !== "^")), ...still(() => { mark(el, true); const off = this.check(hot.map(([k, v]) => [k.slice(1), v])); mark(el, false); return off.map(([k, now]) => ["^" + k, now]); })]; return want.map(([k, v]) => { if (k === "#gone") return [k, "아직 있음", !el.isConnected]; if (k === "#fit") return [k, Math.round(el.getBoundingClientRect().width) + "px", fitted(el, v)]; if (k === "#dir") { const now = dirOf(el); return [k, now || "모름", now === v]; } if (k === "#align") { const now = alignOf(el); return [k, now, !now || now === v]; } if (k === "#tip") { const now = tipOf(el); return [k, now, now === v || now === "있음"]; } if (k === "#move") { const u = whole(el), list = rest(u.parentElement, u), i = ahead(list, u), { near: [a, b] } = JSON.parse(v); return [k, hereOf(list, i), a ? called(list[i - 1]) === a || (!!b && called(list[i]) === b) : b ? called(list[i]) === b || i === 0 : true]; } if (ICONS.includes(k)) { const now = iconNow(el, k); return [k, now, now === JSON.parse(v)[0]]; }
      // 고친 코드에서는 뱃지가 글을 감싼 바깥이거나 안쪽일 수 있다.
      if (k === "#badge") { const css = badgeCss(v), t = words(el), near = [el, ...el.querySelectorAll("*"), el.parentElement, el.parentElement?.parentElement].filter((e) => e && words(e) === t), off = near.map((e) => badgeFit(css, e)).sort((a, b) => a.length - b.length)[0] ?? []; return [k, off.length ? "견본과 다름: " + off.join("·") : "맞음", !off.length]; } if (k[0] === "@" || k[0] === "#") { const now = k[0] === "@" ? option(el, k) : textOf(el)?.nodeValue.trim() ?? words(el); return [k, now, now === v]; }
      if (k[0] === "~") { const now = near(el, k.slice(1)).px; return [k, now + "px", Math.abs(now - parseFloat(v)) <= 1]; } const now = COLORS.includes(k) ? hex(value(el, k)) || "투명" : value(el, k); return [k, now, now === v || Math.abs(parseFloat(now) - parseFloat(v)) <= 0.6]; }).filter((r) => !r[2]).map((r) => [r[0], r[1]]); },
    keep(ids) { for (let i = layers.length - 1; i >= 0; i--) if (layers[i] !== cur && !ids.includes(layers[i].id)) layers.splice(i, 1); if (held && !ids.includes(held.id)) held = null; paint(); },
  };
})())`;

const call = (method: string, ...args: unknown[]) => `${PAGE_JS}.${method}(${args.map((a) => JSON.stringify(a)).join(",")})`;
export const tuneCommitJs = (id: string, swapped: boolean, made: Record<string, string>) => `window.__abTune && window.__abTune.commit(${JSON.stringify(id)}, ${swapped}, ${JSON.stringify(made)})`;
/** 확인 중인 요소(__abReview)에서 조절한 값과 다른 것. */
export const tuneCheckJs = (want: readonly TuneWant[]) => call("check", want);
/** 맞출 기준으로 누른 요소(__abNext)의 값(TuneOther.seen). */
export const tuneLikeJs = call("like");
/** 고르는 요소를 화면 높이의 a~b(0~1) 안으로 옮긴다. */
export const tuneRoomJs = (a: number, b: number) => `window.__abTune ? window.__abTune.room(${a}, ${b}) : 0`;
/** 바꾼 모습을 잠시 원래대로 두거나 다시 입힌다. */
export const tunePeekJs = (on: boolean) => `window.__abTune && window.__abTune.peek(${on})`;
export const tuneCancelJs = "window.__abTune && window.__abTune.cancel()";
/** 작성창에 남은 첨부의 바꾼 모습만 둔다. */
export const tuneKeepJs = (ids: string[]) => `window.__abTune && window.__abTune.keep(${JSON.stringify(ids)})`;

/** 그림자 단계. Tailwind 의 값이고, 계산된 값과 견주려고 브라우저가 돌려주는 꼴로 적는다. */
const SHADOWS: [string, string][] = [
  ["없음", "none"],
  ["sm", "rgba(0, 0, 0, 0.1) 0px 1px 3px 0px, rgba(0, 0, 0, 0.1) 0px 1px 2px -1px"],
  ["md", "rgba(0, 0, 0, 0.1) 0px 4px 6px -1px, rgba(0, 0, 0, 0.1) 0px 2px 4px -2px"],
  ["lg", "rgba(0, 0, 0, 0.1) 0px 10px 15px -3px, rgba(0, 0, 0, 0.1) 0px 4px 6px -4px"],
  ["xl", "rgba(0, 0, 0, 0.1) 0px 20px 25px -5px, rgba(0, 0, 0, 0.1) 0px 8px 10px -6px"],
  ["2xl", "rgba(0, 0, 0, 0.25) 0px 25px 50px -12px"],
];

/** 조절한 최종값 [속성, 값]. 색은 #rrggbb. */
export type TuneWant = [string, string];
/** 다시 채울 값(페이지 변수 이름은 그대로)과 같은 모양 모두에 입혔는지. */
export type TuneRedo = { props: Record<string, string>; all: boolean; like?: TuneLike; scope?: { sel: string; label: string } };
/** 「다른 요소에 맞추기」 의 기준: 사람이 읽을 이름, 선택자, 그 요소의 값. */
export type TuneLike = { label: string; selector: string; to: Record<string, string> };
/** 옮길 자리: 기준 요소의 선택자와 그 앞·뒤·안, 사람이 읽을 자리, 양옆에 올 것, 오른쪽 끝까지 미는지, 다른 상자인지, 표의 열인지, 글을 감싼 어느 태그째로인지. */
type MoveTo = { sel: string; at: "before" | "after" | "in"; say: string; near: [string, string]; end: boolean; far: boolean; col: boolean; wrap: string };
/** 뱃지로 바꾼 모습: 사람이 읽을 이름, 입힐 CSS, 견본의 컴포넌트·옵션·선택자(기본 모양이면 빈 글). off 면 뱃지 모양을 뺀 것. */
type BadgeTo = { say: string; css: Record<string, string>; comp: string; opts: string; sel: string; off?: boolean };
type BadgeLook = Omit<BadgeTo, "say" | "off"> & { n: number; text: string };
/** 자리는 여백·정렬로 구현되므로 값으로 견주지 않는다. */
const wantsOf = (changes: TuneState["changes"]): TuneWant[] => (changes.some((c) => c[0] === "#gone") ? [["#gone", GONE, GONE]] as TuneState["changes"] : changes).filter((c) => !/^\^?translate$/.test(c[0])).map((c) => [c[0], c[3] ?? c[2]]);
/** 없애기의 값. */
const GONE = "없앰";
/** 사람이 읽을 속성 이름. */
export const propName = (prop: string): string => (prop[0] === "^" ? `올렸을 때 ${propName(prop.slice(1))}` : prop === "#text" ? "글" : prop === "#move" ? "순서" : prop === "#badge" ? "뱃지" : prop === "#gone" ? "없애기" : prop === "#fit" ? "너비" : prop === "#dir" ? "배치" : prop === "#align" ? "글 정렬" : prop === "#tip" ? "툴팁" : prop === "min-width" ? "최소 너비" : prop[0] === "#" ? { "#icon": "아이콘", "#icon-before": "앞 아이콘", "#icon-after": "뒤 아이콘" }[prop]! : prop[0] === "~" ? `${{ top: "위", right: "오른쪽", bottom: "아래", left: "왼쪽" }[prop.slice(1)]} 간격` : prop[0] === "@" ? prop.split(".").at(-1)! : prop === "border-top-left-radius" ? "border-radius" : prop === "border-top-color" ? "border-color" : prop);

/** 컴포넌트의 디자인 시스템 이름. 묶음 부품의 함수 이름(TabsRoot)은 쓰는 이름(XxTabs.Root)으로, 타입만 바꿔 내보낸 것(LinkImpl)은 XxLink 로. 디자인 시스템이 없으면 그대로다. */
const compName = (name: string) => (!SYSTEM || name.startsWith(SYSTEM.prefix) ? name : /Impl$/.test(name) ? SYSTEM.prefix + name.slice(0, -4) : name.replace(/^([A-Z][a-z0-9]*)(?=[A-Z])/, `${SYSTEM.prefix}$1.`));
/** 상자 안 묶음의 이름. 컴포넌트면 함수 이름 앞에 @ 가 붙어 온다. */
const herdName = (label: string) => (label[0] === "@" ? compName(label.slice(1)) : label);
/** 넘기지 않은 옵션의 기본값. 타입에서 읽은 뒤 채운다(`@컴포넌트.옵션` → 값의 JSON). */
const defaults = new Map<string, string>();
/** 사람이 읽을 값. 옵션은 JSON 을 풀고, 넘기지 않은 것은 「기본(32)」. */
export const shownValue = (prop: string, value: string): string => {
  if (prop[0] === "^") return shownValue(prop.slice(1), value);
  if (prop.startsWith("#icon")) return value[0] === "[" ? (JSON.parse(value) as [string])[0] : value || "없음";
  if (prop === "#tip") return value ? `「${value}」` : "없음";
  if (prop === "#badge") return value[0] === "{" ? (JSON.parse(value) as BadgeTo).say : value;
  if (prop === "#move") return value[0] === "{" ? (JSON.parse(value) as MoveTo).say : value;
  if (prop === "box-shadow") return SHADOWS.find((s) => s[1] === value)?.[0].replace(/^(?=[a-z\d])/, "shadow-") ?? value;
  if (prop[0] !== "@") return value;
  const def = defaults.get(prop);
  return value === "null" ? (def ? `기본(${JSON.parse(def)})` : "기본") : String(JSON.parse(value));
};
/** 정한 값이 기본값이라 코드에서 뺀 것도 값대로 바뀐 것이다. */
export const isDefault = (prop: string, now: string, want: string) => now === "null" && defaults.get(prop) === want;

const px = (value: string) => Math.round(parseFloat(value) * 100) / 100 || 0;
const SIDES = ["top", "right", "bottom", "left"];

/** 네 쪽 값을 CSS 줄임꼴로. */
const short = ([top, right, bottom, left]: string[]) => (top === bottom && right === left ? (top === right ? top : `${top} ${right}`) : `${top} ${right} ${bottom} ${left}`);

/** 요청에 붙는 조절 줄의 첫머리. */
export const TUNE_LEAD = "바로 조절: ";

const HUES = ["회색", "빨강", "주황", "노랑", "초록", "파랑", "보라", "분홍"];
/** 말로 부르는 색 이름. 어두운 색은 HSL 채도가 부풀어 검정이 파랑이 되므로 OKLCH 의 채도로 본다. 투명한 회색은 바탕 없이는 색이 져 보여 이름을 먼저 믿는다. */
export function hueOf({ name, hex }: PageColor): string {
  if (/(^|-)(neutral|gray|grey|slate|zinc|stone)(-|$)/.test(name)) return "회색";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
  const [l, m, s] = [0.4122 * r + 0.5363 * g + 0.0515 * b, 0.2119 * r + 0.6807 * g + 0.1074 * b, 0.0883 * r + 0.2817 * g + 0.63 * b].map(Math.cbrt);
  const light = 0.2105 * l + 0.7936 * m - 0.0041 * s;
  const [x, y] = [1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  // 옅은 바탕색은 채도가 아주 낮아도 색으로 보인다.
  if (Math.hypot(x, y) < (light > 0.95 ? 0.008 : light > 0.85 ? 0.014 : light > 0.5 ? 0.05 : 0.045)) return "회색";
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return hue < 10 || hue >= 322 ? "분홍" : hue < 33 ? "빨강" : hue < 79 ? "주황" : hue < 112 ? "노랑" : hue < 200 ? "초록" : hue < 283 ? "파랑" : "보라";
}

/** 조절 줄을 뺀, 사용자가 쓴 요청. */
export const plainNote = (note: string) => note.split("\n").filter((line) => !line.startsWith(TUNE_LEAD)).join("\n");

/** 바꾼 값을 한 줄로. 네 쪽을 다 바꿨으면 묶어 쓴다. */
export function tuneLine({ changes, all, same, by, scope }: Pick<TuneState, "changes" | "all" | "same" | "by" | "scope">, like?: TuneLike, brief = false): string {
  const every = !all ? "" : scope ? `${scope.sel} 안의 ${herdName(scope.label).replace(" 같은 글", " 와 모양이 같은 글")} ${same}개 모두` : `같은 모양 ${same}개 모두`;
  // 값을 바꾸지 않아도 여럿을 고른 것은 말해 준다.
  if (!changes.length) return scope && every ? `${TUNE_LEAD}대상은 ${every}` : "";
  // 마우스를 올렸을 때의 값은 평소 값 뒤에 따로 묶어 쓴다.
  const hot = changes.filter((c) => c[0][0] === "^");
  if (hot.length) {
    const calm = tuneLine({ changes: changes.filter((c) => c[0][0] !== "^"), all, same, by, scope }, like, brief);
    const line = tuneLine({ changes: hot.map(([k, ...rest]) => [k.slice(1), ...rest]), all, same, by, scope }, undefined, brief).slice(TUNE_LEAD.length);
    return `${calm ? `${calm} / ` : TUNE_LEAD}올렸을 때(hover) ${line}`;
  }
  const left = new Map(changes.map((c) => [c[0], c]));
  const out: string[] = [];
  for (const [box, tail] of [["padding", ""], ["border", "-width"]]) {
    const four = SIDES.map((s) => left.get(`${box}-${s}${tail}`));
    if (!four.every((c) => c)) continue;
    out.push(`${box}${tail} ${short(four.map((c) => c![1]))} → ${short(four.map((c) => c![2]))}`);
    for (const s of SIDES) left.delete(`${box}-${s}${tail}`);
  }
  const text = left.get("#text");
  // 없앨 것이면 다른 값은 뜻이 없다.
  const cut = left.get("#gone");
  if (cut) return `${TUNE_LEAD}${cut[1] || "이 요소를"} 없앰${every && ` (${every})`}`;
  if (text) (out.push(`글 「${text[1]}」 → 「${text[2]}」`), left.delete("#text"));
  const badge = left.get("#badge");
  if (badge) {
    const { say, css, comp, opts, sel, off } = JSON.parse(badge[2]) as BadgeTo;
    const size = `높이 ${px(css.height)} · 좌우 여백 ${px(css["padding-left"])} · 모서리 ${px(css["border-top-left-radius"]) >= px(css.height) / 2 && px(css["border-top-left-radius"]) >= 8 ? "완전히 둥글게" : px(css["border-top-left-radius"])} · 글자 ${px(css["font-size"])}/${css["font-weight"]} · 너비는 글만큼(w-fit)`;
    out.push(brief ? `뱃지 ${say}` : off ? "뱃지 모양을 빼고 글로(바탕·테두리·안쪽 여백 없앰)" : sel ? `뱃지로: ${say} 와 같게(${[comp && `${comp} 컴포넌트`, opts, `견본 ${sel}`, size].filter(Boolean).join(", ")})` : `뱃지로: ${say === "연하게" ? "글자색을 12% 깐 바탕" : "바탕 없이 글자색 30% 테두리 1px"}, ${size}`);
    left.delete("#badge");
  }
  const move = left.get("#move");
  if (move) {
    const { sel, at, say, near, far, col, wrap } = JSON.parse(move[2]) as MoveTo;
    const beside = say === "맨 앞" ? near[1] && `${near[1]} 앞` : say === "맨 뒤" || say === "오른쪽 끝" ? near[0] && `${near[0]} 뒤` : "";
    const notes = [beside, far && `다른 상자로 옮김, 기준 요소 ${sel} 의 ${{ before: "앞", after: "뒤", in: "안" }[at]}`, wrap && !col && `감싼 ${wrap} 째로`].filter(Boolean).join(", ");
    out.push(`${col ? "열 순서" : "순서"} ${move[1]} → ${say}${notes && !brief ? `(${notes})` : ""}`);
    left.delete("#move");
  }
  const tip = left.get("#tip");
  const pinned = left.has("#icon-before") || left.has("#icon-after");
  for (const [prop, from, to] of [...left.values()].filter((c) => c[0].startsWith("#icon"))) {
    out.push(brief ? `${propName(prop)} ${shownValue(prop, to)}` : prop === "#icon" ? `아이콘 ${from ? `${from} → ` : ""}${shownValue(prop, to)}(lucide)${from ? "" : " 로 바꿈"}` : `${prop === "#icon-before" ? "앞" : "뒤"}에 아이콘 ${shownValue(prop, to)}(lucide) 추가`);
    left.delete(prop);
  }
  if (tip) {
    out.push(tip[1] ? `툴팁 「${tip[1]}」 → 「${tip[2]}」` : `툴팁 「${tip[2]}」${brief ? "" : ` 추가(${pinned ? "붙인 아이콘에" : "마우스를"} 올리면 보임)`}`);
    left.delete("#tip");
  }
  for (const [prop, from, to] of [...left.values()].filter((c) => c[0][0] === "@")) {
    out.push(`${compName(prop.slice(1).split(".")[0])} ${propName(prop)} ${shownValue(prop, from)} → ${shownValue(prop, to)}`);
    left.delete(prop);
  }
  for (const [prop, from, to, shown] of left.values()) {
    if (prop === "translate") {
      const [x0, y0] = from.split(" ").map(Number);
      const [x1, y1] = to.split(" ").map(Number);
      const move = [x1 - x0 && `${x1 > x0 ? "오른쪽" : "왼쪽"}으로 ${Math.abs(x1 - x0)}px`, y1 - y0 && `${y1 > y0 ? "아래로" : "위로"} ${Math.abs(y1 - y0)}px`].filter(Boolean);
      out.push(`자리 ${move.join("·")}`);
    } else if (prop[0] === "~") out.push(`${propName(prop)} ${from.replace("px", "")} → ${to.replace("px", "")}${by[prop] && !brief ? `(지금은 ${by[prop]})` : ""}`);
    else out.push(`${propName(prop)} ${shownValue(prop, from)} → ${shownValue(prop, to)}${shown ? `(${shown})` : ""}`);
  }
  const matched = !brief && like && changes.some((c) => like.to[c[0]] === c[2]) ? `. 맞춘 기준: ${like.label}${like.selector && ` (${like.selector})`}` : "";
  return `${TUNE_LEAD}${out.join(", ")}${every && ` (${every})`}${matched}`;
}

/** 요소 정보에 붙이는 설명. 「바로 조절」 값을 받은 세션이 무엇을 할지 알게 한다. */
export const TUNE_NOTE =
  `tune: 「바로 조절」은 사용자가 이 화면에서 값을 바꿔 보고 정한 최종값입니다. 다시 묻지 말고 그대로 코드에 반영하되 프로젝트의 토큰·유틸리티 클래스로 씁니다. \`${SYSTEM?.prefix ?? ""}Button size 32 → 28\` 처럼 컴포넌트 이름이 붙은 값은 그 컴포넌트에 넘길 옵션입니다. 「맞춘 기준」이 있으면 그 요소와 같은 토큰·옵션을 씁니다. 「위 간격 24 → 12」 는 그 요소와 옆 요소(또는 감싼 상자) 사이에 보이는 거리이고, 괄호 안은 지금 그 거리를 만드는 값입니다. 그중 알맞은 것을 고쳐 보이는 거리를 맞추고 음수 margin 은 쓰지 않습니다. 「아이콘 …(lucide)」 는 lucide-react 의 아이콘 이름이고, 컴포넌트에 아이콘을 받는 옵션이 있으면 그것으로 넣습니다. 「순서 「a」 뒤 → 「b」 앞」 은 그 요소를 옮긴 자리입니다. 배열·JSX 의 순서를 바꾸고(「열 순서」 는 표의 열 정의), CSS order 로 때우지 않습니다. 「뱃지로: 「a」 와 같게(… 컴포넌트 …)」 는 글을 그 견본과 같은 뱃지로 바꾸라는 뜻입니다. 견본이 쓰는 컴포넌트와 옵션으로 그리고 색·여백을 손으로 옮겨 적지 않습니다. 컴포넌트 이름이 없으면 그 프로젝트의 뱃지 컴포넌트에서 가장 가까운 것을 씁니다. 「이 요소를 없앰」·「… 열을 모두 없앰」 은 그것을 그리는 코드를 지우라는 뜻입니다. 화면에서는 감추기만 한 것이니 CSS 로 감추지 말고 코드에서 빼고, 그것만 쓰던 상태·함수·import 도 정리합니다. 「너비 320px → 꽉 채움」 은 감싼 상자의 남는 자리를 모두 쓰라는 뜻(w-full·flex-1)이고 「내용만큼」 은 w-fit 입니다. 고정 px 로 적지 않습니다. 「배치 가로 → 세로」 는 안에 든 것이 늘어서는 방향입니다. 「툴팁 「…」 추가」 는 그 프로젝트의 툴팁 컴포넌트${SYSTEM ? `(${SYSTEM.name} 면 ${SYSTEM.prefix}Tooltip 의 content)` : ""}로 답니다. title 속성으로 때우지 않고, 글은 적힌 그대로 씁니다. 「글 정렬 왼쪽 → 가운데」 는 그 상자 안에서 글이 놓이는 자리입니다. 「올렸을 때(hover)」 뒤의 값은 마우스를 올린 동안의 모습이니 평소 값은 두고 hover 스타일만 고칩니다. theme 줄이 있으면 색·그림자는 그 테마에서 본 값입니다. 두 테마의 값을 함께 가진 토큰이 있으면 그것을 쓰고, 없으면 그 테마에만 적용합니다. 「자리」 이동은 translate 로 미리 본 것이니 여백·정렬로 구현합니다.`;

/* ---------- 입력칸 안의 조절 판 ---------- */

type Ev = { key?: string; detail?: number; shiftKey?: boolean; isComposing?: boolean; clientX: number; pointerId: number; button?: number; preventDefault(): void; stopPropagation(): void };
export interface Dom {
  style: { cssText: string; setProperty(name: string, value: string): void; display: string };
  textContent: string | null;
  innerHTML: string;
  value: string;
  title: string;
  type: string;
  disabled: boolean;
  className: string;
  readonly clientWidth: number;
  scrollTop: number;
  querySelectorAll(selector: string): ArrayLike<Dom> & Iterable<Dom>;
  getBoundingClientRect(): { top: number; height: number };
  appendChild(child: Dom): void;
  before(node: Dom): void;
  after(node: Dom): void;
  replaceChildren(...children: Dom[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: Ev) => void): void;
  setPointerCapture(id: number): void;
  select(): void;
  blur(): void;
  scrollIntoView(at: { block: "nearest" }): void;
  focus(): void;
}
declare const document: { createElement(tag: string): Dom; activeElement: unknown };
declare const ResizeObserver: new (seen: () => void) => { observe(el: Dom): void };
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;

const h = (tag: string, className: string, text?: string, title?: string) => {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  if (title) {
    el.title = title;
    el.setAttribute("aria-label", title);
  }
  return el;
};

export const TUNE_CSS = `
.abt{flex:0 1 auto;min-height:88px;overflow:auto;overscroll-behavior:contain;margin-right:-4px;padding-right:4px;display:grid;grid-auto-rows:max-content;align-content:start;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:4px 20px;font-size:12px}
.abt+.abt-row{flex-shrink:0}
.abt-row{display:flex;align-items:center;gap:4px;min-width:0;min-height:26px}
.abt-name{flex:0 0 36px;white-space:nowrap;color:var(--ab-muted)}
.abt-f{display:flex;align-items:center;flex:1 1 80px;min-width:0;max-width:132px;height:26px;border:1px solid var(--ab-line);border-radius:6px;background:var(--ab-bg);box-sizing:border-box;overflow:hidden}
.abt-f:hover,.abt-f:focus-within{border-color:var(--ab-muted)}
.abt-f.on{border-color:var(--ab-accent)}
.abt-k{flex:none;padding:0 2px 0 6px;line-height:24px;color:var(--ab-muted);cursor:ew-resize;user-select:none;touch-action:none}
.abt-f.on .abt-k{color:var(--ab-accent);font-weight:600}
.abt-f input{flex:1 1 0;min-width:0;width:0;height:24px;padding:0;border:0;background:transparent;color:var(--ab-fg);font:inherit;font-variant-numeric:tabular-nums;text-align:center;outline:none}
.abt-s{flex:none;display:flex}
.abt-s button{width:20px;height:24px;padding:0;border:0;background:transparent;color:var(--ab-muted);font:500 14px/22px -apple-system,BlinkMacSystemFont,sans-serif;cursor:pointer;touch-action:none;user-select:none}
.abt-s button:first-child{border-left:1px solid var(--ab-line)}
.abt-s button:hover{background:var(--ab-hover);color:var(--ab-fg)}
.abt-b{flex:none;height:26px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--ab-muted);font:inherit;cursor:pointer;white-space:nowrap}
.abt-b:hover:not(:disabled){background:var(--ab-hover);color:var(--ab-fg)}
.abt-b:disabled{opacity:.4;cursor:default}
.abt-b[aria-pressed=true]{background:var(--ab-hover);color:var(--ab-fg)}
.abt-b:focus-visible,.abt-c:focus-visible,.abt-w:focus-visible{outline:2px solid var(--ab-accent);outline-offset:1px}
.abt-c{flex:none;white-space:nowrap;display:flex;align-items:center;gap:6px;height:26px;padding:0 8px 0 5px;border:1px solid var(--ab-line);border-radius:6px;background:var(--ab-bg);color:var(--ab-fg);font:inherit;cursor:pointer}
.abt-c:hover{border-color:var(--ab-muted)}
.abt-c.on{border-color:var(--ab-accent)}
.abt-c i,.abt-w{flex:none;width:16px;height:16px;box-sizing:border-box;border:1px solid rgba(128,128,128,.45);border-radius:4px}
.abt-pal{grid-column:1/-1;display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--ab-line);border-radius:8px;background:var(--ab-bg)}
.abt-i{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:0;border-radius:6px;background:none;color:var(--ab-fg);cursor:pointer}
.abt-i:hover{background:var(--ab-hover)}
.abt-g{display:inline-flex;align-items:center;min-height:30px;padding:3px;border:0;border-radius:8px;background:none;font:inherit;cursor:pointer}
.abt-g:hover{box-shadow:inset 0 0 0 1px var(--ab-accent)}
.abt-g[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--ab-accent)}
.abt-g span{pointer-events:none}
.abt-badges{padding:4px;border-radius:8px}
.abt-grid{display:flex;flex-wrap:wrap;gap:4px;max-height:96px;overflow:auto}
.abt-w{width:22px;height:22px;padding:0;cursor:pointer}
.abt-w:hover{transform:scale(1.15)}
.abt-pal input[type=color]{width:36px;height:26px;padding:0;border:1px solid var(--ab-line);border-radius:6px;background:transparent;cursor:pointer}
.abt-t{flex:1;min-width:0;height:26px;padding:0 8px;border:1px solid var(--ab-line);border-radius:6px;background:var(--ab-bg);color:var(--ab-fg);font:inherit;box-sizing:border-box;outline:none}
.abt-t:hover,.abt-t:focus{border-color:var(--ab-muted)}
.abt-t.on{border-color:var(--ab-accent)}
.abt-opts{grid-column:1/-1;display:grid;grid-template-columns:inherit;gap:4px 20px;padding-bottom:6px;margin-bottom:2px;border-bottom:1px solid var(--ab-line)}
.abt-opts:empty{display:none}
.abt-comp{grid-column:1/-1;color:var(--ab-fg);font-weight:600;line-height:20px}
.abt-folds{grid-column:1/-1;gap:4px}
.abt-o[aria-expanded=true]{border-color:var(--ab-muted);color:var(--ab-fg)}
.abt-row.opt{align-items:flex-start}
.abt-row.opt .abt-name{flex-basis:44px;line-height:24px}
.abt-list{display:flex;flex-wrap:wrap;gap:2px;min-width:0}
.abt-o{height:24px;padding:0 7px;border:0;border-radius:6px;background:transparent;color:var(--ab-muted);font:inherit;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap}
.abt-o:hover{background:var(--ab-hover);color:var(--ab-fg)}
.abt-o[aria-pressed=true]{background:var(--ab-accent);color:#fff}
.abt-o:disabled{opacity:.35;cursor:default;background:transparent}
.abt-o:focus-visible{outline:2px solid var(--ab-accent);outline-offset:1px}
.abt-o i{display:inline-block;width:10px;height:10px;margin-right:4px;border:1px solid rgba(128,128,128,.45);border-radius:3px;vertical-align:-1px;box-sizing:border-box}
.abt-row.like{grid-column:1/-1}
.abt-row.like .abt-say{flex:0 1 auto;max-width:100%;padding:0 4px;line-height:24px}
.abt-o.pickother,.abt-o.again{border:1px solid var(--ab-line);background:var(--ab-bg);line-height:22px}
.abt-o.again{max-width:100%;overflow:hidden;text-overflow:ellipsis}
.abt-o.again[aria-pressed=true]{border-color:var(--ab-accent);background:var(--ab-accent)}
.abt-row.wrap{flex-wrap:wrap}
.abt-b.abt-open{justify-self:start}
.abt:not(.all)>[data-more=""],.abt:not(.all) .abt-row>[data-more=""],.abt:not(.all)>.abt-opts>[data-more=""]{display:none}
@property --abt-more{syntax:"<length>";inherits:false;initial-value:0px}
@keyframes abt-more{0%,96%{--abt-more:28px}100%{--abt-more:0px}}
.abt{-webkit-mask-image:linear-gradient(#000 calc(100% - var(--abt-more)),transparent);mask-image:linear-gradient(#000 calc(100% - var(--abt-more)),transparent);animation:abt-more linear;animation-timeline:scroll(self)}
.abt.hot [data-when=calm],.abt:not(.hot)>[data-when=hot]{display:none!important}
.abt.aim{display:none}
.abt.cut>:not([data-keep]){display:none!important}
.abt-row.four{display:grid;grid-template-columns:36px minmax(0,132px) minmax(0,132px) auto;justify-content:start}
.abt-row.wrap .abt-say{flex:1 1 200px}
.abt-say{flex:1;min-width:0;color:var(--ab-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`;

/** 좁은 탭에서 줄을 다 폈는지. 앱을 다시 불러올 때까지 기억한다. */
let unfolded = false;
const OPEN_KEY = "ab-browser:tune";
export const tuneOpen = () => localStorage?.getItem(OPEN_KEY) !== "off";
const GRID_KEY = "ab-browser:tune-grid";
const APART_KEY = "ab-browser:tune-apart";
export const saveTuneOpen = (open: boolean) => localStorage?.setItem(OPEN_KEY, open ? "on" : "off");

/** 맞출 기준으로 누른 요소의 이름·선택자·값. */
export type TuneOther = { label: string; selector: string; seen: Pick<TuneState, "values" | "hex" | "comps" | "text"> | null };

/** 마지막으로 첨부한 요소의 바꾼 값. 「얘도 똑같이」 를 한 번에 하게 다음 요소에 보인다. */
let recent: { at: number; changes: TuneState["changes"] } | null = null;

export interface Tune {
  /** 조절 줄들. 접으면 감춘다. */
  panel: Dom;
  /** 바꾼 값과 원래대로·비교 단추가 있는 줄. */
  sum: Dom;
  /** 요청에 붙일 한 줄. 바꾼 것이 없으면 "". */
  line(): string;
  wants(): TuneWant[];
  redo(): TuneRedo;
  /** 첨부했다. 바꾼 값을 다음 요소에 그대로 줄 수 있게 둔다. */
  kept(): void;
  /** 판을 연 뒤 바꾼 것이 있는지. */
  touched(): boolean;
  undo(): void;
  /** 고른 요소를 페이지에서 끌기 시작했다. 놓는 곳으로 옮긴다. */
  drag(): void;
  /** 맞출 요소를 고르던 중이면 그것만 그만둔다. */
  unaim(): boolean;
  /** 페이지가 바뀌어 요소를 잃었다. 바꾼 값은 두고 조절만 막는다. */
  lost(): void;
  /** 숫자 칸에서 Enter 를 눌렀을 때. 입력칸이 채운다. */
  onEnter: () => void;
  /** 바깥·안쪽 요소로 옮겨 고르는 단추. */
  moves: Dom[];
}

/**
 * run 은 페이지에서 코드를 돌린다. moved 는 고른 요소가 바뀌었을 때 불린다. 바꾼 값이 있거나 이미 붙인 첨부를 고치는 중(edit)이면
 * 「바깥 요소」 는 그 자리를 옮기지 않고 leave 를 불러, 이 요소는 그대로 두고 바깥 요소를 새로 고르게 한다.
 */
export function createTune(run: (code: string) => Promise<unknown>, start: TuneState, moved: () => void, leave: () => void, edit = false, optionsOf: (names: string[]) => Promise<{ name?: string; options: ComponentOption[] }> = async () => ({ options: [] }), other: () => Promise<TuneOther | null> = async () => null, base?: TuneLike, iconsOf: () => Promise<PageIcon[]> = async () => [], aimAt: (code: string | null) => Promise<unknown> = async () => null): Tune {
  let state = start;
  // 끄는 동안 값이 몰리면 마지막 것만 보낸다. 답이 늦게 와도 그사이 바꾼 값을 덮지 않는다.
  let queued: Record<string, string | null> | null = null;
  let busy = false;
  const apply = (next: unknown) => {
    if (!next) return;
    state = next as TuneState;
    for (const [k, , to, shade] of state.changes) if (shade) shades.set(`${k} ${to}`, shade);
    // 간격은 다 맞추지 못할 수 있어 실제로 된 값을 정한 값으로 삼는다.
    if (!queued) for (const k of Object.keys(made)) if (k[0] === "~") {
      const got = state.changes.find((c) => c[0] === k)?.[2];
      got ? (made[k] = got) : delete made[k];
    }
    // 값을 정하면 줄이 생기거나 사라진다. 마우스 아래 단추가 밀리면 되돌리려고 한 번 더 누를 때 다른 것이 눌리므로 그 자리에 둔다.
    const under = [...panel.querySelectorAll("button:hover")].at(-1), top = under?.getBoundingClientRect().top;
    draws.forEach((draw) => draw());
    if (under && top !== undefined && under.getBoundingClientRect().height) panel.scrollTop += under.getBoundingClientRect().top - top;
  };
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queued) {
      const props = queued;
      queued = null;
      const next = await run(call("set", props)).catch(() => null);
      if (!queued) apply(next);
    }
    busy = false;
  };
  const send = (props: Record<string, string | null>) => {
    queued = { ...queued, ...props };
    void pump();
  };
  const ask = (method: string, ...args: unknown[]) => run(call(method, ...args)).then(apply, () => {});
  /** 올린 모습을 고치는 중이면 같은 칸이 올렸을 때의 값(^)을 바꾼다. */
  const keyOf = (prop: string) => (state.hover ? `^${prop}` : prop);
  const changeOf = (prop: string) => state.changes.find((c) => c[0] === keyOf(prop));
  const changed = (prop: string) => !!changeOf(prop);
  const draws: (() => void)[] = [];

  /* 한 단계 되돌리기: 바꾸기 전 모습을 쌓아 둔다. 끌거나 이어서 누르는 동안은 한 단계다(tag 가 같다). 색에 올려 미리 본 것은 넣지 않는다. */
  let like = base;
  /** 정한 값. 올려서 미리 보는 값은 state.changes 에만 있다. */
  let made: Record<string, string> = Object.fromEntries(state.changes.map((c) => [c[0], c[2]]));
  /** 정한 색 변수의 색. 다른 색에 올려 둔 채 첨부해도 정한 색을 적는다. */
  const shades = new Map<string, string>();
  /** 테두리를 넣었다 도로 없앴으면 색은 보이지 않으니 뺀다. */
  const seen = (changes: TuneState["changes"]) => (state.hover || SIDES.some((s) => parseFloat(made[`border-${s}-width`] ?? state.values[`border-${s}-width`])) ? changes : changes.filter((c) => c[0] !== "border-top-color"));
  const chosen = (): TuneState["changes"] => {
    const out: TuneState["changes"] = [];
    for (const c of state.changes) {
      const to = made[c[0]];
      if (to === c[2]) out.push(c);
      else if (to !== undefined && to !== c[1]) out.push([c[0], c[1], to, shades.get(`${c[0]} ${to}`)]);
    }
    // 누르자마자 첨부하면 페이지의 답이 아직 오지 않았다.
    if (busy) for (const [k, to] of Object.entries(made)) {
      const at = k.replace("^", "");
      const from = k === "#text" ? (state.words ?? "") : k[0] === "#" ? ((k === "#icon" && state.glyph) || "") : at in state.hex ? state.hex[at] || "투명" : (state.values[at] ?? "null");
      if (from !== to && !state.changes.some((c) => c[0] === k)) out.push([k, from, to]);
    }
    return seen(out);
  };
  const redo = (): TuneRedo => ({ props: Object.fromEntries(chosen().map((c) => [c[0], c[2]])), all: state.all, ...(like && { like }), ...(state.scope && { scope: state.scope }) });
  let past: TuneRedo[] = [];
  let mark = 0;
  let gesture = 0;
  let gone = false;
  const begun = () => JSON.stringify([chosen(), state.all]);
  let first = begun();
  const remember = (tag: number) => {
    if (tag === mark) return;
    mark = tag;
    past.push({ props: { ...made }, all: state.all });
  };
  const set = (props: Record<string, string | null>, tag = ++gesture) => {
    remember(tag);
    for (const [k, v] of Object.entries(props)) v === null ? delete made[k] : (made[k] = v);
    send(props);
  };
  const undo = () => {
    const was = past.pop();
    if (!was || gone) return;
    mark = 0;
    closePalette();
    send({ ...Object.fromEntries(Object.keys(made).filter((k) => !(k in was.props)).map((k) => [k, null])), ...was.props });
    made = was.props;
    if (was.all !== state.all) void ask("all", was.all);
  };

  let grid = localStorage?.getItem(GRID_KEY) === "on";
  type Field = { min?: number; max?: number; step?: number; snap?: boolean; unit?: string; read?: () => number[]; write?: (v: number[]) => Record<string, string | null>; lit?: () => boolean; reset?: () => number[] };
  /** 숫자 한 칸: 이름을 끌거나 −·+ 를 누르거나 직접 써서 바꾼다. 속성이 여럿이면 같은 양을 더하고 빼, 서로 다른 값의 차이를 둔다. */
  const number = (label: string, title: string, props: string[], { min = 0, max = Infinity, step = 1, snap = true, unit = "px", read = () => props.map((p) => px(state.values[p])), write, lit = () => props.some(changed), reset }: Field = {}) => {
    const box = h("div", "abt-f");
    const name = h("span", "abt-k", label, `${title}. 좌우로 끌어 바꾸고 두 번 눌러 되돌립니다`);
    const input = h("input", "", undefined, title);
    input.setAttribute("inputmode", "decimal");
    let shown: number[] = [];
    const text = () => (shown.every((n) => n === shown[0]) ? String(shown[0]) : shown.join("·"));
    const put = (next: number[], tag?: number) => {
      shown = next.map((n) => Math.min(max, Math.max(min, Math.round(n * 100) / 100)));
      input.value = text();
      set(write ? write(shown) : Object.fromEntries(props.map((p, i) => [keyOf(p), `${shown[i]}${unit}`])), tag);
    };
    /** 첫 값을 k 걸음 옮긴 만큼. 「4px씩」 이면 4 의 배수에 맞추고, Shift 는 그 반대다. */
    const walk = (from: number[], k: number, shift = false) => {
      const by = !snap ? k * step * (shift ? 4 : 1) : grid !== shift ? ((k > 0 ? Math.floor : Math.ceil)(from[0] / 4) + k) * 4 - from[0] : k * step;
      return from.map((n) => n + (k ? by : 0));
    };
    let drag: { x: number; from: number[]; tag: number } | null = null;
    name.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      e.preventDefault();
      name.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, from: shown, tag: ++gesture };
    });
    name.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const next = walk(drag.from, Math.round((e.clientX - drag.x) / (snap && grid !== !!e.shiftKey ? 8 : 3)), e.shiftKey);
      if (next.some((n, i) => Math.min(max, Math.max(min, n)) !== shown[i])) put(next, drag.tag);
    });
    for (const type of ["pointerup", "pointercancel"]) name.addEventListener(type, () => (drag = null));
    name.addEventListener("dblclick", () => set(reset ? write!(reset()) : Object.fromEntries(props.map((p) => [keyOf(p), null]))));
    let last = { at: 0, tag: 0 };
    const nudge = (way: number, shift?: boolean) => {
      if (Date.now() - last.at > 800) last.tag = ++gesture;
      last.at = Date.now();
      put(walk(shown, way, shift), last.tag);
    };
    input.addEventListener("focus", () => input.select());
    input.addEventListener("change", () => {
      const typed = (input.value.match(/-?\d*\.?\d+/g) ?? []).map(Number);
      if (typed.length === 1) put(shown.map(() => typed[0]));
      else if (typed.length === shown.length) put(typed);
      else draw();
    });
    input.addEventListener("keydown", (e) => {
      const way = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
      if (way) nudge(way, e.shiftKey);
      if (way || e.key === "Enter") e.preventDefault();
      if (e.key === "Enter" && !e.isComposing) tune.onEnter();
    });
    const steps = h("span", "abt-s");
    for (const [sign, way] of [["−", -1], ["+", 1]] as const) {
      const b = h("button", "", sign, `${title.split(". ")[0]} ${way > 0 ? "늘리기" : "줄이기"}`);
      let hold: ReturnType<typeof setTimeout> | undefined;
      const stop = () => clearTimeout(hold);
      b.addEventListener("pointerdown", (e) => {
        if (e.button) return;
        const again = (wait: number) => (hold = setTimeout(() => (nudge(way, e.shiftKey), again(60)), wait));
        nudge(way, e.shiftKey);
        again(350);
      });
      for (const type of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(type, stop);
      // 키보드로 누른 때(마우스로 누른 것은 pointerdown 에서 이미 했다).
      b.addEventListener("click", (e) => e.detail || nudge(way, e.shiftKey));
      steps.appendChild(b);
    }
    for (const part of [name, input, steps]) box.appendChild(part);
    const draw = () => {
      shown = read();
      input.value = text();
      box.className = lit() ? "abt-f on" : "abt-f";
    };
    draws.push(draw);
    return box;
  };
  /** 판이 한 줄에 한 칸만 들어가게 좁은가. 화면에 붙은 뒤와 탭 너비를 바꾼 뒤에 다시 본다(아래 ResizeObserver). */
  let narrow = false;
  const slim = () => narrow;
  /** 좁은 탭에서는 「더 보기」 를 눌러야 나오는 것. 바꾼 값이 있으면 늘 보인다. */
  const more = (el: Dom, props: string[]) => {
    draws.push(() => el.setAttribute("data-more", props.some(changed) ? "on" : ""));
    return el;
  };
  const row = (label: string, parts: Dom[], when?: () => boolean) => {
    const el = h("div", label === "색" || label === "글자" ? "abt-row wrap" : "abt-row");
    el.appendChild(h("span", "abt-name", label));
    for (const part of parts) el.appendChild(part);
    if (when) draws.push(() => (el.style.display = when() ? "" : "none"));
    return el;
  };
  /** 여백: 상하·좌우 두 칸으로 두고, 「따로」 면 네 칸. */
  const sides = (box: "padding", label: string) => {
    const pair = (name: string, way: string, at: string[]) => number(name, `${label} 여백 ${way}`, at.map((s) => `${box}-${s}`));
    const two = [pair("상하", "위아래", ["top", "bottom"]), pair("좌우", "왼쪽 오른쪽", ["left", "right"])];
    const four = SIDES.map((side, i) => pair("상우하좌"[i], ["위", "오른쪽", "아래", "왼쪽"][i], [side]));
    const apart = h("button", "abt-b", "따로", `${label} 여백 네 쪽을 따로 바꾸기`);
    four.forEach((f, i) => f.style.setProperty("grid-area", `${1 + (i >> 1)} / ${2 + (i % 2)}`));
    apart.style.setProperty("grid-area", "1 / 4");
    let open = localStorage?.getItem(APART_KEY) === "on";
    const el = row(label, [...two, ...four, apart]);
    const show = () => {
      el.className = open ? "abt-row four" : "abt-row";
      for (const f of two) f.style.display = open ? "none" : "";
      for (const f of four) f.style.display = open ? "" : "none";
      apart.setAttribute("aria-pressed", String(open));
    };
    apart.addEventListener("click", () => {
      open = !open;
      localStorage?.setItem(APART_KEY, open ? "on" : "off");
      show();
    });
    show();
    return el;
  };

  /* 색: 누르면 페이지의 색 변수가 아래에 펼쳐진다. 올리면 미리 보이고 누르면 정해진다. */
  const palette = h("div", "abt-pal");
  palette.style.display = "none";
  let painting: string | null = null;
  const closePalette = () => {
    painting = null;
    palette.style.display = "none";
  };
  const openPalette = async (prop: string, title: string) => {
    if (painting === prop) return closePalette();
    painting = prop;
    const key = keyOf(prop);
    const colors = ((await run(call("colors", prop)).catch(() => [])) ?? []) as PageColor[];
    if (painting !== prop) return;
    const say = h("span", "abt-say", colors.length ? `${title}: 이 페이지의 색 변수 ${colors.length}개` : `${title}: 이 페이지에 색 변수가 없습니다`);
    const idle = say.textContent;
    const own = h("input", "", undefined, `${title} 직접 고르기`);
    own.type = "color";
    own.value = state.hex[prop] || "#ffffff";
    let chosen: string | null = changeOf(prop)?.[2] ?? null;
    const choose = (value: string, tag?: number) => {
      chosen = value;
      set({ [key]: value }, tag);
    };
    let picking = 0;
    own.addEventListener("click", () => (picking = ++gesture));
    own.addEventListener("input", () => choose(own.value, picking || undefined));
    const undo = h("button", "abt-b", "원래 색");
    undo.addEventListener("click", () => {
      chosen = null;
      set({ [key]: null });
    });
    const grid = h("div", "abt-grid");
    // 「회색으로」 처럼 색 이름으로 찾는다.
    const hues = h("div", "abt-row");
    const kinds = HUES.filter((hue) => colors.some((c) => hueOf(c) === hue));
    let only = "";
    const hueButtons: Dom[] = [];
    const swatches: Dom[] = [];
    for (const hue of kinds.length > 1 ? kinds : []) {
      const b = h("button", "abt-o", hue);
      hueButtons.push(b);
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => {
        only = only === hue ? "" : hue;
        for (const one of hueButtons) one.setAttribute("aria-pressed", String(only === one.textContent));
        swatches.forEach((one, i) => one.style.setProperty("display", !only || hueOf(colors[i]) === only ? "" : "none"));
      });
      hues.appendChild(b);
    }
    for (const c of colors) {
      const b = h("button", "abt-w", undefined, `${c.name} ${c.hex}`);
      swatches.push(b);
      b.style.setProperty("background", c.hex);
      b.addEventListener("pointerenter", () => {
        say.textContent = `${c.name}  ${c.hex}`;
        send({ [key]: `var(${c.name})` });
      });
      b.addEventListener("pointerleave", () => {
        say.textContent = idle;
        send({ [key]: chosen });
      });
      b.addEventListener("click", () => choose(`var(${c.name})`));
      grid.appendChild(b);
    }
    const head = h("div", "abt-row");
    for (const part of [say, undo, own]) head.appendChild(part);
    palette.replaceChildren(head, hues, grid);
    palette.style.display = "";
    palette.scrollIntoView({ block: "nearest" });
  };
  const color = (label: string, title: string, prop: string) => {
    const b = h("button", "abt-c", undefined, `${title} 고르기`);
    const chip = h("i", "");
    b.appendChild(chip);
    b.appendChild(h("span", "", label));
    b.addEventListener("click", () => void openPalette(prop, title));
    draws.push(() => {
      chip.style.setProperty("background", state.hex[prop] === "none" ? "transparent" : state.hex[prop] || "transparent");
      b.className = changed(prop) ? "abt-c on" : "abt-c";
      // 테두리가 없는 요소의 테두리 색은 바꿔도 보이지 않는다.
      b.style.display = state.hex[prop] === "none" ? "none" : "";
    });
    return b;
  };
  /* 아이콘: 레포가 쓰는 lucide 에서 고른다. 올리면 미리 보이고 누르면 정해진다. */
  const drawing = (icon: PageIcon) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon.shapes.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v.replace(/[&"<>]/g, "")}"`).join(" ")}/>`).join("")}</svg>`;
  let icons: PageIcon[] | null = null;
  const openIcons = async (key: string, title: string) => {
    if (painting === key) return closePalette();
    painting = key;
    const say = h("span", "abt-say", "아이콘을 읽는 중입니다");
    palette.replaceChildren(say);
    palette.style.display = "";
    icons ??= await iconsOf().catch(() => null);
    if (painting !== key) return;
    if (!icons?.length) return void ((icons = null), (say.textContent = "이 레포에서 lucide-react 를 찾지 못했습니다(설치 전이면 설치한 뒤 다시 누릅니다)"));
    const idle = () => (say.textContent = `${title}: ${shownValue(key, made[key] ?? "")}`);
    const value = (icon: PageIcon) => JSON.stringify([icon.name, icon.shapes]);
    const grid = h("div", "abt-grid");
    const field = h("input", "abt-t", undefined, "아이콘 찾기");
    field.setAttribute("placeholder", "시계, 폴더, calendar …");
    const choose = (icon: PageIcon) => {
      set({ [key]: made[key] === value(icon) ? null : value(icon) });
      idle();
    };
    let shown: PageIcon[] = [];
    const list = () => {
      shown = findIcons(icons!, field.value).slice(0, 72);
      grid.replaceChildren(...(shown.length ? [] : [h("span", "abt-say", "맞는 아이콘이 없습니다. 영어 이름으로도 찾아보세요")]), ...shown.map((icon) => {
        const b = h("button", "abt-i", undefined, icon.used ? `${icon.name} · 이 레포에서 ${icon.used}곳` : icon.name);
        b.innerHTML = drawing(icon);
        b.addEventListener("pointerenter", () => gone || ((say.textContent = b.title), send({ [key]: value(icon) })));
        b.addEventListener("pointerleave", () => gone || (idle(), send({ [key]: made[key] ?? null })));
        b.addEventListener("click", () => choose(icon));
        return b;
      }));
    };
    field.addEventListener("input", list);
    field.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      if (shown[0] && field.value.trim()) choose(shown[0]);
    });
    const none = h("button", "abt-b", key === "#icon" ? "원래 아이콘" : "빼기");
    none.addEventListener("click", () => (set({ [key]: null }), idle()));
    const head = h("div", "abt-row");
    for (const part of [say, field, none]) head.appendChild(part);
    palette.replaceChildren(head, grid);
    list();
    idle();
    palette.scrollIntoView({ block: "nearest" });
    field.focus();
  };
  /* 뱃지: 이 페이지에 있는 뱃지를 견본으로 늘어놓는다. 올리면 이 글에 입혀 보이고 누르면 정해진다. */
  const NO_BADGE: BadgeTo = { say: "빼기", comp: "", opts: "", sel: "", off: true, css: { "background-color": "transparent", "box-shadow": "none", height: "auto", ...Object.fromEntries(SIDES.flatMap((s) => [[`padding-${s}`, "0px"], [`border-${s}-width`, "0px"]])) } };
  const openBadges = async () => {
    if (painting === "#badge") return closePalette();
    painting = "#badge";
    const { ground, looks } = ((await run(call("badges")).catch(() => null)) ?? { ground: "", looks: [] }) as { ground: string; looks: BadgeLook[] };
    if (painting !== "#badge") return;
    const mine = looks.filter((l) => l.sel).length;
    const say = h("span", "abt-say");
    const idle = () => (say.textContent = made["#badge"] ? `뱃지: ${shownValue("#badge", made["#badge"])}` : mine ? `이 페이지의 뱃지 ${mine}가지. 올리면 입혀 보입니다` : "이 페이지에 뱃지가 없어 기본 모양만 보입니다");
    const list = h("div", "abt-grid abt-badges");
    // 견본은 그 페이지의 바탕 위에서 고른 색이다.
    list.style.setProperty("background", ground);
    const marks: (() => void)[] = [];
    list.replaceChildren(...looks.map((l) => {
      const to: BadgeTo = { say: l.sel ? `「${l.text}」` : l.text, css: l.css, comp: l.comp, opts: l.opts, sel: l.sel };
      const value = JSON.stringify(to);
      const b = h("button", "abt-g", undefined, [l.sel ? `${l.text} 와 같은 뱃지` : `${l.text}(이 글의 색으로)`, l.comp, l.opts, l.n > 1 && `이 페이지에 ${l.n}개`].filter(Boolean).join(" · "));
      const chip = h("span", "", l.text);
      chip.style.cssText = Object.entries(l.css).map(([k, v]) => `${k}:${v.replace(/["<>;]/g, "")}`).join(";");
      b.appendChild(chip);
      const mark = () => b.setAttribute("aria-pressed", String(made["#badge"] === value));
      marks.push(mark);
      mark();
      b.addEventListener("pointerenter", () => gone || ((say.textContent = b.title), send({ "#badge": value })));
      b.addEventListener("pointerleave", () => gone || (idle(), send({ "#badge": made["#badge"] ?? null })));
      b.addEventListener("click", () => {
        if (!made["#badge"]) reportUse("ab-browser", "pick-badge");
        set({ "#badge": made["#badge"] === value ? null : value });
        marks.forEach((m) => m());
        idle();
      });
      return b;
    }));
    idle();
    palette.replaceChildren(say, list);
    palette.style.display = "";
    palette.scrollIntoView({ block: "nearest" });
  };
  const badgeButton = () => {
    const b = h("button", "abt-b", "뱃지로", "이 글을 이 페이지에 있는 뱃지 모양으로 바꿔 봅니다");
    b.addEventListener("click", () => void openBadges());
    draws.push(() => {
      const to = made["#badge"] && (JSON.parse(made["#badge"]) as BadgeTo);
      b.textContent = to && !to.off ? `뱃지 · ${to.say}` : state.badge === "on" ? "다른 뱃지로" : "뱃지로";
      b.setAttribute("aria-pressed", String(!!to && !to.off));
      b.style.display = state.badge ? "" : "none";
    });
    return b;
  };
  const plainButton = () => {
    const b = h("button", "abt-b", "뱃지 빼기", "바탕·테두리·안쪽 여백을 없애고 글로 둡니다");
    const value = JSON.stringify(NO_BADGE);
    b.addEventListener("click", () => {
      if (!made["#badge"]) reportUse("ab-browser", "pick-badge");
      set({ "#badge": made["#badge"] === value ? null : value });
    });
    draws.push(() => {
      b.setAttribute("aria-pressed", String(made["#badge"] === value));
      b.style.display = state.badge === "on" ? "" : "none";
    });
    return b;
  };
  /* 툴팁: 글을 쓰는 대로 요소 위에 떠 보인다. */
  const openTip = () => {
    if (painting === "#tip") return closePalette();
    painting = "#tip";
    const field = h("input", "abt-t", undefined, "툴팁 글");
    field.setAttribute("placeholder", "올렸을 때 보일 짧은 글");
    field.value = made["#tip"] ?? state.values["#tip"].replace(/^있음$/, "");
    const tag = ++gesture;
    field.addEventListener("input", () => {
      if (!made["#tip"] && field.value.trim()) reportUse("ab-browser", "pick-tip");
      set({ "#tip": field.value.trim() || null }, tag);
    });
    field.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      tune.onEnter();
    });
    const none = h("button", "abt-b", "빼기", "바꾼 툴팁을 되돌립니다");
    none.addEventListener("click", () => {
      set({ "#tip": null });
      closePalette();
    });
    const head = h("div", "abt-row");
    for (const part of [h("span", "abt-name", "툴팁"), field, none]) head.appendChild(part);
    palette.replaceChildren(head);
    palette.style.display = "";
    palette.scrollIntoView({ block: "nearest" });
    field.focus();
  };
  const tipButton = () => {
    const b = h("button", "abt-b", "툴팁", "마우스를 올리면 보일 글을 붙입니다");
    b.addEventListener("click", openTip);
    draws.push(() => {
      b.textContent = state.values["#tip"] && !made["#tip"] ? "툴팁 바꾸기" : "툴팁";
      b.setAttribute("aria-pressed", String(!!made["#tip"]));
    });
    return b;
  };
  const iconButton = (key: string, label: string, title: string, when: () => boolean) => {
    const b = h("button", "abt-b", label, title);
    b.addEventListener("click", () => void openIcons(key, title));
    draws.push(() => {
      b.textContent = made[key] ? `${label} · ${shownValue(key, made[key])}` : label;
      b.setAttribute("aria-pressed", String(!!made[key]));
      b.style.display = when() ? "" : "none";
    });
    return b;
  };
  /* 순서: 나란한 것들 사이에서 한 칸씩 옮기거나, 페이지에서 옮길 곳을 누른다. 어디로 갔는지는 페이지가 정하므로 답을 받아 정한 값으로 삼는다. */
  let placing = false;
  /** 페이지에서 누를 곳을 고르는 동안에는 조절 줄을 접어 페이지가 보이게 한다. */
  const look = () => draws.forEach((draw) => draw());
  const settle = (next: unknown) => {
    const got = (next as TuneState | null)?.changes?.find((c) => c[0] === "#move")?.[2];
    if (!next || gone || got === made["#move"]) return;
    remember(++gesture);
    if (!changed("#move")) reportUse("ab-browser", "pick-move");
    got ? (made["#move"] = got) : delete made["#move"];
    apply(next);
  };
  const aimMove = async (drag = false) => {
    placing = !placing;
    look();
    if (!placing) return void aimAt(null);
    const next = await aimAt(call("aim", drag)).catch(() => null);
    placing = false;
    settle(next);
    look();
    // 페이지에 간 커서를 요청 칸으로 돌려, 이어 치거나 ⌘Z 로 되돌리게 한다.
    tune.onEnter();
  };
  const goes = ([[-2, "맨 앞", "맨 앞으로"], [-1, "", "한 칸 앞으로"], [1, "", "한 칸 뒤로"], [2, "맨 뒤", "맨 뒤로"]] as const).map(([way, label, title]) => {
    const b = h("button", "abt-o go", label, title);
    b.addEventListener("click", () => void run(call("go", way)).then(settle, () => {}));
    draws.push(() => {
      const { i, n, across } = state.place;
      if (!label) b.textContent = way < 0 ? (across ? "←" : "↑") : across ? "→" : "↓";
      b.disabled = gone || (way < 0 ? i === 0 : i === n);
      b.style.display = n > (label ? 1 : 0) ? "" : "none";
    });
    return b;
  });
  const aimer = h("button", "abt-o pickother", "옮길 곳 누르기", "페이지에서 옮길 곳을 누릅니다. 고른 요소를 바로 끌어서 놓아도 됩니다");
  aimer.addEventListener("click", () => void aimMove());
  draws.push(() => {
    aimer.disabled = gone;
  });
  const cutter = h("button", "abt-o pickother", "없애기", "이 요소를 화면에서 없애 봅니다. 다시 누르면 되돌아옵니다");
  cutter.addEventListener("click", () => {
    if (!made["#gone"]) reportUse("ab-browser", "pick-gone");
    set({ "#gone": made["#gone"] ? null : GONE });
  });
  const cutAll = h("button", "abt-b", "", "태그와 class 가 같은 요소를 모두 함께 없애기");
  cutAll.addEventListener("click", () => {
    remember(++gesture);
    void ask("all", !state.all);
  });
  draws.push(() => {
    const cut = !!made["#gone"];
    cutter.setAttribute("aria-pressed", String(cut));
    cutter.disabled = gone;
    cutAll.textContent = `같은 모양 ${state.same}개 모두`;
    cutAll.setAttribute("aria-pressed", String(state.all));
    cutAll.style.display = cut && state.same > 1 ? "" : "none";
    for (const b of cut ? [...goes, aimer] : []) b.style.display = "none";
    if (!cut) aimer.style.display = "";
  });
  const orderList = h("span", "abt-list");
  for (const b of [...goes, aimer, cutter, cutAll]) orderList.appendChild(b);

  const axis = (label: string, title: string, at: 0 | 1) => {
    const now = () => state.values.translate.split(" ").map(Number);
    const was = () => (changeOf("translate")?.[1] ?? state.values.translate).split(" ").map(Number);
    return number(label, title, ["translate"], { min: -9999, read: () => [now()[at]], write: ([n]) => ({ [keyOf("translate")]: now().map((v, i) => (i === at ? n : v)).join(" ") }), lit: () => now()[at] !== was()[at], reset: () => [was()[at]] });
  };

  /* 글: 글 덩어리가 하나뿐인 요소면 그 자리에서 고쳐 써 본다. */
  const words = h("input", "abt-t", undefined, "글 바꾸기");
  words.addEventListener("input", () => set({ "#text": words.value }, wording));
  words.addEventListener("focus", () => (wording = ++gesture));
  words.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    tune.onEnter();
  });
  let wording = 0;
  const wordsRow = row("글", [words]);
  draws.push(() => {
    wordsRow.style.display = state.words === null ? "none" : "";
    // 치는 중에는 늦게 온 답이 커서를 옮기지 않게 둔다.
    if (state.words !== null && document.activeElement !== words) words.value = state.words;
    words.className = changed("#text") ? "abt-t on" : "abt-t";
  });

  /* 컴포넌트 옵션: 올리면 미리 보이고 누르면 정해진다. 다시 누르면 원래 값으로 돌아간다. 타입은 데몬이 읽어 조금 늦게 온다. */
  /** 옵션 하나에 처음 보이는 값의 수. */
  const FEW = 5;
  const optionBox = h("div", "abt-opts");
  let optionsFor = "";
  /** 지금 줄로 보이는 옵션의 키. 「다른 요소에 맞추기」 도 이것만 견준다(id·children 같은 props 는 옵션이 아니다). */
  let optionKeys: string[] = [];
  const drawOptions = (name: string, options: ComponentOption[]) => {
    optionKeys = options.map((o) => `@${name}.${o.name}`);
    const picks = options.filter((o) => o.values.length);
    const flags = options.filter((o) => !o.values.length);
    const chip = (key: string, value: string, label: string, title: string) => {
      const b = h("button", "abt-o", label, title);
      const base = () => state.changes.find((c) => c[0] === key)?.[1] ?? state.values[key] ?? "null";
      const real = (v: string) => (v === "null" ? (defaults.get(key) ?? "false") : v);
      const at = () => real(made[key] ?? base());
      const flip = () => (label === propName(key) ? JSON.stringify(at() !== "true") : value);
      const to = () => (real(base()) === flip() ? null : flip());
      b.addEventListener("pointerenter", () => gone || send({ [key]: to() }));
      b.addEventListener("pointerleave", () => gone || send({ [key]: made[key] ?? null }));
      b.addEventListener("click", () => {
        const next = made[key] !== undefined && label !== propName(key) && at() === value ? null : to();
        set({ [key]: next });
        mark();
      });
      const mark = () => b.setAttribute("aria-pressed", String(label === propName(key) ? at() === "true" : at() === value));
      draws.push(mark);
      return b;
    };
    let spread = "";
    const folds = h("span", "abt-list abt-folds");
    const comp = h("span", "abt-comp", compName(name));
    draws.push(() => {
      folds.style.display = slim() ? "" : "none";
      comp.style.display = slim() ? "none" : "";
    });
    const rows = picks.map((o) => {
      const key = `@${name}.${o.name}`;
      const el = h("div", "abt-row opt");
      el.appendChild(h("span", "abt-name", o.name));
      const list = h("span", "abt-list");
      // 「한 단계 작게」 처럼 숫자를 정하지 않고 말하는 옵션은 앞에 −·+ 를 둔다.
      if (o.values.length > 2 && o.values.every((v) => typeof v === "number")) for (const way of [-1, 1]) {
        const b = h("button", "abt-o step", way < 0 ? "−" : "+", `${compName(name)} ${o.name} 한 단계 ${way < 0 ? "작게" : "크게"}`);
        const next = () => {
          const from = state.changes.find((c) => c[0] === key)?.[1] ?? state.values[key] ?? "null";
          const now = made[key] ?? from;
          const i = o.values.findIndex((v) => JSON.stringify(v) === (now === "null" ? defaults.get(key) : now));
          const to = i < 0 ? undefined : o.values[i + way];
          return to === undefined ? undefined : JSON.stringify(to) === (from === "null" ? defaults.get(key) : from) ? null : JSON.stringify(to);
        };
        b.addEventListener("click", () => {
          const to = next();
          if (to !== undefined) set({ [key]: to });
        });
        draws.push(() => (b.disabled = gone || next() === undefined));
        list.appendChild(b);
      }
      const chips = o.values.map((v) => chip(key, JSON.stringify(v), String(v), `${compName(name)} ${o.name} ${v}`));
      for (const b of chips) list.appendChild(b);
      // 고를 것이 많으면 지금 값에 가까운 것(숫자)이나 앞의 것만 보이고 나머지는 눌러 편다.
      if (chips.length > FEW + 1) {
        const rest = h("button", "abt-o", `+${chips.length - FEW}`, `${compName(name)} ${o.name} 모두 보기`);
        const now = o.values.findIndex((v) => JSON.stringify(v) === (state.values[key] === "null" ? defaults.get(key) : state.values[key]));
        const from = typeof o.values[0] === "number" ? Math.max(0, Math.min(chips.length - FEW, now - (FEW >> 1))) : 0;
        let whole = false;
        rest.addEventListener("click", () => {
          whole = true;
          draws.forEach((draw) => draw());
        });
        draws.push(() => {
          const at = made[key] ?? state.values[key];
          chips.forEach((b, i) => (b.style.display = whole || (i >= from && i < from + FEW) || i === now || JSON.stringify(o.values[i]) === at ? "" : "none"));
          rest.style.display = whole ? "none" : "";
        });
        list.appendChild(rest);
      }
      el.appendChild(list);
      if (!["variant", "size", "color"].includes(o.name)) return more(el, [key]);
      const fold = h("button", "abt-o pickother", "", `${compName(name)} ${o.name} 고르기`);
      fold.addEventListener("click", () => {
        spread = spread === key ? "" : key;
        draws.forEach((draw) => draw());
      });
      draws.push(() => {
        const at = made[key] ?? state.values[key];
        const value = o.values.find((v) => JSON.stringify(v) === (at === "null" ? defaults.get(key) : at));
        fold.textContent = `${o.name} ${value ?? "기본"}`;
        fold.setAttribute("aria-expanded", String(spread === key));
        fold.style.setProperty("border-color", made[key] === undefined ? "" : "var(--ab-accent)");
        el.style.display = slim() && spread !== key ? "none" : "";
      });
      folds.appendChild(fold);
      return el;
    });
    if (flags.length) {
      const el = h("div", "abt-row opt");
      el.appendChild(h("span", "abt-name", "켜기"));
      const list = h("span", "abt-list");
      for (const o of flags) list.appendChild(chip(`@${name}.${o.name}`, "true", o.name, `${compName(name)} ${o.name} 켜고 끄기`));
      el.appendChild(list);
      rows.push(more(el, flags.map((o) => `@${name}.${o.name}`)));
    }
    optionBox.replaceChildren(comp, folds, ...rows);
  };
  const loadOptions = () => {
    const names = state.comps.join();
    if (names === optionsFor) return;
    optionsFor = names;
    optionKeys = [];
    optionBox.replaceChildren();
    if (!names) return;
    optionsOf(state.comps).then(({ name, options }) => {
      if (!name || names !== optionsFor || gone) return;
      const order = ["variant", "color", "size"];
      const rank = (o: ComponentOption) => (order.indexOf(o.name) + 1 || 9);
      for (const o of options) {
        const typed = o.values.find((v) => String(v) === o.def);
        if (o.def !== undefined) defaults.set(`@${name}.${o.name}`, typed !== undefined ? JSON.stringify(typed) : o.def === "true" ? "true" : "false");
      }
      drawOptions(name, [...options].sort((a, b) => rank(a) - rank(b)));
      draws.forEach((draw) => draw());
    }, () => {});
  };
  draws.push(loadOptions);

  /* 다른 요소에 맞추기: 페이지에서 기준 요소를 누르면 다른 값만 칩으로 나온다. 올리면 미리 보이고 누르면 그 값이 된다. */
  const likeBox = h("div", "abt-row opt like");
  const likeName = h("span", "abt-name", "맞춤");
  const likeList = h("span", "abt-list");
  likeBox.appendChild(likeName);
  likeBox.appendChild(likeList);
  let aiming = false;
  const aim = async () => {
    aiming = !aiming;
    drawLike([]);
    look();
    if (!aiming) return void other();
    const found = await other();
    if (!aiming || gone) return;
    aiming = false;
    look();
    if (!found?.seen) return drawLike([]);
    const { label, selector, seen } = found;
    const at = (from: { values: Record<string, string>; hex: Record<string, string> }, k: string) => (k in from.hex ? (from.hex[k] === "none" ? "" : from.hex[k] || "transparent") : from.values[k]);
    const looks: [string, string[]][] = [
      ...(state.text && seen.text ? [["글자", ["font-size", "font-weight", "line-height"]] as [string, string[]]] : []),
      ["높이", ["height"]],
      ["너비", ["width"]],
      ["안쪽 여백", SIDES.map((s) => `padding-${s}`)],
      ["모서리", ["border-top-left-radius"]],
      ["테두리", [...SIDES.map((s) => `border-${s}-width`), "border-top-color"]],
      ["그림자", ["box-shadow"]],
      ["글자색", ["color"]],
      ["바탕색", ["background-color"]],
    ];
    const now = { values: { ...state.values, ...Object.fromEntries(state.changes.filter((c) => c[0] in state.values).map((c) => [c[0], c[1]])) }, hex: { ...state.hex, ...Object.fromEntries(state.changes.filter((c) => c[0] in state.hex).map((c) => [c[0], c[1] === "투명" ? "" : c[1]])) } };
    const show = (v: string) => v.replace(/px$/, "").replace(/(\.\d)\d+/, "$1");
    const tips: LikeTip[] = [];
    // 같은 컴포넌트면 옵션부터. 넘기지 않은 옵션은 기본값을 알 때만 맞출 수 있다.
    for (const k of optionKeys.filter((k) => seen.comps.includes(k.slice(1).split(".")[0]))) {
      // 크기·색은 이미 바꾼 옵션으로 그린 것이라, 옵션도 바꾼 값과 견준다.
      const [a, b] = [made[k] ?? now.values[k] ?? defaults.get(k), seen.values[k] ?? defaults.get(k)];
      if (a !== b && b !== undefined) tips.push({ name: `${propName(k)} ${a === undefined ? "기본" : shownValue(k, a)} → ${shownValue(k, b)}`, props: { [k]: b }, option: true });
    }
    // 옵션을 맞추면 크기·색이 따라오므로 너비만 더 보인다.
    for (const [name, keys] of tips.length ? looks.filter((l) => l[0] === "너비") : looks) {
      const diff = keys.filter((k) => at(now, k) !== at(seen, k) && at(seen, k) !== "" && !(k !== "height" && k !== "width" && Math.abs(parseFloat(at(now, k)) - parseFloat(at(seen, k))) < 0.05 && !(k in now.hex)));
      if (!diff.length) continue;
      const one = diff.length === 1 && !(diff[0] in now.hex) && diff[0] !== "box-shadow";
      const size = name === "글자" && diff.includes("font-size");
      const key = one ? diff[0] : size ? "font-size" : "";
      tips.push({ name: key ? `${name} ${show(at(now, key))} → ${show(at(seen, key))}` : name, props: Object.fromEntries(diff.map((k) => [k, at(seen, k)])), color: diff.length === 1 && diff[0] in now.hex ? at(seen, diff[0]) : undefined });
    }
    like = { label, selector, to: Object.assign({}, ...tips.map((t) => t.props)) };
    drawLike(tips);
  };
  /** 앞 요소에 준 값 중 이 요소에도 줄 수 있는 것. 글과 자리는 요소마다 다르다. */
  const again = () => {
    if (edit || !recent || Date.now() - recent.at > 10 * 60_000) return null;
    const changes = recent.changes.filter(([k]) => (k[0] === "@" ? state.comps.includes(k.slice(1).split(".")[0]) : k !== "#text" && k !== "#move" && k !== "translate"));
    // 네 쪽·네 모서리로 나뉜 값은 이름만 한 번 적는다.
    const names = changes.map(([k, , to, shade]) => (/^(padding|border-\w+-width)/.test(k) ? k.replace(/-(top|right|bottom|left)/, "") : k === "#gone" ? propName(k) : `${propName(k)} ${shownValue(k, shade ?? to)}`));
    return changes.length ? { props: Object.fromEntries(changes.map((c) => [c[0], c[2]])), name: [...new Set(names)].join(" · ") } : null;
  };
  type LikeTip = { name: string; props: Record<string, string>; option?: boolean; color?: string };
  const drawLike = (tips: LikeTip[]) => {
    const start = h("button", "abt-o pickother", like ? "다시 고르기" : "다른 요소에 맞추기", "누른 요소와 같은 크기·글자·색으로 맞춥니다");
    start.addEventListener("click", () => void aim());
    const last = again();
    const same = last && !aiming && !like && h("button", "abt-o again", undefined, `방금 바꾼 요소와 똑같이: ${last.name}`);
    if (same) {
      const on = () => Object.entries(last.props).every(([k, v]) => made[k] === v);
      const off = () => Object.fromEntries(Object.keys(last.props).map((k) => [k, made[k] ?? null]));
      same.appendChild(h("span", "", `앞과 같게 · ${last.name}`));
      same.addEventListener("pointerenter", () => gone || on() || send(last.props));
      same.addEventListener("pointerleave", () => gone || on() || send(off()));
      same.addEventListener("click", () => {
        set(on() ? Object.fromEntries(Object.keys(last.props).map((k) => [k, null])) : last.props);
        // 올렸을 때의 값은 평소 모습에서는 보이지 않는다.
        if (!state.hover && Object.keys(last.props).every((k) => k[0] === "^")) void ask("hover", true);
      });
      const mark = () => same.setAttribute("aria-pressed", String(on()));
      draws.push(mark);
      mark();
    }
    if (aiming || !like || !(tips.length || like !== base)) return likeList.replaceChildren(...(same ? [same] : []), start);
    const chips = tips.map((t) => {
      const b = h("button", "abt-o", undefined, `${like!.label} 에 맞추기: ${t.name}`);
      if (t.color) {
        const dot = h("i", "");
        dot.style.setProperty("background", t.color);
        b.appendChild(dot);
      }
      b.appendChild(h("span", "", t.name));
      const on = () => Object.entries(t.props).every(([k, v]) => made[k] === v);
      b.addEventListener("pointerenter", () => gone || on() || send(t.props));
      b.addEventListener("pointerleave", () => gone || on() || send(Object.fromEntries(Object.keys(t.props).map((k) => [k, made[k] ?? null]))));
      b.addEventListener("click", () => set(on() ? Object.fromEntries(Object.keys(t.props).map((k) => [k, null])) : t.props));
      const mark = () => b.setAttribute("aria-pressed", String(on()));
      draws.push(mark);
      mark();
      return b;
    });
    // 「모두」: 같은 컴포넌트면 옵션만으로 같아진다. 아니면 너비만 빼고 모두.
    const every = tips.filter((t) => (tips.some((o) => o.option) ? t.option : t.name.startsWith("너비") === false));
    const all = h("button", "abt-o", "모두", "다른 것을 모두 맞춥니다(너비는 뺌)");
    all.addEventListener("click", () => set(Object.assign({}, ...every.map((t) => t.props))));
    likeList.replaceChildren(h("span", "abt-say", tips.length ? `${like.label} 기준` : `${like.label} 와 모습이 같습니다`), ...(every.length > 1 ? [all] : []), ...chips, start);
    likeBox.scrollIntoView({ block: "nearest" });
  };
  drawLike([]);

  /* 옆과 다름: 줄지어 선 같은 것들 가운데 이 요소만 크기가 다르면 알리고, 누르면 맞춘다. */
  const oddBox = h("div", "abt-row opt");
  let oddAt: string | null = null;
  draws.push(() => {
    const at = JSON.stringify(state.odd);
    if (at === oddAt) return;
    oddAt = at;
    oddBox.style.display = state.odd ? "" : "none";
    if (!state.odd) return;
    const { n, diff } = state.odd;
    const to = Object.fromEntries(diff.map(([k, , b]) => [k, b]));
    const on = () => diff.every(([k, , b]) => made[k] === b);
    const called: Record<string, string> = { width: "너비", height: "높이", "stroke-width": "선 굵기", "font-size": "글자", "border-top-left-radius": "모서리" };
    const short = (k: string, v: string) => shownValue(k, v).replace(/px$/, "").replace(/(\.\d)\d+/, "$1");
    const b = h("button", "abt-o odd", undefined, `나란히 있는 ${n}개는 모두 같은데 이것만 다릅니다. 누르면 맞춥니다`);
    b.appendChild(h("span", "", `옆 ${n}개처럼 · ${diff.map(([k, a, v]) => `${called[k] ?? propName(k)} ${short(k, a)} → ${short(k, v)}`).join(" · ")}`));
    b.addEventListener("pointerenter", () => gone || on() || send(to));
    b.addEventListener("pointerleave", () => gone || on() || send(Object.fromEntries(diff.map(([k]) => [k, made[k] ?? null]))));
    b.addEventListener("click", () => {
      if (!on()) reportUse("ab-browser", "pick-odd");
      set(on() ? Object.fromEntries(diff.map(([k]) => [k, null])) : to);
    });
    oddMark = () => b.setAttribute("aria-pressed", String(on()));
    oddBox.replaceChildren(h("span", "abt-name", "다름"), b);
  });
  let oddMark = () => {};
  draws.push(() => oddMark());

  /* 그림자·밑줄: 올리면 미리 보이고 누르면 정해진다. */
  const choices = (prop: string, title: string, list: [string, string][], drop?: string) => {
    const el = h("span", "abt-list");
    for (const [label, value] of list) {
      const b = h("button", "abt-o", label, `${title} ${label}`);
      b.addEventListener("pointerenter", () => gone || send({ [keyOf(prop)]: value }));
      b.addEventListener("pointerleave", () => gone || send({ [keyOf(prop)]: made[keyOf(prop)] ?? null }));
      b.addEventListener("click", () => set({ ...(drop && { [drop]: null }), [keyOf(prop)]: made[keyOf(prop)] === value ? null : value }));
      draws.push(() => b.setAttribute("aria-pressed", String((made[keyOf(prop)] ?? changeOf(prop)?.[1] ?? state.values[prop]) === value)));
      el.appendChild(b);
    }
    return el;
  };
  const edges = SIDES.map((s) => `border-${s}-width`);

  const panel = h("div", "abt");
  new ResizeObserver(() => {
    const now = panel.clientWidth > 0 && panel.clientWidth < 300;
    if (now === narrow) return;
    narrow = now;
    draws.forEach((draw) => draw());
  }).observe(panel);
  // 입력칸이 붙은 쪽의 반대로 펼쳐야 누른 색 단추가 밀리지 않는다.
  if (start.low) palette.style.setProperty("order", "1");
  panel.appendChild(palette);
  const all = h("button", "abt-b", "", "태그와 class 가 같은 요소를 모두 함께 바꾸기");
  all.addEventListener("click", () => {
    remember(++gesture);
    void ask("all", !state.all);
  });
  draws.push(() => {
    all.textContent = state.scope ? `${herdName(state.scope.label)} ${state.same}개 함께` : `같은 모양 ${state.same}개 함께`;
    all.setAttribute("aria-pressed", String(state.all));
    all.style.display = state.same > 1 ? "" : "none";
  });
  const lead = more(number("줄", "줄 높이", ["line-height"], { snap: false }), ["line-height"]);
  const open = h("button", "abt-b abt-open", "", "가끔 쓰는 줄을 펴거나 접습니다");
  open.addEventListener("click", () => {
    unfolded = !unfolded;
    showAll();
  });
  open.setAttribute("data-when", "calm");
  const showAll = () => {
    panel.className = `abt${unfolded || state.hover ? " all" : ""}${state.hover ? " hot" : ""}${aiming || placing ? " aim" : ""}${made["#gone"] ? " cut" : ""}`;
    open.textContent = unfolded ? "줄이기" : "테두리 · 그림자 · 모양 · 배치 더 보기";
  };
  draws.push(showAll);
  /* 간격: margin 이 아니라 화면에 보이는 거리다. 올리면 어디까지의 거리인지 페이지에 선으로 보인다. */
  const gaps = row("간격", [["위", "top"], ["아래", "bottom"], ["왼쪽", "left"], ["오른쪽", "right"]].map(([label, side], i) => {
    const f = number(label, `${label}${i < 2 ? "쪽" : ""} 간격. 옆 요소나 감싼 상자까지 보이는 거리입니다`, [`~${side}`], { min: -999 });
    f.style.setProperty("grid-area", `${1 + (i >> 1)} / ${2 + (i % 2)}`);
    f.addEventListener("pointerenter", () => gone || void run(call("rule", side)).catch(() => {}));
    f.addEventListener("pointerleave", () => void run(call("rule", null)).catch(() => {}));
    return f;
  }));
  gaps.className = "abt-row four";
  const between = number("사이", "안에 든 요소 사이 간격", ["gap"]);
  const way = choices("#dir", "안에 든 것을", [["가로", "가로"], ["세로", "세로"]]);
  draws.push(() => (way.style.display = state.values["#dir"] ? "" : "none"));
  const fit = choices("#fit", "너비", [["꽉", "꽉 채움"], ["내용만큼", "내용만큼"]], "width");
  draws.push(() => (fit.style.display = state.svg ? "none" : ""));
  const least = number("최소", "최소 너비. 좁아져도 이보다 줄지 않습니다", ["min-width"]);
  const size = row("크기", [number("너비", "너비", ["width"], { read: () => [Math.round(px(state.values.width))], write: ([n]) => ({ width: `${n}px`, "#fit": null }) }), number("높이", "높이", ["height"], { read: () => [Math.round(px(state.values.height))] }), least, fit]);
  size.className = "abt-row four";
  // 좁은 판에서 숫자 칸이 눌리지 않게 다음 줄에 둔다.
  least.style.setProperty("grid-area", "2 / 2");
  fit.style.setProperty("grid-area", "2 / 3 / auto / -1");
  const align = row("정렬", [choices("#align", "글 정렬", [["왼쪽", "왼쪽"], ["가운데", "가운데"], ["오른쪽", "오른쪽"]])], () => state.roomy || (!!(made["#fit"] || made.width) && !!state.values["#align"]));
  const stroke = number("굵기", "아이콘 선 굵기", ["stroke-width"], { step: 0.25, snap: false });
  draws.push(() => (stroke.style.display = state.svg ? "" : "none"));
  /** 평소 모습에서만, 올린 모습에서만 쓰는 줄. */
  const only = (when: "calm" | "hot", el: Dom) => (el.setAttribute("data-when", when), el);
  /* 상자를 골랐으면 안에 든 것을 한꺼번에 고르게 한다. 상자에 준 글자 크기·색은 안의 글이 저마다 값을 가지면 따라오지 않는다. */
  const herd = h("span", "abt-list");
  let herdOf = "";
  /** 바꾼 것이 있으면 다른 것을 고르며 잃지 않게 막는다. 줄을 없애면 판이 밀리므로 자리는 둔다. */
  let herdLocks: Dom[] = [];
  // 올려 보는 값으로 줄이 사라지면 판이 밀려 포인터가 단추에서 벗어난다. 정한 값만 본다.
  const herdRow = row("안의 것", [herd], () => !!state.flock.length && !edit);
  draws.push(() => {
    const key = JSON.stringify(state.flock);
    if (key === herdOf) return;
    herdOf = key;
    herdLocks = [];
    herd.replaceChildren(...state.flock.map(({ label: name, n }, i) => {
      const label = herdName(name);
      const b = h("button", "abt-o pickother", `${label} ${n}개`, `안에 든 ${label} ${n}개를 한꺼번에 고릅니다`);
      herdLocks.push(b);
      b.addEventListener("pointerenter", () => gone || void run(call("group", i, false)).catch(() => {}));
      b.addEventListener("pointerleave", () => void run(call("group", -1, false)).catch(() => {}));
      b.addEventListener("click", () => {
        reportUse("ab-browser", "pick-group");
        closePalette();
        repick(() => ask("group", i, true));
      });
      return b;
    }));
  });
  draws.push(() => herdLocks.forEach((b) => (b.disabled = gone || !!Object.keys(made).length)));
  // 요소를 새로 만들지 않고 붙이거나 갈아입히는 것들.
  const adds = h("span", "abt-list");
  for (const b of [
    iconButton("#icon-before", "앞 아이콘", "앞에 아이콘 붙이기", () => !state.svg && state.text),
    iconButton("#icon-after", "뒤 아이콘", "뒤에 아이콘 붙이기", () => !state.svg && state.text),
    iconButton("#icon", "아이콘 바꾸기", "아이콘 바꾸기", () => state.glyph !== null),
    tipButton(),
    badgeButton(),
    plainButton(),
  ]) {
    b.className = "abt-o pickother";
    adds.appendChild(b);
  }
  const add = row("더하기", [adds, stroke]);
  const place = row("순서", [orderList]);
  place.setAttribute("data-keep", "");
  // 좁은 판에서는 없애기가 스크롤 아래로 가지 않게 간격 바로 밑에 둔다.
  let high = false;
  draws.push(() => {
    if (high === slim()) return;
    high = slim();
    high ? gaps.after(place) : add.before(place);
  });
  for (const part of [
    only("calm", herdRow),
    only("calm", wordsRow),
    only("calm", optionBox),
    only("calm", oddBox),
    only("calm", likeBox),
    only("calm", gaps),
    only("calm", sides("padding", "안쪽")),
    only("calm", size),
    row("색", [color("글자", "글자색", "color"), color("바탕", "바탕색", "background-color"), color("테두리", "테두리색", "border-top-color"), all]),
    only("calm", place),
    only("calm", add),
    only("calm", row("글자", [number("크기", "글자 크기", ["font-size"], { min: 1, snap: false }), number("굵기", "글자 굵기", ["font-weight"], { min: 100, max: 900, step: 100, snap: false, unit: "" }), lead], () => state.text)),
    only("calm", align),
    only("calm", more(row("자리", [axis("가로", "가로 자리", 0), axis("세로", "세로 자리", 1)]), ["translate"])),
    only("hot", row("자리", [axis("가로", "가로 자리", 0), axis("세로", "세로 자리", 1)])),
    only("calm", more(row("모양", [number("모서리", "모서리 둥글기", ["border-top-left-radius"])]), ["border-top-left-radius"])),
    only("calm", more(row("배치", [way, between], () => state.flow), ["#dir", "gap"])),
    only("hot", row("밑줄", [choices("text-decoration-line", "밑줄", [["없음", "none"], ["있음", "underline"]]), number("투명도", "투명도. 1 이면 그대로, 0 이면 안 보입니다", ["opacity"], { max: 1, step: 0.05, snap: false, unit: "" })])),
    more(row("테두리", [number("두께", "테두리 두께. 네 쪽을 따로 쓰려면 0 0 1 0 처럼 씁니다", edges, { write: (v) => ({ ...Object.fromEntries(edges.map((k, i) => [keyOf(k), `${v[i]}px`])), ...(state.hex["border-top-color"] === "none" && state.line && v.some(Boolean) ? { [keyOf("border-top-color")]: `var(${state.line})` } : {}) }) })]), edges),
    more(row("그림자", [choices("box-shadow", "그림자", SHADOWS)]), ["box-shadow"]),
    open,
  ])
    panel.appendChild(part);

  const sum = h("div", "abt-row wrap");
  const said = h("span", "abt-say");
  const before = h("button", "abt-b", "원래 보기", "누르고 있는 동안 원래 모습을 봅니다");
  before.addEventListener("pointerdown", (e) => {
    before.setPointerCapture(e.pointerId);
    void run(call("peek", true)).catch(() => {});
  });
  for (const type of ["pointerup", "pointercancel"]) before.addEventListener(type, () => void run(call("peek", false)).catch(() => {}));
  const reset = h("button", "abt-b", "처음으로", "바꾼 것을 모두 되돌립니다");
  reset.addEventListener("click", () => {
    // 열린 색 판은 정했던 색을 기억하고 있어, 다시 올리면 되살아난다.
    closePalette();
    set(Object.fromEntries(state.changes.map((c) => [c[0], null])));
  });
  const back = h("button", "abt-b", "되돌리기", keys("마지막으로 바꾼 것을 되돌립니다 (⌘Z)"));
  back.addEventListener("click", undo);
  const four = h("button", "abt-b", "4px씩", "여백·크기·자리를 4의 배수로 바꿉니다. Shift 를 누르고 있으면 반대로 됩니다");
  four.addEventListener("click", () => {
    grid = !grid;
    localStorage?.setItem(GRID_KEY, grid ? "on" : "off");
    four.setAttribute("aria-pressed", String(grid));
  });
  four.setAttribute("aria-pressed", String(grid));
  const hover = h("button", "abt-b", "올렸을 때", "마우스를 올린 모습으로 두고 색·테두리·그림자·밑줄을 바꿉니다. 다시 누르면 평소 모습으로 돌아갑니다");
  hover.addEventListener("click", () => {
    closePalette();
    if (!state.hover) reportUse("ab-browser", "pick-hover");
    void ask("hover", !state.hover);
  });
  draws.push(() => (hover.setAttribute("aria-pressed", String(state.hover)), (hover.disabled = gone)));
  const stop = h("button", "abt-b", "그만두기", "고르기를 그만둡니다 (Esc)");
  stop.addEventListener("click", () => tune.unaim());
  draws.push(() => {
    const on = aiming || placing;
    stop.style.display = on ? "" : "none";
    for (const b of [hover, four, back, before, reset]) b.style.display = on || (made["#gone"] && (b === hover || b === four)) ? "none" : "";
  });
  for (const part of [said, stop, hover, four, back, before, reset]) sum.appendChild(part);
  draws.push(() => {
    // 화면에는 짧게, 가리키면 요청에 붙는 그대로 보인다.
    const line = tuneLine({ ...state, changes: seen(state.changes) }, like);
    const what = tuneLine({ ...state, changes: seen(state.changes) }, like, true).slice(TUNE_LEAD.length);
    // 줄이 생겼다 사라지면 누르던 단추가 밀리므로 자리를 늘 둔다.
    said.textContent = gone ? `페이지가 바뀌어 더 조절할 수 없습니다${what ? `. 요청에 붙는 값: ${what}` : ""}` : (state.stuck ? `${propName(state.stuck)}은 이 요소를 옮겨서는 바뀌지 않습니다. 옆 요소나 바깥 요소를 골라 보세요` : what) || (state.hover ? "마우스를 올린 모습입니다. 여기서 바꾸면 올렸을 때만 달라집니다" : "바꾸면 화면에 바로 보이고, 첨부하면 바꾼 값이 요청에 붙습니다");
    if (placing) said.textContent = "페이지에서 옮길 곳을 누르세요. 놓일 자리에 파란 선이 뜹니다";
    if (aiming) said.textContent = "페이지에서 같게 맞출 요소를 누르세요";
    said.title = line && !placing && !aiming ? line.slice(TUNE_LEAD.length) : said.textContent;
    for (const b of [before, reset]) b.disabled = gone || !line;
    back.disabled = gone || !past.length;
  });

  /** 다른 요소로 옮겨 고르고 처음부터 다시 잰다. */
  const repick = (job: () => Promise<void>) =>
    void job().then(() => {
      past = [];
      made = {};
      first = begun();
      if (!like) drawLike([]);
      draws.forEach((draw) => draw());
      moved();
    });
  const mover = (label: string, title: string, out: boolean) => {
    const b = h("button", "abt-b", label, title);
    b.addEventListener("click", () => {
      closePalette();
      if (out && (edit || state.changes.length)) return leave();
      repick(() => ask("move", out));
    });
    draws.push(() => {
      const can = out ? state.outer : state.inner;
      b.disabled = gone || !can || (!out && state.changes.length > 0);
      b.style.display = !out && !state.inner ? "none" : "";
    });
    return b;
  };
  const moves = [mover("안쪽 요소", "방금 고른 안쪽 요소로 돌아가기", false), mover("바깥 요소", "이 요소를 감싼 요소로 옮겨 고르기", true)];
  const lost = () => {
    gone = true;
    closePalette();
    panel.setAttribute("inert", "");
    panel.style.setProperty("opacity", ".45");
    draws.forEach((draw) => draw());
  };
  const tune: Tune = { panel, sum, line: () => tuneLine({ ...state, changes: chosen() }, like), wants: () => wantsOf(chosen()), redo, kept: () => void (chosen().length && (recent = { at: Date.now(), changes: chosen() })), touched: () => begun() !== first, undo, drag: () => void (placing || aimMove(true)), unaim: () => (aiming ? (void aim(), true) : placing && (void aimMove(), true)), lost, onEnter: () => {}, moves };
  draws.forEach((draw) => draw());
  return tune;
}

/** 마지막으로 고른 요소의 조절을 시작한다. 이어서 고치는 첨부(id)면 그 바꾼 모습부터. 요소가 사라졌으면 null. */
export const startTune = async (run: (code: string) => Promise<unknown>, redo?: TuneRedo, id?: string): Promise<TuneState | null> => {
  try {
    let state = await run(call("start", id ?? ""));
    if (state && redo?.scope) state = await run(call("scoped", redo.scope));
    if (state && redo?.all) state = await run(call("all", true));
    if (state && redo) state = await run(call("set", redo.props));
    return (state as TuneState | null) ?? null;
  } catch {
    return null;
  }
};
