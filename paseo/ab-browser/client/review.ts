import { icon } from "../shared/icons";
import { type Before, sameLook, sigJs } from "./before";
import { DETAIL_JS } from "../shared/detail";
import { isDefault, plainNote, propName, shownValue, tuneCheckJs, type TuneRedo, type TuneWant } from "./tune";
import { reportUse } from "./web";

/*
 * 보낸 지적 확인(네이티브 탭 전용). 작성창에서 보낸 요소를 기억해 두고, 그 세션의 턴이 끝나면 툴바 아래에 한 줄로 하나씩 다시 보여 준다.
 * 「확인」은 다음 지적으로 넘기고, 「다시 요청」은 같은 요소로 요청 입력칸을 다시 연다.
 * 요소는 저장한 선택자가 정확히 하나에 맞을 때만 짚는다. 앱을 다시 불러오면 기억도 사라진다.
 */

export interface SentPick {
  n: number;
  note: string;
  detail: string;
  /** html 부터 그 요소까지의 자리. 선택자가 하나로 좁혀지지 않을 때 쓴다. */
  path: string;
  /** 「바로 조절」로 정한 값. 세션이 고친 뒤 이 값대로인지 견준다. */
  want?: TuneWant[];
  /** 고른 순간의 모습. 찍지 못했으면 없다. */
  before?: Before | null;
  /** 「다시 요청」 때 조절 판에 다시 채울 값. */
  redo?: TuneRedo;
}

interface El {
  style: { display: string };
  innerHTML: string;
  textContent: string | null;
  title: string;
  disabled: boolean;
  querySelector(selector: string): El;
  setAttribute(name: string, value: string): void;
  classList: { toggle(name: string, on: boolean): void };
  addEventListener(type: "click" | "mouseenter" | "mouseleave", listener: () => void): void;
}

/*
 * 첨부한 요소에 붙이는 번호 핀. 페이지 맨 위 고정 상자로 그리고, 스크롤·크기·DOM 이 바뀌면 다시 맞춘다.
 * 요소가 페이지에서 사라지면 그 핀은 감춘다. 다른 문서로 가면 핀도 함께 사라진다(엉뚱한 요소에 다시 붙이지 않는다).
 * keep(ids) 은 작성창에 남은 첨부의 핀만 남긴다. 확인 중인 요소(REVIEW)는 테두리까지 그리고 drop 으로만 지운다.
 */
const REVIEW = "review";
/** 이번에 새로 어긋난 것(fresh.ts)의 테두리. */
const ODD = "odd";
const PINS_JS = `(window.__abPins ??= (() => {
    const list = new Map();
    let queued = false;
    const draw = () => { queued = false; for (const p of list.values()) { const r = p.el.getBoundingClientRect(), on = p.el.isConnected && (r.width > 0 || r.height > 0);
      Object.assign(p.box.style, on ? { display: "block", left: Math.max(2, r.left - 9) + "px", top: Math.max(2, r.top - 9) + "px" } : { display: "none" });
      if (p.ring) Object.assign(p.ring.style, on ? { display: "block", left: r.left - 3 + "px", top: r.top - 3 + "px", width: r.width + 6 + "px", height: r.height + 6 + "px" } : { display: "none" }); } };
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
    const mo = new MutationObserver((records) => records.some((r) => !r.target.closest || !r.target.closest("[data-ab-pin]")) && queue()), ro = new ResizeObserver(queue);
    const listen = (on) => { const f = on ? addEventListener : removeEventListener; f("scroll", queue, true); f("resize", queue); f("transitionend", queue, true);
      if (on) { mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] }); ro.observe(document.body); } else { mo.disconnect(); ro.disconnect(); } };
    const layer = (id, css) => { const box = document.createElement("div"); box.setAttribute("data-ab-pin", id); box.setAttribute("aria-hidden", "true");
      box.style.cssText = "position:fixed;pointer-events:none;box-sizing:border-box;" + css; document.documentElement.append(box); return box; };
    const remove = (id) => { const p = list.get(id); if (!p) return; p.box.remove(); p.ring?.remove(); list.delete(id); if (!list.size) listen(false); };
    return {
      add(id, n, el, ring, color = "#3b82f6") { remove(id); if (!list.size) listen(true);
        const edge = ring ? layer(id, "z-index:2147483645;border:2px solid " + color + ";border-radius:4px;box-shadow:0 0 0 1px rgba(255,255,255,.7)") : null;
        const box = layer(id, "z-index:2147483646;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:" + color + ";color:#fff;font:600 11px/18px -apple-system,BlinkMacSystemFont,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff,0 1px 4px rgba(0,0,0,.4)");
        box.textContent = n; list.set(id, { el, box, ring: edge }); draw(); },
      keep(ids) { for (const id of [...list.keys()]) if (id !== "${REVIEW}" && id !== "${ODD}" && !ids.includes(id)) remove(id); },
      drop: remove,
      /** 그 요소에 이미 붙은 첨부. */
      of(el) { for (const [id, p] of list) if (id !== "${REVIEW}" && id !== "${ODD}" && p.el === el) return id; return ""; },
    };
  })())`;

/** 마지막으로 고른 요소(__abPicked)에 핀을 붙이고 그 요소의 자리(SentPick.path)를 돌려준다. */
export const pinJs = (id: string, n: number) => `(() => {
  const el = window.__abPicked;
  if (!el || !el.isConnected) return "";
  ${DETAIL_JS}
  ${PINS_JS}.add(${JSON.stringify(id)}, ${n}, el);
  const path = [];
  for (let e = el; e && e.nodeType === 1; e = upOf(e)) path.unshift(step(e));
  return path.join(" > ");
})()`;
export const pinsJs = (ids: string[]) => `window.__abPins && window.__abPins.keep(${JSON.stringify(ids)})`;
/** 그 요소에 주황 테두리와 번호를 두른다. go 면 폭이 바뀐 뒤 화면 안으로 굴린다. */
export const oddJs = (selector: string, n: number, go: boolean) => `(async () => { const pins = ${PINS_JS}; pins.drop("${ODD}"); ${go ? "await new Promise((r) => setTimeout(r, 300));" : ""}
  let el = null; try { el = document.querySelector(${JSON.stringify(selector)}); } catch {} if (!el || !el.getClientRects().length) return false;
  ${go ? 'const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: "center", inline: "nearest" });' : ""} pins.add("${ODD}", ${n}, el, true, "#d97706"); return true; })()`;
export const ODD_OFF_JS = `window.__abPins && window.__abPins.drop("${ODD}")`;
const DROP_JS = `window.__abPins && window.__abPins.drop("${REVIEW}")`;
/** 확인 중인 요소를 지금 고른 요소로 두고 상세 정보를 다시 읽는다. 짚지 못한 상태면 null. */
/** 지금 보이는 테마(「다크」·「라이트」). 다크 모드가 없는 페이지면 "". */
export const THEME_JS = `(() => { ${DETAIL_JS} return theme(); })()`;
/** 첨부 글의 theme 줄. */
export const themeOf = (detail: string) => /^theme: (.+)$/m.exec(detail)?.[1] ?? "";
const TINTED = /color$|shadow/;
const AGAIN_JS = `(() => { const el = window.__abPicked = window.__abReview; if (!el || !el.isConnected) return null; ${DETAIL_JS} return detail(el); })()`;

const LOST_JS = "!window.__abReview?.isConnected";
const SHOWN_JS = `(() => { const el = window.__abReview, r = el?.getBoundingClientRect(); return !!r && r.width >= 1 && r.height >= 1 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }); })()`;

const lineOf = (detail: string, key: string) => detail.split("\n").find((l) => l.startsWith(`${key}: `))?.slice(key.length + 2) ?? "";
const urlOf = (detail: string) => detail.split("\n", 1)[0].replace(/^\[브라우저 요소\]\s*/, "");

/** 그 지적의 요소를 찾아 화면 안으로 옮기고 테두리와 번호를 붙인다. "ok"·"hidden"(닫힌 메뉴 속처럼 지금 안 보임)·"gone"(못 찾음)·"page"(다른 페이지) 를 돌려준다. */
const findJs = (pick: SentPick) => `(() => {
  ${DETAIL_JS}
  const pins = ${PINS_JS};
  pins.drop("${REVIEW}");
  window.__abReview = null;
  const at = (url) => { try { const u = new URL(url); return u.origin + u.pathname; } catch { return url; } };
  if (at(${JSON.stringify(urlOf(pick.detail))}) !== at(location.href)) return "page";
  const one = (selector) => { try { const all = document.querySelectorAll(selector); return all.length === 1 ? all[0] : null; } catch { return null; } };
  let el = one(${JSON.stringify(lineOf(pick.detail, "selector").replace(/ \(일치 \d+개\)$/, "")) });
  if (!el) {
    const moved = one(${JSON.stringify(pick.path)});
    if (moved && ((words(moved) && words(moved) === ${JSON.stringify(lineOf(pick.detail, "text"))}) || ${JSON.stringify(lineOf(pick.detail, "element"))}.startsWith(name(moved) + " "))) el = moved;
  }
  // 순서를 바꾸면 그 자리에는 다른 것이 와 있다. 글이 달라졌고 같은 글의 같은 요소가 하나 있으면 그것이다.
  const said = ${JSON.stringify(lineOf(pick.detail, "text"))}, kind = ${JSON.stringify(lineOf(pick.detail, "element").replace(/ \(.*$/, ""))};
  if (said && (!el || words(el) !== said)) {
    const all = [...document.getElementsByTagName(kind.split(/[.#]/)[0])].filter((e) => words(e) === said && name(e) === kind);
    if (all.length === 1) el = all[0];
  }
  // 없앤 자리에 뒤엣것이 당겨져 와 있으면 그것은 고른 요소가 아니다.
  if (${!!pick.want?.some(([k]) => k === "#gone")} && el && (said ? words(el) !== said : name(el) !== kind)) el = null;
  // 뱃지 컴포넌트로 바꾸면 태그가 달라진다. 감싼 상자 안에서 같은 글을 찾는다.
  if (${!!pick.want?.some(([k]) => k === "#badge")} && said && (!el || words(el) !== said)) {
    let box = null; for (let path = ${JSON.stringify(pick.path)}; !box && path.includes(" > "); ) { path = path.slice(0, path.lastIndexOf(" > ")); box = one(path); }
    const same = [...(box ?? document.body).querySelectorAll("*")].filter((e) => words(e) === said && !e.closest("[data-ab-pin]"));
    el = same[0] ?? el;
  }
  if (!el) return "gone";
  const r = el.getBoundingClientRect();
  window.__abReview = el;
  if (r.width < 1 || r.height < 1 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return "hidden";
  if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) el.scrollIntoView({ block: "center", inline: "nearest" });
  pins.add("${REVIEW}", ${pick.n}, el, true);
  return "ok";
})()`;

export const REVIEW_CSS = `
.abx-review{height:36px;flex:0 0 36px;box-sizing:border-box;align-items:center;gap:4px;padding:0 8px;border-bottom:1px solid var(--ab-line);background:var(--ab-field)}
.abx-review .abx-count{color:var(--ab-muted);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.abx-review .abx-what{flex:1;min-width:0;height:28px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--ab-fg);font:inherit;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.abx-review .abx-what:hover{background:var(--ab-hover)}
.abx-review .abx-what:focus-visible{outline:2px solid var(--ab-accent);outline-offset:-2px}
.abx-review .abx-what b{margin-right:8px;color:var(--ab-ok);font-size:12px;font-weight:600}
.abx-review .abx-what b.off{color:var(--ab-warn)}
.abx-review .abx-what small{margin-left:8px;color:var(--ab-muted);font-size:12px}
.abx-review .abx-text span{white-space:pre}
.abx-review .abx-text{flex-shrink:0;padding:0 10px;font:500 12px/1 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap}
@container abx (max-width:420px){.abx-review{height:auto;flex-basis:auto;flex-wrap:wrap;gap:2px;padding:4px 8px}.abx-review .abx-what{order:-2;flex:1 1 calc(100% - 36px);padding:0 2px}.abx-review [data-r=close]{order:-1}.abx-review [data-r=next]{margin-right:auto}.abx-review .abx-text{padding:0 8px}.abx-review [data-r=before] span{display:none}}
`;
export const REVIEW_HTML = `
<div class="abx-review" data-k="review" role="group" aria-label="보낸 지적 확인" style="display:none">
  <button class="abx-btn" data-r="prev" aria-label="이전 지적">${icon("back")}</button>
  <span class="abx-count" data-r="count"></span>
  <button class="abx-btn" data-r="next" aria-label="다음 지적">${icon("forward")}</button>
  <button class="abx-what" data-r="what"></button>
  <button class="abx-btn abx-text" data-r="before" aria-pressed="false" title="올리고 있는 동안 그 자리에 고치기 전 모습을 겹쳐 보입니다. 누르면 고정합니다" aria-label="고치기 전"><span>고치기 </span>전</button>
  <button class="abx-btn abx-text" data-r="again">다시 요청</button>
  <button class="abx-btn abx-text on" data-r="ok">확인</button>
  <button class="abx-btn" data-r="close" aria-label="모두 닫기">${icon("stop")}</button>
</div>`;

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
/** 턴이 끝난 뒤 이만큼 그대로면 결과를 보인다(줄 세운 메시지가 바로 다음 턴을 시작하면 그 턴까지 기다린다). */
const SETTLE_MS = 1500;
/** 지금 모습을 다시 보는 간격과 횟수. 「그대로임」 이거나 요소가 안 보이는 동안만 돈다. */
const LOOK_MS = 2500;
const LOOKS = 120;
/** 올림·누름·움직임을 고쳐 달라는 요청은 가만히 있는 모습이 같아도 고친 것일 수 있다. */
const MOVING = /호버|hover|마우스|커서|올리|올렸|올려|누르|누를|눌렀|눌러|클릭|press|active|focus|포커스|애니|모션|motion|transition|전환|트랜지션|부드럽|깜빡|깜박|드래그|끌어|끌면|끌 때|dnd|놓으|놓을|스크롤|scroll|로딩|스켈레톤|시프트|열리|열면|열릴|닫히|닫으|닫을|느리|빠르/i;
/** 요소를 없애 달라는 요청. 그 요소를 찾지 못하면 고친 것이다. */
const CUT = /없애|없앴|빼 ?줘|빼자|지워|제거|삭제|필요 ?없/;
/** 자리를 말한 요청이면 세로로 밀리기만 해도 고친 것으로 본다. 아니면 위쪽 다른 것이 커져 밀린 것일 수 있다. */
const PLACED = /위로|위에|위쪽|아래|밑|위치|자리|간격|여백|옮|이동|붙|띄|떨어|정렬|가운데|중앙|맞춰|맞추|올라|내려|내리/;

export interface Review {
  /** 그 세션에 지적을 보냈다. */
  sent(agentId: string, picks: readonly SentPick[]): void;
  /** 지금 도는 세션들. 패널이 보이는 동안 바뀔 때마다 부르고, 패널이 내려가 알 수 없으면 null. */
  running(ids: readonly string[] | null): void;
  /** 페이지가 새로 떴다. 보고 있던 요소를 다시 짚는다. */
  loaded(): void;
  dispose(): void;
}

export function createReview(page: {
  bar: unknown;
  /** 페이지에서 코드를 돌린다. 아직 돌릴 수 없으면 실패한다. */
  run(code: string): Promise<unknown>;
  go(url: string): void;
  /** 그 요소로 요청 입력칸을 연다. 첨부하면 attached 를 부른다. */
  ask(detail: string, note: string, attached: () => void, redo?: TuneRedo): void;
  toast(text: string): void;
  /** 확인 중인 요소를 before 와 같은 자리·크기로 지금 찍는다. */
  shoot(before: Before): Promise<Before | null>;
  /** 고치기 전 모습을 그 요소 자리에 겹친다. null 이면 걷는다. */
  cover(before: Before | null): void;
}): Review {
  const bar = page.bar as El;
  const $ = (k: string) => bar.querySelector(`[data-r="${k}"]`);
  let picks: SentPick[] = [];
  let at = 0;
  let agent: string | null = null;
  /** started: 보낸 뒤 그 세션이 도는 것을 봤다. */
  let started = false;
  let sentAt = 0;
  let open = false;
  let found = "";
  /** 조절한 값과 다른 속성들. 견줄 값이 없거나 아직이면 null. */
  let off: TuneWant[] | null = null;
  /** 고를 때와 지금 테마가 다르면 고를 때의 테마. 색은 견주지 않는다. */
  let otherTheme = "";
  /** 고치기 전과 눈으로 보기에 같은지. 모르면 false. */
  let same = false;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let recheck: ReturnType<typeof setTimeout> | undefined;
  let relook: ReturnType<typeof setTimeout> | undefined;

  const draw = () => {
    bar.style.display = open ? "flex" : "none";
    if (!open) return;
    const pick = picks[at];
    const what = pick.note.split("\n")[0] || lineOf(pick.detail, "element");
    const cut = pick.want?.some(([k]) => k === "#gone");
    // 없애 달라고 한 것은 보이지 않아야 고친 것이다.
    const done = cut ? found === "gone" || found === "hidden" || off?.length === 0 : found === "gone" && CUT.test(plainNote(pick.note));
    const state = done ? "없어짐" : cut && off?.length ? "아직 있음" : found === "gone" ? "요소를 찾지 못함" : found === "page" ? "다른 페이지, 눌러서 이동" : found === "hidden" ? "지금 보이지 않음" : off?.length ? `${off.length}개 다름` : off ? "값대로 바뀜" : same ? "모습이 그대로임" : "";
    const more = (cut ? null : off)?.map(([k, now]) => `${propName(k)} ${shownValue(k, now)}(조절 ${shownValue(k, pick.want?.find((w) => w[0] === k)?.[1] ?? "")})`).join(", ") ?? "";
    $("count").textContent = `${at + 1} / ${picks.length}`;
    const aside = [more, found === "ok" && otherTheme ? `색은 ${otherTheme}에서 견줌` : ""].filter(Boolean).join(" · ");
    $("what").innerHTML = (state ? `<b${done || (off && !off.length) ? "" : ' class="off"'}>${escapeHtml(state)}</b>` : "") + escapeHtml(what) + (aside ? `<small>${escapeHtml(aside)}</small>` : "");
    $("what").title = [more && `아직 다름: ${more}`, pick.note || what, urlOf(pick.detail)].filter(Boolean).join("\n");
    $("before").style.display = pick.before && found === "ok" ? "" : "none";
    $("prev").disabled = at === 0;
    $("next").disabled = at === picks.length - 1;
  };
  const show = (next: number) => {
    at = Math.min(next, picks.length - 1);
    found = "";
    off = null;
    otherTheme = "";
    same = false;
    hold(false);
    clearTimeout(relook);
    draw();
    const pick = picks[at];
    page.run(findJs(pick)).then((result) => {
      if (!open || picks[at] !== pick) return;
      found = String(result);
      draw();
      if (found === "ok" && pick.want?.length) check(pick, 5);
      if (found === "hidden" || (found === "ok" && pick.before && !pick.want?.length && !MOVING.test(plainNote(pick.note)))) relook = setTimeout(() => look(pick, LOOKS), 300);
    }, () => {});
  };
  /** 개발 서버가 고친 코드를 늦게 반영할 수 있어 다르면 몇 번 더 본다. */
  const check = (pick: SentPick, left: number) => {
    const theme = themeOf(pick.detail);
    // 고친 코드가 다른 태그로 그리면 짚어 둔 요소는 페이지에서 떨어져 나간다. 다시 찾는다.
    const find = page.run(LOST_JS).then((lost) => (lost ? page.run(findJs(pick)) : found));
    Promise.all([find.then((now) => (now === "ok" ? page.run(tuneCheckJs(pick.want!)) : now)), theme && page.run(THEME_JS)]).then(([result, now]) => {
      if (!open || picks[at] !== pick) return;
      if (typeof result === "string") {
        found = result;
        off = null;
        draw();
        clearTimeout(recheck);
        if (left && result !== "page") recheck = setTimeout(() => check(pick, left - 1), 2000);
        return;
      }
      if (!Array.isArray(result)) return;
      found = "ok";
      otherTheme = now && now !== theme && pick.want!.some(([k]) => TINTED.test(k)) ? theme : "";
      off = otherTheme && pick.want!.every(([k]) => TINTED.test(k)) ? null : (result as TuneWant[]).filter(([k]) => !otherTheme || !TINTED.test(k)).filter(([k, now]) => !isDefault(k, now, pick.want!.find((w) => w[0] === k)![1]));
      draw();
      clearTimeout(recheck);
      if ((off?.length || otherTheme) && left) recheck = setTimeout(() => check(pick, left - 1), 2000);
    }, () => {});
  };
  /**
   * 고쳤다는데 모습이 그대로인지 본다. 마크업·자리·스타일이 하나라도 바뀌었으면 고친 것이고, 모두 같을 때만 한 번 찍어 견준다.
   * 고친 코드가 늦게 반영될 수 있어 그대로인 동안은 계속 본다. 포인터가 페이지 위에 있으면 쓰는 중이라 찍지 않는다.
   */
  const look = (pick: SentPick, left: number) => {
    const live = () => open && picks[at] === pick;
    const again = () => left && (relook = setTimeout(() => look(pick, left - 1), LOOK_MS));
    if (found === "hidden") return void page.run(SHOWN_JS).then((is) => live() && (is ? show(at) : again()), () => {});
    const before = pick.before!;
    const work = async () => {
      const now = (await page.run(sigJs("__abReview"))) as { sig: string; y: number; hot: boolean } | null;
      if (!live()) return;
      if (!now) return void (left && (relook = setTimeout(() => live() && show(at), LOOK_MS)));
      if (now.hot) return again();
      const moved = now.sig !== before.sig || (now.y !== before.y && PLACED.test(plainNote(pick.note)));
      if (!moved && !same) {
        const shot = await page.shoot(before);
        if (!live()) return;
        same = shot !== null && (await sameLook(before, shot));
        if (!live() || !same) return;
      } else if (moved) same = false;
      draw();
      if (same) again();
    };
    work().catch(() => {});
  };
  const hold = (on: boolean) => {
    held = on;
    $("before").setAttribute("aria-pressed", String(on));
    $("before").classList.toggle("on", on);
    page.cover(on ? (picks[at]?.before ?? null) : null);
  };
  const hide = () => {
    if (!open) return;
    hold(false);
    clearTimeout(relook);
    open = false;
    draw();
    page.run(DROP_JS).catch(() => {});
  };
  const resolve = () => {
    picks = picks.filter((_, i) => i !== at);
    if (picks.length) return show(at);
    hide();
    page.toast("보낸 지적을 모두 확인했습니다");
  };
  const settle = () => {
    agent = null;
    open = true;
    reportUse("ab-browser", "review-shown");
    show(0);
  };

  $("before").addEventListener("mouseenter", () => held || page.cover(picks[at]?.before ?? null));
  $("before").addEventListener("mouseleave", () => held || page.cover(null));
  $("before").addEventListener("click", () => {
    if (!held) reportUse("ab-browser", "review-before");
    hold(!held);
  });
  $("prev").addEventListener("click", () => show(at - 1));
  $("next").addEventListener("click", () => show(at + 1));
  $("what").addEventListener("click", () => (found === "page" ? page.go(urlOf(picks[at].detail)) : show(at)));
  $("ok").addEventListener("click", () => (reportUse("ab-browser", "review-ok"), resolve()));
  $("close").addEventListener("click", () => ((picks = []), hide()));
  $("again").addEventListener("click", () => {
    const pick = picks[at];
    // 지난 조절 줄은 빼고, 아직 다른 값만 조절 판에 다시 채운다.
    const note = plainNote(pick.note);
    const left = Object.entries(pick.redo?.props ?? {}).filter(([k]) => off?.some((o) => o[0] === k));
    const redo = left.length ? { props: Object.fromEntries(left), all: pick.redo!.all } : undefined;
    const ask = (detail: unknown) =>
      page.ask(
        typeof detail === "string" ? detail : pick.detail,
        note,
        () => {
          reportUse("ab-browser", "review-again");
          if (open && picks[at] === pick) resolve();
        },
        redo,
      );
    page.run(AGAIN_JS).then(ask, () => ask(null));
  });

  return {
    sent(agentId, more) {
      hide();
      picks = [...picks, ...more];
      agent = agentId;
      started = false;
      sentAt = Date.now();
      clearTimeout(timer);
    },
    running(ids) {
      clearTimeout(timer);
      if (!agent || !ids) return;
      if (ids.includes(agent)) return void (started = true);
      // 다른 워크스페이스에 가 있는 동안 끝난 턴은 도는 것을 못 봤다. 보내고 곧바로면 아직 시작 전이다.
      const wait = started ? SETTLE_MS : Math.max(SETTLE_MS, sentAt + 8000 - Date.now());
      timer = setTimeout(settle, wait);
    },
    loaded: () => open && show(at),
    dispose: () => (clearTimeout(timer), clearTimeout(recheck), clearTimeout(relook)),
  };
}
