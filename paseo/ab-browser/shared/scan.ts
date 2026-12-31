import { PATH_JS } from "./page-path";
import { FEEL_JS, GAP_JS, PAGE_JS } from "./scan-more";

/**
 * 지금 보이는 화면에서 어긋난 것을 찾는 페이지 쪽 식. [{ el, kind, say, ask }] 를 돌려준다(say 는 무엇이 어긋났는지, ask 는 고쳐 달라는 말).
 * 헛짚으면 쓰지 않게 되므로 옆에 견줄 것이 뚜렷하거나 눈에 보이게 잘리고 겹친 것만 짚는다. 일부러 얹은 것(입력칸 속 아이콘, 떠 있는 상자)은 뺀다.
 */
export const SCAN_JS = String.raw`(() => {
  const onPage = (e) => { const r = e.getBoundingClientRect(); if (!(r.width > 1 && r.height > 1 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth)) return false; return e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const words = (e) => (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim();
  const name = (e) => { const t = words(e) || e.getAttribute("aria-label") || e.getAttribute("title") || (e.matches("[placeholder]") ? e : e.querySelector("[placeholder]"))?.getAttribute("placeholder") || ""; return t ? "「" + (t.length > 20 ? t.slice(0, 20) + "…" : t) + "」" : e.tagName.toLowerCase(); };
  const kindOf = (e) => e.tagName + "|" + (e.getAttribute("class") ?? "") + "|" + (e.getAttribute("data-slot") ?? "");
  const clear = (v) => /^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(v), filled = (c) => !clear(c.backgroundColor);
  const out = [], add = (el, kind, say, ask) => { if (!out.some((o) => o.el === el || (o.el.contains(el) && o.kind === kind && kind !== "겹침"))) out.push({ el, kind, say, ask }); };
  const all = [...document.body.querySelectorAll("*")].slice(0, 8000).filter((e) => !e.closest("[data-ab-pin],script,style,noscript,[inert]") && onPage(e));
  const CONTROL = "button,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]),select,[role=button],[role=tab],[role=combobox]";
  // 나란한 단추·입력칸(바탕이나 테두리가 보이는 것)의 높이
  const rowOf = (e) => { let p = e.parentElement; for (let i = 0; p && i < 3 && p.children.length < 2; i++) p = p.parentElement; return p; }, rows = new Map();
  const boxed = (e) => { const c = getComputedStyle(e); return parseFloat(c.borderTopWidth) > 0 || filled(c) || c.boxShadow !== "none"; };
  // 테두리가 입력칸이 아니라 그것 하나만 감싼 상자에 있으면 그 상자로 본다.
  const shell = (e) => { if (boxed(e)) return e; if (!e.matches("input,select")) return null; for (let p = e.parentElement, i = 0; p && i < 2 && p.querySelectorAll(CONTROL).length === 1; p = p.parentElement, i++) if (boxed(p)) return p.getBoundingClientRect().height - e.getBoundingClientRect().height <= 24 ? p : null; return null; };
  // 입력칸 옆 「?」 같은 동그란 아이콘 단추는 본래 작게 둔다.
  const round = (e) => { const r = e.getBoundingClientRect(); return !e.matches("input,select") && Math.abs(r.width - r.height) < 2 && parseFloat(getComputedStyle(e).borderTopLeftRadius) >= r.height / 2 - 1; };
  for (const c of all) if (c.matches(CONTROL) && !c.parentElement.closest(CONTROL)) { const e = shell(c), p = e && !round(e) && rowOf(e); if (p) rows.set(p, [...(rows.get(p) ?? []), e]); }
  const tall = (e) => Math.round(e.getBoundingClientRect().height), mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
  const folds = (e) => { const r = document.createRange(), walk = document.createTreeWalker(e, 4), mids = []; for (let t = walk.nextNode(); t; t = walk.nextNode()) if (t.nodeValue.trim()) { r.selectNodeContents(t); for (const x of r.getClientRects()) if (x.width > 1 && x.height > 1) mids.push(x.top + x.height / 2); } return mids.length > 1 && Math.max(...mids) - Math.min(...mids) > 10; };
  const lined = [...rows.values()].flatMap((list) => { const lines = []; for (const e of list) { const l = lines.find((l) => Math.abs(mid(l[0]) - mid(e)) < 12); l ? l.push(e) : lines.push([e]); } return lines; });
  // 줄마다 똑같이 되풀이되는 크기 차이(카드마다 작은 「되돌리기」와 「완료」)는 정해 둔 것이다.
  const pairOf = (l) => l.map((e) => kindOf(e) + "|" + tall(e)).join("/"), again = new Map(); for (const l of lined) again.set(pairOf(l), (again.get(pairOf(l)) ?? 0) + 1);
  { for (const l of lined) { if (again.get(pairOf(l)) > 1) continue; const count = new Map(); for (const e of l) count.set(tall(e), (count.get(tall(e)) ?? 0) + 1); if (count.size < 2) continue; const [most, n] = [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0], mate = l.find((x) => tall(x) === most);
      for (const e of l) { const o = e.matches("button,[role=button]") && folds(e) && l.find((x) => x !== e && x.matches("button,[role=button]") && tall(e) - tall(x) > 6 && !folds(x)); if (o) add(e, "꺾임", "단추 글이 두 줄로 꺾여 높이 " + tall(e) + ", 옆은 " + tall(o), "단추 글이 한 줄에 들어가게 해 주세요(지금 두 줄로 꺾여 높이 " + tall(e) + ", 옆은 " + tall(o) + ")"); }
      if (n === 1 && l.length === 2 && !l.some(folds)) { const [a, b] = l, far = Math.abs(tall(a) - tall(b)); if (far > 1 && far <= 12) { const e = tall(a) < tall(b) ? a : b, o = e === a ? b : a; add(e, "크기", "높이 " + tall(e) + ", 나란한 " + name(o) + " 은(는) " + tall(o), "나란한 " + name(e) + "(높이 " + tall(e) + ")와 " + name(o) + "(높이 " + tall(o) + ")의 높이를 같게 맞춰 주세요"); continue; } }
      if (n > 1) for (const e of l) if (Math.abs(tall(e) - most) > 1 && Math.abs(tall(e) - most) <= 12) add(e, "크기", "높이 " + tall(e) + ", 나란한 " + name(mate) + " 은(는) " + most, "높이를 나란한 " + name(mate) + " 와 같게 맞춰 주세요(지금 " + tall(e) + ", 옆은 " + most + ")"); } }
  // 되풀이되는 줄의 같은 자리에 있는 아이콘 가운데 혼자 크기가 다른 것
  const icons = all.filter((e) => e.matches("svg") && !e.parentElement.closest("svg")), wide = (e) => Math.round(e.getBoundingClientRect().width * 2) / 2;
  const spins = (e) => e.getAnimations({ subtree: true }).length > 0 || e.parentElement.getAnimations().length > 0;
  /** 부모 안에서 같은 태그끼리의 자리: 다른 줄의 같은 칸·같은 순서 아이콘과 견준다. */
  const seatOf = (e) => { const same = [...e.parentElement.children].filter((n) => n.tagName === e.tagName); return [e.tagName, same.indexOf(e), same.length]; };
  const down = (n, way) => way.reduce((n, [tag, nth, of]) => { const same = n ? [...n.children].filter((c) => c.tagName === tag) : []; return same.length === of ? same[nth] : null; }, n);
  for (const e of icons) { if (spins(e)) continue; const path = []; for (let at = e, up = 0; (up < 4 || (up < 7 && e.closest("tr")?.contains(at))) && at.parentElement && at !== document.body; path.unshift(seatOf(at)), at = at.parentElement, up++) {
    // 한 단추에 그림이 여럿이면 같은 그림끼리만 견주고, 같은 상자의 옆것도 이 크기면 그 상자가 통째로 다른 크기인 것이다.
    const many = path.length && path.at(-1)[2] > 1, twin = path.some(([tag, nth, of], k) => of > 1 && Array.from({ length: of }, (_, m) => m).some((m) => { const o = m !== nth && down(at, [...path.slice(0, k), [tag, m, of], ...path.slice(k + 1)]); return o && wide(o) === wide(e); })); if (twin) break;
    const peers = [...at.parentElement.children].filter((n) => n !== at && n.tagName === at.tagName && n.getAttribute("data-slot") === at.getAttribute("data-slot")).map((n) => down(n, path)).filter((n) => !many || (n && n.innerHTML === e.innerHTML)).filter((n) => n && onPage(n) && !spins(n));
    if (peers.length < 2) continue; const w = wide(peers[0]); if (peers.every((n) => wide(n) === w) && Math.abs(wide(e) - w) >= 1) add(e, "크기", "아이콘 " + wide(e) + ", 옆의 " + peers.length + "개는 " + w, "아이콘 크기를 옆의 " + peers.length + "개와 같게 맞춰 주세요(지금 " + wide(e) + ", 옆은 " + w + ")"); break; } }
  // 되풀이되는 줄마다 같은 자리에 있는 같은 이름의 단추 가운데 혼자 높이가 다른 것
  for (const e of [...rows.values()].flat()) { if (!e.matches("button,[role=button]") || !words(e) || folds(e)) continue; const path = []; for (let at = e, up = 0; up < 5 && at.parentElement && at !== document.body; path.unshift(seatOf(at)), at = at.parentElement, up++) {
    const peers = [...at.parentElement.children].filter((n) => n !== at && n.tagName === at.tagName).map((n) => down(n, path)).filter((n) => n && onPage(n) && words(n) === words(e) && !folds(n));
    if (peers.length < 2) continue; const h = tall(peers[0]); if (peers.every((n) => tall(n) === h) && Math.abs(tall(e) - h) > 1 && Math.abs(tall(e) - h) <= 24) add(e, "크기", "높이 " + tall(e) + ", 다른 줄의 같은 단추 " + peers.length + "개는 " + h, "높이를 다른 줄의 같은 단추와 같게 맞춰 주세요(지금 " + tall(e) + ", 다른 줄은 " + h + ")"); break; } }
  // 나란히 놓인 같은 칸인데 너비가 제각각(화면 밖으로 이어지는 칸까지 센다). 안이 서로 다른 칸(메뉴·본문·상세)이나 사진 띠는 본래 다르다.
  const alike = (kids) => new Set(kids.map((k) => k.firstElementChild ? kindOf(k.firstElementChild) : k.tagName)).size === 1 && kids.every((k) => words(k));
  for (const p of all) { const c = getComputedStyle(p); if (!/flex/.test(c.display) || c.flexDirection.startsWith("column") || p.children.length < 3) continue; const kids = [...p.children].filter((k) => k.getBoundingClientRect().width > 1 && getComputedStyle(k).position !== "absolute"), r = kids.map((k) => k.getBoundingClientRect()), w = r.map((x) => Math.round(x.width));
    if (kids.length < 3 || kids.filter(onPage).length < 2 || new Set(kids.map(kindOf)).size > 1 || new Set(kids.map((k) => getComputedStyle(k).flexGrow)).size > 1 || !alike(kids) || r.some((x) => x.width < 160 || x.height < 80 || Math.abs(x.top - r[0].top) > 1) || Math.max(...w) - Math.min(...w) <= 4) continue; const list = [...new Set(w)].slice(0, 4).join("·"); add(p, "너비", "나란한 칸 " + kids.length + "개의 너비가 다름(" + list + ")", "나란한 칸 " + kids.length + "개의 너비를 같게 맞춰 주세요(지금 " + list + ")"); }
  // 글자가 그려지는 자리(줄마다). 줄 높이가 아니라 글자 높이로 본다.
  const ink = new Map(), seat = document.createRange();
  for (const e of all) { if (e.closest("svg,select,textarea,pre,code")) continue; const rs = [], c = getComputedStyle(e); if (parseFloat(c.fontSize) < 2 || clear(c.color)) continue;
    for (const n of e.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) { seat.selectNodeContents(n); for (const r of seat.getClientRects()) { const h = Math.min(r.height, parseFloat(c.fontSize) * 0.72), y = (r.top + r.bottom) / 2; if (r.width > 1) rs.push({ left: r.left, right: r.right, top: y - h / 2, bottom: y + h / 2 }); } } if (rs.length) ink.set(e, rs); }
  // 그 자리에 정말 이것이 그려지는지. 다른 것에 가렸거나 화면 낭독기용이면 아니다.
  const drawn = (e, x, y) => { if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false; const t = document.elementFromPoint(x, y); return !!t && (e.contains(t) || t.contains(e)); };
  // 감싼 상자들이 굴러가거나 잘라 보이는 범위. 굴러 올라간 글은 상자 밖 제목 자리에 있어도 보이지 않는다.
  const panes = new Map(), paneOf = (p) => { if (!p || p === document.body) return { left: -1e9, right: 1e9, top: -1e9, bottom: 1e9 }; if (panes.has(p)) return panes.get(p); const c = getComputedStyle(p), up = c.position === "fixed" ? paneOf(null) : paneOf(p.parentElement), r = p.getBoundingClientRect(), x = c.overflowX !== "visible", y = c.overflowY !== "visible"; const pane = { left: x ? Math.max(up.left, r.left) : up.left, right: x ? Math.min(up.right, r.right) : up.right, top: y ? Math.max(up.top, r.top) : up.top, bottom: y ? Math.min(up.bottom, r.bottom) : up.bottom }; panes.set(p, pane); return pane; };
  const seen = (e, r) => { const cut = paneOf(e); return { left: Math.max(r.left, cut.left), right: Math.min(r.right, cut.right), top: Math.max(r.top, cut.top), bottom: Math.min(r.bottom, cut.bottom) }; };
  for (const [e, rs] of ink) { const right = Math.max(...rs.map((r) => r.right)), left = Math.min(...rs.map((r) => r.left)), bottom = Math.max(...rs.map((r) => r.bottom)), top = Math.min(...rs.map((r) => r.top)); let told = false;
    // 넘겨 보는 띠(캐러셀)는 끝 칸이 반쯤 보이는 것이 보통이다: 같은 칸이 띠 밖에 더 있으면 잘린 글이 아니다.
    const slides = (p, r) => { for (let k = e; k && k !== p; k = k.parentElement) { const b = k.getBoundingClientRect(); if (b.right <= r.right + 2) continue; const more = [k.previousElementSibling, k.nextElementSibling].some((n) => n && kindOf(n) === kindOf(k) && Math.abs(n.getBoundingClientRect().width - b.width) < 2); if (more) return true; } return false; };
    for (let p = e, i = 0; p && p !== document.body && i < 8; p = p.parentElement, i++) { const c = getComputedStyle(p), r = p.getBoundingClientRect(); if (c.position === "fixed") break; const hideX = /hidden|clip/.test(c.overflowX), rollX = /auto|scroll/.test(c.overflowX), hideY = /hidden|clip/.test(c.overflowY), rollY = /auto|scroll/.test(c.overflowY), dots = [e, p].some((x) => { const s = getComputedStyle(x); return s.textOverflow === "ellipsis" || s.webkitLineClamp !== "none"; });
      if (!told && !dots && !e.title && hideX && right - r.right > 2 && r.right > left + 4 && r.width > 8 && right - r.right < 400 && !slides(p, r) && drawn(e, r.right - 2, (top + bottom) / 2)) { told = true; add(e, "잘림", "글 오른쪽 " + Math.round(right - r.right) + "px 가 잘림", "글이 잘리지 않게 해 주세요(지금 오른쪽 " + Math.round(right - r.right) + "px 가 잘림)"); }
      if (!told && !dots && hideY && rs.length === 1 && bottom - r.bottom > 3 && top < r.bottom - 3 && r.height > 8 && drawn(e, (left + Math.min(right, r.right)) / 2, r.bottom - 2)) { told = true; add(e, "잘림", "글 아래쪽 " + Math.round(bottom - r.bottom) + "px 가 잘림", "글이 잘리지 않게 해 주세요(지금 아래쪽 " + Math.round(bottom - r.bottom) + "px 가 잘림)"); }
      if (!told && !hideX && !rollX && (parseFloat(c.borderRightWidth) > 0 || filled(c)) && r.width > 20 && right - r.right > 2 && left >= r.left - 1 && left < r.right && drawn(e, right - 1, (top + bottom) / 2)) { told = true; add(e, "넘침", "글이 상자 오른쪽으로 " + Math.round(right - r.right) + "px 나옴", "글이 상자 밖으로 나오지 않게 해 주세요(지금 오른쪽으로 " + Math.round(right - r.right) + "px 나옴)"); }
      if (rollX || rollY || (hideX && right > r.right)) told = true; }
    const shown = rs.map((r) => seen(e, r)).filter((r) => r.right - r.left > 3 && r.bottom - r.top > 3); if (shown.length) ink.set(e, shown); else ink.delete(e); }
  // 글·아이콘·단추끼리 겹친 것. 떠 있는 것(고정·붙박이·모달)과 그 아래는 견주지 않는다.
  const items = [...ink].flatMap(([e, rs]) => rs.map((r) => ({ e, r }))); for (const e of [...all.filter((e) => e.matches(CONTROL) && !words(e)), ...icons]) items.push({ e, r: seen(e.parentElement, e.getBoundingClientRect()) });
  const layer = (e) => { for (let p = e; p && p !== document.body; p = p.parentElement) { const c = getComputedStyle(p); if (/fixed|sticky/.test(c.position) || (c.position === "absolute" && +c.zIndex > 0)) return p; } return null; };
  // 띠를 넘기는 단추처럼, 굴러가거나 잘리는 상자 바깥에서 그 위에 띄운 단추
  const rollOf = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 2) return p; return null; };
  const floats = (e) => { const b = e.closest(CONTROL); for (let p = b, i = 0; p && i < 3; p = p.parentElement, i++) if (getComputedStyle(p).position === "absolute") return true; return false; };
  const steers = (a, b) => floats(a) && rollOf(b) && !rollOf(b).contains(a);
  const within = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  items.sort((a, b) => a.r.top - b.r.top);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length && items[j].r.top < items[i].r.bottom - 3; j++) { const a = items[i], b = items[j]; if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
    const l = Math.max(a.r.left, b.r.left), x = Math.min(a.r.right, b.r.right) - l, t = Math.max(a.r.top, b.r.top), y = Math.min(a.r.bottom, b.r.bottom) - t; if (x <= 3 || y <= 3 || layer(a.e) !== layer(b.e) || !(drawn(a.e, l + x / 2, t + y / 2) || drawn(b.e, l + x / 2, t + y / 2))) continue;
    if (steers(a.e, b.e) || steers(b.e, a.e)) continue;
    if ([a, b].some((v) => v.e.matches("svg") && x * y < (v.r.right - v.r.left) * (v.r.bottom - v.r.top) * 0.35)) continue;
    if ([a, b].some((v) => v.e.matches(CONTROL + ",svg")) && (within(a.r, b.r) || within(b.r, a.r))) continue;
    add(b.e, "겹침", name(a.e) + " 와 겹침(" + Math.round(x) + "×" + Math.round(y) + "px)", name(a.e) + " 와 겹치지 않게 해 주세요"); }
  ${GAP_JS}
  ${FEEL_JS}
  ${PAGE_JS}
  // 사용자가 「일부러 그런 것」으로 넘긴 것. 같은 모양이 같은 크기로 어긋난 것은 다른 화면에서도 넘긴다.
  const passed = (() => { try { return JSON.parse(localStorage.getItem("ab-odd-ok") ?? "[]"); } catch { return []; } })();
  for (const o of out) o.id = [o.kind, kindOf(o.el), o.say.replace(/「[^」]*」/g, "")].join("|");
  const got = out.filter((o) => !passed.includes(o.id)); got.passed = out.filter((o) => passed.includes(o.id)); return got;
})()`;
