import { APART_JS } from "./apart";
import { SYSTEM_NAME } from "./design-system";
import { RAW_LINES_JS } from "./made";
import { PATH_JS } from "./page-path";
import { LOCAL_RE } from "./react-hook";
import { SCAN_JS } from "./scan";
import { SIZED_JS, UNLIKE_JS } from "./unlike";

/** 지금 폭 말고 더 보는 폭: 휴대폰, 폴드를 편 폭·태블릿, 데스크톱(탭을 옆 칸에 두면 지금 폭이 좁다). */
const WIDTHS = [
  [390, 844],
  [844, 900],
  [1440, 900],
] as const;

/** 한 화면에서 찾은 것을 `종류: 무엇 · 글 · 선택자` 줄로. 같은 것은 한 번만 적게 Map 에 모은다. */
const LINES_JS = `(seen) => { ${PATH_JS} for (const o of ${SCAN_JS}) { const at = pathTo(o.el); if (!seen.has(o.kind + at)) seen.set(o.kind + at, o.kind + ": " + (o.kind === "옆으로" ? innerWidth + "px " : "") + o.say + " · " + (o.el.innerText || o.el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 40) + " · " + at); } return seen; }`;

/** 페이지 끝까지 굴려 가며 모은다. 페이지가 아니라 안쪽 상자가 굴러가는 화면이면 그 상자를 굴린다. */
const WALK_JS = `async () => { const lines = ${LINES_JS}, wait = (ms) => new Promise((r) => setTimeout(r, ms)), seen = new Map(), root = document.scrollingElement;
  const rolls = (e) => e.scrollHeight > e.clientHeight + 40 && (e === root || /auto|scroll/.test(getComputedStyle(e).overflowY)), size = (e) => (e === root ? innerWidth * innerHeight : e.clientWidth * e.clientHeight);
  let box = root; if (!rolls(root)) box = [...document.querySelectorAll("*")].filter(rolls).sort((a, b) => size(b) - size(a))[0] ?? root;
  if (box.scrollTop > 0) { box.scrollTo({ top: 0, behavior: "instant" }); await wait(120); }
  for (let i = 0, last = -1; i < 10; i++) { lines(seen); last = box.scrollTop; box.scrollTo({ top: last + (box === root ? innerHeight : box.clientHeight) * 0.85, behavior: "instant" }); await wait(120); if (box.scrollTop <= last) break; } return [...seen.values()]; }`;

/**
 * 틀 안의 페이지를 반대 테마로 바꾸고 { name, lines } 를 돌려준다. 테마가 하나뿐인 페이지는 null.
 * lines 는 앞 테마에서는 바탕과 한 색이었는데 테마를 바꿔도 색이 그대로라 혼자 떠 보이는 면(색을 직접 적은 것)이다.
 */
const FLIP_JS = String.raw`async () => { ${PATH_JS} const root = document.documentElement, wait = (ms) => new Promise((r) => setTimeout(r, ms)), media = [], keys = ["theme", "mode", "colorScheme"]; let dark = false; const named = new Set();
  const read = (rules) => { for (const r of rules) { if (r.media && /prefers-color-scheme/.test(r.media.mediaText)) media.push(r.media); const sel = r.selectorText ?? ""; if (/\.dark(?![\w\\-])/.test(sel)) dark = true; for (const m of sel.matchAll(/\[data-(theme|mode|color-scheme)=["']?(?:dark|light)["']?\]/g)) named.add(m[1].replace("-s", "S")); if (r.cssRules?.length) read(r.cssRules); } };
  for (const s of document.styleSheets) { try { if (/prefers-color-scheme/.test(s.media.mediaText)) media.push(s.media); read(s.cssRules); } catch {} }
  if (!media.length && !dark && !named.size) return null;
  const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true }), known = new Map(), rgba = (v) => { if (!known.has(v)) { pen.clearRect(0, 0, 1, 1); pen.fillStyle = v; pen.fillRect(0, 0, 1, 1); known.set(v, [...pen.getImageData(0, 0, 1, 1).data]); } return known.get(v); };
  const light = ([r, g, b]) => { const [x, y, z] = [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * x + 0.7152 * y + 0.0722 * z; }, bg = (e) => getComputedStyle(e).backgroundColor, apart = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
  const ground = () => { for (const e of [document.body, root]) { const c = rgba(bg(e)); if (c[3] > 250) return c; } return /dark/.test(getComputedStyle(root).colorScheme) ? [18, 18, 18, 255] : [255, 255, 255, 255]; };
  const mark = [root, document.body].map((e) => /(?:^|\s)(dark|light)(?:\s|$)/i.exec([...keys.map((k) => e.dataset[k]), e.getAttribute("class")].filter(Boolean).join(" "))?.[1].toLowerCase()).find(Boolean), was = ground(), now = (mark ? mark === "dark" : light(was) < 0.18) ? "light" : "dark", prev = now === "dark" ? "light" : "dark";
  const plates = [...document.body.querySelectorAll("*")].slice(0, 6000).flatMap((e) => { const own = e.closest("[data-theme],[data-mode],[data-color-scheme]"); if (e.matches("svg,svg *,img,video,canvas,iframe") || (own && own !== root && own !== document.body)) return []; const v = bg(e), c = rgba(v); if (c[3] < 250 || apart(c, was) > 1.3) return []; const r = e.getBoundingClientRect(); return r.width >= 60 && r.height >= 24 ? [[e, v]] : []; });
  for (const m of media) m.mediaText = m.mediaText.replace(/(prefers-color-scheme:\s*)(dark|light)/g, (_, a, b) => a + (b === "dark" ? "light" : "dark"));
  for (const e of [root, document.body]) { for (const k of keys) if (e.dataset[k] === prev || (e === root && named.has(k))) e.dataset[k] = now; if (e.classList.contains(prev)) e.classList.replace(prev, now); }
  if (dark && !document.body.classList.contains(now)) root.classList.toggle("dark", now === "dark"); root.style.colorScheme = now; await wait(500);
  const base = ground(); if (apart(base, was) < 3) return null;
  const still = plates.filter(([e, v]) => e.isConnected && bg(e) === v && apart(rgba(v), base) > 8).map(([e]) => e), name = now === "dark" ? "다크" : "라이트";
  return { name, lines: still.filter((e) => !still.some((o) => o !== e && o.contains(e))).slice(0, 8).map((e) => "테마: " + name + "에서도 바탕색이 그대로라 혼자 " + (now === "dark" ? "밝음" : "어두움") + " · " + (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 40) + " · " + pathTo(e)) }; }`;

/**
 * 에이전트의 audit. 지금 보이는 화면을 그대로 훑고, 개발 화면이면 같은 주소를 보이지 않는 틀(iframe)로 폭만 바꿔 다시 열어 끝까지 훑는다.
 * now 가 false 면 지금 화면은 빼고(사용자가 열어 둔 모달에 흔들리지 않게) 새로 연 틀만 본다. 지금 폭에서는 반대 테마로도 바꿔 본다. 이 탭에서 최근에 본 다른 화면도 열어 같은 이름의 단추·필터·제목이 여기서만 다른 크기인지 견준다.
 * 틀은 로그인과 개발 서버를 같이 쓰고, 사용자가 보는 화면의 폭·굴린 자리·입력·저장한 값은 건드리지 않는다(apart.ts). [{ at, lines, shut }] 를 JSON 글로 돌려준다.
 */
/** 이보다 늦게 뜨는 페이지는 시키지 않은 점검에서 여러 번 열지 않는다. */
const SLOW_MS = 4000;

const auditJs = (now: boolean, like: AuditLike | null = null) => `(async () => { if (!/^(https?|file):$/.test(location.protocol)) return "[]"; const wait = (ms) => new Promise((r) => setTimeout(r, ms)), out = ${now ? `[{ at: "지금 화면(" + innerWidth + "px, 보이는 부분)", lines: [...(${LINES_JS})(new Map()).values()] }]` : "[]"};
  if (!${LOCAL_RE}.test(location.hostname)) return JSON.stringify(out);
  const kindAt = (l) => l.split(": ")[0] + l.slice(l.lastIndexOf(" · ")), had = new Set(out.flatMap((p) => p.lines).map(kindAt)), apart = ${APART_JS}; let focused = document.activeElement;
  // 틀이 가져간 포커스만 사용자가 마지막으로 둔 곳에 돌려준다. 그사이 다른 칸으로 옮겼거나 빈 곳을 눌러 뺐으면 그대로 둔다.
  const framed = (e) => e?.matches?.("iframe[data-ab-pin=audit]"), moved = () => { if (!framed(document.activeElement)) focused = document.activeElement; }, left = () => setTimeout(moved), giveBack = () => { if (framed(document.activeElement)) { if (focused?.isConnected && focused !== document.body) focused.focus({ preventScroll: true }); else document.activeElement.blur(); } }; addEventListener("focusin", moved, true); addEventListener("focusout", left, true);
  const frame = async (url, [w, h], work) => { const f = document.createElement("iframe"); f.setAttribute("data-ab-pin", "audit"); f.setAttribute("aria-hidden", "true"); f.tabIndex = -1; f.inert = true; f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms"); f.allow = "autoplay 'none'; microphone 'none'; camera 'none'";
    f.style.cssText = "position:fixed;left:0;top:0;border:0;opacity:0;pointer-events:none;z-index:-1;max-width:none;max-height:none;width:" + w + "px;height:" + h + "px";
    try { document.documentElement.append(f); const ready = new Promise((r) => f.addEventListener("load", r, { once: true })); const open = apart(f, giveBack); f.src = url; await Promise.race([ready, wait(8000)]);
      const doc = () => { try { return f.contentDocument; } catch { return null; } }; if (!doc()?.body || doc().URL === "about:blank") return null;
      // 데이터를 받는 중이면 뼈대만 보고 끝내지 않는다.
      const loading = () => [...doc().querySelectorAll("[aria-busy=true],[data-slot=skeleton],.animate-pulse,[class*=skeleton i]")].some((e) => e.checkVisibility());
      for (let i = 0, n = -1, same = 0; i < 40 && same < 4; i++) { await wait(200); const now = doc().getElementsByTagName("*").length; same = now === n && !open() && !loading() && (now > 12 || i > 7) ? same + 1 : 0; n = now; }
      f.inert = false; return await work((js) => f.contentWindow.eval("(" + js + ")()"), doc);
    } catch { return null; } finally { giveBack(); f.remove(); } };
  const sized = ${JSON.stringify(SIZED_JS)}; let mine = [];
  const see = async ([w, h], themed) => { const at = w + "px 폭(처음부터 끝까지)"; return (await frame(location.href, [w, h], async (run) => {
      if (themed) mine = await run(sized); const walk = ${JSON.stringify(WALK_JS)}, parts = [{ at, lines: await run(walk) }];
      const raw = themed ? await run(${JSON.stringify(RAW_LINES_JS)}) : []; if (raw.length) parts.push({ at: "${SYSTEM_NAME}(이번에 만들거나 고친 것만 ${SYSTEM_NAME} 컴포넌트로 바꿈)", lines: raw });
      const other = themed ? await run(${JSON.stringify(FLIP_JS)}) : null; if (other) parts.push({ at: other.name + " 테마(" + w + "px)", lines: [...other.lines, ...(await run(walk)).filter((l) => /^(안 보임|올림):/.test(l))] }); return parts; })) ?? [{ at, lines: [], shut: true }]; };
  const shape = (u) => new URL(u, location.href).pathname.replace(/[^/]*\\d[^/]*/g, "#"), trail = globalThis.navigation?.entries?.() ?? [];
  const light = ${like ? like.light : now ? false : `(performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0) > ${SLOW_MS}`}, others = ${like ? JSON.stringify(like.others) : `light ? [] : [...new Map(trail.map((e) => e.url).filter((u) => u && shape(u) !== shape(location.href)).map((u) => [shape(u), u])).values()].slice(-3)`};
  const twins = Promise.all(others.map((u) => frame(u, [innerWidth, innerHeight], async (run, doc) => (shape(doc().URL) === shape(u) ? [new URL(u).pathname, await run(sized)] : null))));
  // 폭마다 새로 여니 둘씩 나란히 본다. 앞 폭에 있던 것은 다 모은 뒤에 뺀다.
  const sizes = [[innerWidth, innerHeight], ...${JSON.stringify(WIDTHS)}.filter(([w]) => Math.abs(w - innerWidth) > 60 && (!light || w === 390))], seenAt = []; let next = 0; const lane = async () => { while (next < sizes.length) { const i = next++; seenAt[i] = await see(sizes[i], i === 0); } }; await Promise.all([lane(), lane()]);
  for (const part of seenAt.flat()) { if (!part.at.startsWith("${SYSTEM_NAME}")) part.lines = part.lines.filter((l) => !had.has(kindAt(l)) && had.add(kindAt(l))); out.push(part); }
  out[0].like = { others, light }; const seen = (await twins).filter(Boolean); if (seen.length) out.push({ at: "다른 화면과 견줌(" + seen.map(([p]) => p).join(", ") + ")", lines: (${UNLIKE_JS})(mine, seen) });
  removeEventListener("focusin", moved, true); removeEventListener("focusout", left, true); return JSON.stringify(out); })()`;

export const AUDIT_JS = auditJs(true);
/** 지금 상태 그대로(열어 둔 창도) 페이지 끝까지 굴려 가며 찾은 줄들을 JSON 글로. */
export const WALK_LINES_JS = `(${WALK_JS})().then((lines) => JSON.stringify(lines))`;
/** like 를 주면 앞에 본 것과 같은 범위(견준 화면·폭)로 본다. 주지 않으면 이 탭에서 최근에 본 화면들과 견주고, 늦게 뜨는 페이지면 지금 폭과 휴대폰 폭만 본다. */
export const auditFramesJs = (like: AuditLike | null) => auditJs(false, like);

export type AuditPart = { at: string; lines: string[]; shut?: boolean; like?: AuditLike };
/** others 는 견준 다른 화면들. light 면 지금 폭과 휴대폰 폭만 봤다. */
export type AuditLike = { others: string[]; light: boolean };

/** 사람이 뷰포트 메뉴에서 찾은 것을 첨부 하나에 담을 줄과 그 수. */
export function auditList(json: string) {
  // 디자인 시스템이 아닌 것은 요소 선택의 「<이름> 아닌 것 N개 보기」 로 따로 본다.
  const parts = (JSON.parse(json) as AuditPart[]).filter((p) => !p.at.startsWith(SYSTEM_NAME));
  const found = parts.filter((p) => p.lines.length);
  return { count: found.reduce((n, p) => n + p.lines.length, 0), seen: parts.filter((p) => !p.shut && !/테마|견줌/.test(p.at)).length, text: found.map((p) => `${p.at}\n${p.lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}`).join("\n") };
}

const MAX_LINES = 15;
const MAX_RAW = 8;

/** audit 결과(AUDIT_JS)를 에이전트가 읽을 글로. */
export function auditText(json: string): string {
  const parts = JSON.parse(json) as AuditPart[];
  if (!parts.length) return "페이지가 열려 있지 않아 볼 수 없습니다. 주소를 열고 서버가 켜져 있는지 봅니다.";
  const shut = parts.filter((p) => p.shut).map((p) => p.at.split("(")[0]);
  const raw = parts.find((p) => p.at.startsWith(SYSTEM_NAME))?.lines ?? [];
  const found = parts.filter((p) => p.lines.length && !p.at.startsWith(SYSTEM_NAME));
  const system = raw.length ? `\n## ${SYSTEM_NAME} 로 그리지 않은 것\n이번 일에서 만들거나 고친 것이면 ${SYSTEM_NAME} 컴포넌트로 바꾸고, 그대로 두어야 하면 까닭을 보고합니다. 전부터 있던 것은 부탁받지 않았으면 건드리지 않습니다.\n${raw.slice(0, MAX_RAW).map((l, i) => `${i + 1}. ${l.slice(SYSTEM_NAME.length + 2)}`).join("\n")}${raw.length > MAX_RAW ? `\n…외 ${raw.length - MAX_RAW}개` : ""}` : "";
  const missed = shut.length ? `\n${shut.join("·")}은 이 페이지가 틀 안에서 열리지 않아 보지 못했습니다. ["set","viewport"] 로 폭을 바꿔 다시 봅니다.` : "";
  if (!found.length) return `어긋난 것을 찾지 못했습니다. 본 것: ${parts.filter((p) => !p.shut && !p.at.startsWith(SYSTEM_NAME)).map((p) => p.at).join(", ")}.${missed}${system}`;
  const said = found.map((p) => `## ${p.at}\n${p.lines.slice(0, MAX_LINES).map((l, i) => `${i + 1}. ${l}`).join("\n")}${p.lines.length > MAX_LINES ? `\n…외 ${p.lines.length - MAX_LINES}개` : ""}`);
  return `어긋나 보이는 것입니다. 일부러 그렇게 둔 것이면 두고, 나머지를 고칩니다. 뒤의 폭에는 앞에 없던 것만 적습니다.\n${said.join("\n")}${missed}${system}`;
}

/** line 은 `종류: 무엇 · 글 · 선택자`. still 은 고쳐 달라고 보냈는데 그대로인 것. width 는 지금 폭이 아닌 폭에서만 어긋났을 때 그 폭. */
export type Odd = { line: string; kind: string; say: string; text: string; selector: string; at: string; width: number | null; still?: boolean };

const oddOf = (line: string) => {
  const cut = line.indexOf(": "), last = line.lastIndexOf(" · "), mid = line.lastIndexOf(" · ", last - 1);
  return { line, kind: line.slice(0, cut), say: line.slice(cut + 2, mid), text: line.slice(mid + 3, last), selector: line.slice(last + 3) };
};
/** 앞뒤에 무엇이 끼어들면 선택자의 순번이 밀리고, 글을 고치거나 시간이 지나면(3분 전) 글이 달라진다. 둘 가운데 하나만 같아도 전부터 있던 것으로 본다. 글이 없는 것은 어떻게 어긋났는지까지 같아야 한다. 페이지가 옆으로 굴러가는 것은 무엇 때문이든 폭마다 하나로 본다. */
const marksOf = (o: ReturnType<typeof oddOf>) => (o.kind === "옆으로" ? [`${o.kind} ${parseInt(o.say)}`] : [`${o.kind} ${o.selector}`, o.text ? `${o.kind} "${o.text.replace(/[\d.]+/g, "#")}"` : `${o.kind} ${o.say}`]);
/** 순번을 뺀 자리. 글과 자리가 함께 바뀐 것을 짝지을 때 쓴다. 글 길이에 따라 어긋나는 것만 짝짓는다. 크기·여백은 한 곳을 고치고 옆의 것을 망가뜨린 것일 수 있다. */
const BY_TEXT = /^(잘림|넘침|겹침|꺾임)$/;
const seatOf = (o: ReturnType<typeof oddOf>) => `${o.kind} ${o.selector.replace(/:nth-of-type\(\d+\)/g, "").split(" > ").slice(-2).join(" > ")}`;

/** auditFramesJs 로 본 것 가운데 앞에(before) 없던 것. */
export function newOdds(before: readonly string[], parts: readonly AuditPart[]): Odd[] {
  const old = before.map(oddOf);
  const had = new Set(old.flatMap(marksOf));
  const now = parts.flatMap(({ at, lines }, i) => lines.map((line) => ({ ...oddOf(line), at: i ? at.split("(")[0] : "", width: (i && parseInt(at)) || null })));
  // 앞에 있던 것이 사라지고 같은 자리에 같은 종류가 생겼으면 글과 순번이 함께 바뀐 같은 것이다.
  const still = new Set(now.flatMap(marksOf));
  const gone = old.filter((o) => BY_TEXT.test(o.kind) && !marksOf(o).some((m) => still.has(m))).map(seatOf);
  return now.filter((o) => {
    if (marksOf(o).some((m) => had.has(m))) return false;
    const twin = gone.indexOf(seatOf(o));
    if (twin >= 0) gone.splice(twin, 1);
    return twin < 0;
  }).map((o) => ({ ...o, say: o.say.replace(/^\d+px 화면/, "화면") }));
}
