import { SYSTEM, SYSTEM_NAME, SYSTEM_PREFIX } from "./design-system";
import type { ElementKind } from "./extension";
import { PATH_JS } from "./page-path";

const KINDS: [string, ElementKind][] = [["button,[role=button]", "button"], ["[role=checkbox],input[type=checkbox]", "checkbox"], ["[role=switch]", "switch"], ["[role=radio],input[type=radio]", "radio"], ["select,[role=combobox]", "select"], ["[role=tab]", "tabs"], ["textarea", "textarea"], ["input:not([type=hidden],[type=file])", "input"], ["table", "table"]];

/** 페이지 안에서 요소를 누가 그렸는지 보는 함수들: 이름·글·React 컴포넌트·디자인 시스템 컴포넌트인지. */
export const MADE_JS = `
  const name = (el) => { const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean) : [];
    return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + cls.slice(0, 3).map((c) => "." + c).join(""); };
  const words = (el) => (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200);
  // 개발 서버의 React 는 요소의 JSX 를 쓴 컴포넌트(안쪽부터)와, webpack 이면 파일까지 들고 있다. 코드에서 바로 찾게 함께 적는다. 배포본은 이름이 줄어 있어 적지 않는다.
  const fiberOf = (el) => { const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$")), f = key && el[key]; return f && "_debugOwner" in f ? f : null; };
  const owners = (f) => { const list = []; for (let n = f._debugOwner; n && list.length < 10; n = n._debugOwner ?? n.owner) { const t = n.type, name = n.name || t?.displayName || t?.name || t?.render?.name || t?.type?.name; if (name && !list.some((o) => o.name === name)) list.push({ name, props: n.memoizedProps }); } return list; };
  // 디자인 시스템 컴포넌트면 그 이름과 넘긴 옵션, 그것을 쓴 컴포넌트. 아니면 태그와 그것을 그린 컴포넌트.
  // XxTable.Cell(Xx 는 디자인 시스템의 앞글자)처럼 묶음 속 이름(TableCell)에는 앞글자가 없어, 그 요소나 감싼 요소의 data-slot(table-cell)과 같은 이름이면 디자인 시스템으로 본다.
  const options = (props) => Object.entries(props ?? {}).filter(([k, v]) => !/^(children|className|style|id|type|href|name|value|role|tabIndex|key|to)$|^(aria|data|on)[-A-Z]/.test(k) && (v === true || typeof v === "number" || (typeof v === "string" && /^[\\w.-]{1,24}$/.test(v)))).slice(0, 5).map(([k, v]) => v === true ? k : k + "=" + v).join(" ");
  const identity = (el) => { const f = fiberOf(el), list = f ? owners(f) : []; if (!list.length) return "";
    const parts = new Map(); for (let n = el.closest("[data-slot]"), i = 0; n && i < 6; n = n.parentElement?.closest("[data-slot]"), i++) { const w = n.getAttribute("data-slot").split("-").map((w) => w.slice(0, 1).toUpperCase() + w.slice(1)); if (w.length > 1) parts.set(w.join(""), "${SYSTEM_PREFIX}" + w[0] + "." + w.slice(1).join("")); }
    const slot = el.closest("[data-slot]")?.getAttribute("data-slot"), system = ${SYSTEM ? `(o) => /^${SYSTEM_PREFIX}[A-Z]/.test(o.name) ? o.name : parts.get(o.name) ?? (slot && o.name.toLowerCase() === slot + "impl" ? "${SYSTEM_PREFIX}" + o.name.slice(0, -4) : undefined)` : "() => undefined"};
    const i = list.findIndex(system), last = list.findLastIndex(system), at = list[last + 1]?.name;
    if (i < 0) return el.tagName.toLowerCase() + " · " + at;
    const opts = options(list[i].props);
    return [system(list[i]) + (opts ? " " + opts : ""), last > i ? system(list[last]) : "", at].filter(Boolean).join(" · "); };
  // 직접 그린 단추·입력칸·표. 디자인 시스템을 쓰는 개발 화면에서만 판단하고, 바꿀 만한 컴포넌트 이름을 돌려준다.
  const KINDS = ${JSON.stringify(KINDS.map(([selector, kind]) => [selector, SYSTEM?.components[kind] ?? ""]))};
  const systemUsed = () => [...document.querySelectorAll("[data-slot]")].slice(0, 60).some((el) => /^${SYSTEM_PREFIX}/.test(identity(el)));
  const rawOf = (el) => { const kind = KINDS.find(([sel]) => el.matches(sel)); if (!kind || !fiberOf(el) || /^${SYSTEM_PREFIX}|· ${SYSTEM_PREFIX}/.test(identity(el))) return ""; const r = el.getBoundingClientRect(); return r.width >= 8 && r.height >= 8 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? kind[1] : ""; };`;

/** 이 화면에서 디자인 시스템으로 그리지 않은 단추·입력칸·표를 `<이름>: 무엇 · 글 · 선택자` 줄로. 같은 컴포넌트가 같은 모양으로 되풀이한 것은 한 줄이다. */
export const RAW_LINES_JS = `() => { ${PATH_JS} ${MADE_JS}
  if (!systemUsed()) return []; const groups = new Map();
  for (const el of document.querySelectorAll("button,input,textarea,select,table,[role]")) { if (el.closest("[data-ab-pin]")) continue; const to = rawOf(el); if (!to) continue; const by = owners(fiberOf(el))[0]?.name ?? "", key = [to, by, el.tagName, el.getAttribute("class")].join("|"), group = groups.get(key); if (group) group.n++; else groups.set(key, { n: 1, to, by, el }); }
  return [...groups.values()].map(({ n, to, by, el }) => "${SYSTEM_NAME}: 직접 그린 " + el.tagName.toLowerCase() + (n > 1 ? " " + n + "곳" : "") + (by ? "(" + by + ")" : "") + ", 후보 " + to + " · " + (words(el) || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").slice(0, 40) + " · " + pathTo(el)); }`;
