import { PATH_JS } from "./page-path";

/*
 * 화면끼리 견주기. 「목록 화면이랑 상세 화면이랑 왜 탭 크기가 달라」 처럼 한 화면만 봐서는 알 수 없는 것이다.
 * 같은 이름의 단추·탭, 필터 줄의 입력칸, 페이지 제목만 견준다. 필터 줄·제목 줄·표의 줄·창처럼 같은 자리의 것끼리만 본다. 빈 화면 가운데의 「추가하기」 나 로그인의 꽉 찬 「확인」 은 쓰임이 달라 견주지 않는다.
 */

/** 페이지에서 견줄 것을 [열쇠, 높이, 글자 크기, 이름, 선택자] 로. */
export const SIZED_JS = String.raw`() => { ${PATH_JS}
  const CONTROL = "button,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]),select,[role=button],[role=tab],[role=combobox]";
  const shown = (e) => e.getClientRects().length && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }), px = (v) => Math.round(parseFloat(v) * 10) / 10, clear = (v) => /^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(v);
  const boxed = (e) => { const c = getComputedStyle(e); return parseFloat(c.borderTopWidth) > 0 || !clear(c.backgroundColor); }, box = (e) => e.getBoundingClientRect(), tall = (e) => Math.round(box(e).height), mid = (e) => (box(e).top + box(e).bottom) / 2;
  const words = (e) => (e.innerText || "").replace(/\s+/g, " ").trim(), out = [], put = (key, e, at, name) => out.push([key, tall(e), px(getComputedStyle(at).fontSize), name, pathTo(e)]);
  const spot = (e) => (e.closest("[role=dialog],dialog") ? "창" : e.closest("tr,[role=row],li,article,[data-slot*=card]") ? "줄" : "");
  const all = [...document.querySelectorAll(CONTROL + ",a[href]")].slice(0, 400).filter((e) => shown(e) && !e.closest("nav,aside,[data-slot^=sidebar],[data-ab-pin]") && !e.parentElement.closest(CONTROL));
  const title = [...document.querySelectorAll("h1")].concat([...document.querySelectorAll("h2")]).find((e) => shown(e) && !spot(e) && !e.closest("nav,aside,[data-slot^=sidebar],[data-ab-pin]"));
  // 입력칸이나 제목과 한 줄에 있는지.
  const level = (e, o) => o !== e && !o.contains(e) && !e.contains(o) && Math.abs(mid(o) - mid(e)) < 12, line = (e) => spot(e) || (all.some((o) => o.matches("input,select,[role=combobox]") && level(e, o)) ? "필터" : title && level(e, title) ? "머리" : "");
  const full = (e) => box(e).width > 200 && box(e).width > box(e.parentElement).width * 0.9, ends = new Map();
  for (const e of all) { if (e.matches("input,select,[role=combobox]") || (!boxed(e) && !e.matches("[role=tab]"))) continue; const name = words(e); if (!name || name.length > 14 || /\d/.test(name)) continue; const tab = e.matches("[role=tab]"), at = line(e); if (!tab && (!at || full(e))) continue; put((tab ? "탭" : "단추") + "|" + at + "|" + name, e, e, name); if (!tab && at === "필터") { const y = Math.round(mid(e) / 12), last = ends.get(y); if (!last || box(e).right > box(last).right) ends.set(y, e); } }
  // 필터 줄의 맨 끝 단추는 이름이 달라도(「추가하기」 와 「항목 추가하기」) 같은 바탕색이면 같은 것으로 본다.
  const end = [...ends.values()][0]; if (end) put("끝|" + getComputedStyle(end).backgroundColor, end, end, words(end));
  // 테두리가 입력칸이 아니라 그것 하나만 감싼 상자에 있으면 그 상자로 본다.
  const shell = (e) => { for (let p = e, i = 0; p && i < 3 && (p === e || p.querySelectorAll(CONTROL).length === 1); p = p.parentElement, i++) if (boxed(p)) return p; return null; };
  const fields = all.filter((e) => e.matches("input,select,[role=combobox]") && !spot(e)).map(shell).filter((e) => e && !e.closest("form label")), lines = fields.filter((e) => fields.some((o) => o !== e && Math.abs(mid(o) - mid(e)) < 12) || all.some((o) => o.matches("button") && !e.contains(o) && Math.abs(mid(o) - mid(e)) < 12));
  if (lines.length > 1 && new Set(lines.map(tall)).size === 1) put("필터", lines[0], lines[0].querySelector("input,select") ?? lines[0], "필터 " + lines.length + "개");
  if (title && getComputedStyle(title).textAlign !== "center") put("제목", title, title, (title.innerText || "").replace(/\s+/g, " ").trim().slice(0, 20)); return out; }`;

/** (이 화면의 것, [[주소, 그 화면의 것]…]) 에서 다른 화면끼리는 같은데 여기만 다른 것을 audit 줄로. */
export const UNLIKE_JS = String.raw`(mine, seen) => { const lines = [], done = new Set();
  // 나란한 탭은 한 줄로 적는다.
  const row = (path) => path.slice(0, path.lastIndexOf(" > ")), beside = (h, font, path) => mine.filter((m) => m[0].startsWith("탭") && m[1] === h && m[2] === font && row(m[4]) === row(path)), tabs = (h, font, path) => { const all = beside(h, font, path); for (const m of all) done.add(m[0]); return all.map((m) => m[3]).join("/").slice(0, 40); };
  for (const [key, h, font, name, path] of mine) { if (done.has(key) || (key.startsWith("끝") && lines.some((l) => l.endsWith(" · " + path)))) continue; done.add(key); if (new Set(mine.filter((m) => m[0] === key).map((m) => m[1] + "/" + m[2])).size > 1) continue;
    const same = seen.map(([page, list]) => [page, list.filter((m) => m[0] === key)]).filter(([, l]) => l.length); if (same.length < (key === "제목" ? 2 : 1)) continue;
    const sizes = new Set(same.flatMap(([, l]) => l.map((m) => m[1] + "/" + m[2]))); if (sizes.size !== 1) continue; const [oh, of] = [...sizes][0].split("/").map(Number), where = same.map(([page]) => page).join(", "), what = key === "필터" ? "필터는 " : key === "제목" ? "제목은 " : key.startsWith("탭") ? "같은 탭은 " : key.startsWith("끝") ? "같은 자리 단추(" + same[0][1][0][3] + ")는 " : "같은 단추는 ", unsure = same.length < 2 ? "(견준 화면이 하나뿐이라 어느 쪽이 맞는지 봐야 함)" : "";
    // 제목 높이는 두 줄로 꺾여도 달라져 글자 크기만 본다.
    const off = key !== "제목" && Math.abs(h - oh) > 1 && Math.abs(h - oh) <= 24 ? ["높이 ", h, oh] : Math.abs(font - of) >= 1 ? ["글자 ", font, of] : null; if (off) lines.push("화면마다 다름: " + off[0] + off[1] + ", " + where + " 의 " + what + off[2] + unsure + " · " + (key.startsWith("탭") ? tabs(h, font, path) : name) + " · " + path); }
  return lines.slice(0, 12); }`;
