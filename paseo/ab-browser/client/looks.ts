import { icon } from "../shared/icons";
import { LOOK_END_JS, lookJs, lookLabel, type PageLook } from "../shared/looks";
import { reportUse } from "./web";

/*
 * 화면 위 시안을 고르는 막대(네이티브 탭 전용, 툴바 아래). 이름에 올리면 그 안이 페이지에 잠깐 얹히고, 누르면 그대로 둔다.
 * 덧붙일 말을 적어 「이 안으로」 를 누르면 세션에 내 메시지로 간다. 채팅 카드에서 답하거나 다른 말로 넘어가면 서버가 걷으라고 알린다.
 */

interface El {
  style: { display: string };
  innerHTML: string;
  textContent: string | null;
  value: string;
  title: string;
  disabled: boolean;
  querySelector(selector: string): El;
  querySelectorAll(selector: string): ArrayLike<El>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  classList: { toggle(name: string, on: boolean): void };
  focus(): void;
  addEventListener(type: string, listener: (e: { key?: string; isComposing?: boolean; target: { closest(s: string): El | null } | null; preventDefault(): void }) => void): void;
}

export const LOOKS_CSS = `
.abx-looks{flex:0 0 auto;box-sizing:border-box;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid var(--ab-line);background:var(--ab-field)}
.abx-looks .abx-ask{flex:1 1 calc(100% - 40px);min-width:0;padding:0 2px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.abx-looks .abx-ask small{margin-left:8px;color:var(--ab-warn);font-size:12px;font-weight:400}
.abx-looks .abx-tabs{display:flex;flex-wrap:wrap;min-width:0;gap:2px;padding:2px;border-radius:8px;background:var(--ab-hover)}
.abx-looks .abx-tabs button{height:26px;max-width:180px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--ab-muted);font:500 12px/1 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.abx-looks .abx-tabs button:hover{color:var(--ab-fg)}
.abx-looks .abx-tabs button[aria-checked="true"]{background:var(--ab-bg);color:var(--ab-fg);box-shadow:0 1px 2px rgba(0,0,0,.18)}
.abx-looks .abx-tabs button:focus-visible{outline:2px solid var(--ab-accent);outline-offset:-2px}
.abx-looks .abx-tabs b{margin-right:5px;color:var(--ab-accent);font-weight:700}
.abx-looks input{flex:1 1 140px;min-width:0;height:28px;box-sizing:border-box;padding:0 8px;border:1px solid var(--ab-line);border-radius:6px;background:var(--ab-bg);color:var(--ab-fg);font:inherit;outline:none}
.abx-looks input:focus{border-color:var(--ab-accent)}
.abx-looks .abx-text{flex-shrink:0;padding:0 12px;font:500 12px/1 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap}
`;

export const LOOKS_HTML = `
<div class="abx-looks" data-k="looks" role="group" aria-label="시안 고르기" style="display:none">
  <span class="abx-ask" data-l="ask"></span>
  <button class="abx-btn" data-l="close" aria-label="시안 걷기" title="고르지 않고 원래 화면으로 돌아갑니다">${icon("stop")}</button>
  <div class="abx-tabs" data-l="tabs" role="radiogroup" aria-label="시안"></div>
  <input data-l="note" placeholder="덧붙일 말 (Enter 보내기)" aria-label="덧붙일 말">
  <button class="abx-btn abx-text on" data-l="send"></button>
</div>`;

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const pageOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
};

export interface Looks {
  set(look: PageLook | null): void;
  /** 페이지가 새로 떴거나 주소가 바뀌었다. 다시 얹는다. */
  loaded(): void;
}

export function createLooks(page: {
  bar: unknown;
  run(code: string): Promise<unknown>;
  /** 지금 주소. 아직 페이지가 준비되지 않았으면 빈 글. */
  url(): string;
  go(url: string): void;
  toast(text: string): void;
  /** index 가 null 이면 고르지 않고 걷는다. note 가 있으면 그 말만 보낸다. */
  answer(id: string, index: number | null, note: string): Promise<unknown>;
}): Looks {
  const bar = page.bar as El;
  const $ = (k: string) => bar.querySelector(`[data-l="${k}"]`);
  const [ask, tabs, note, send] = ["ask", "tabs", "note", "send"].map($);
  let look: PageLook | null = null;
  let at = 0;
  let missing = false;
  let sending = false;
  const away = () => look !== null && page.url() !== "" && pageOf(page.url()) !== pageOf(look.url);

  const draw = () => {
    bar.style.display = look ? "flex" : "none";
    if (!look) return;
    const off = away();
    ask.innerHTML = escapeHtml(look.question) + (off ? "<small>다른 화면에 있는 시안입니다</small>" : missing ? "<small>지금 화면에서 그 부분을 찾지 못했습니다</small>" : "");
    ask.title = look.question;
    tabs.style.display = off ? "none" : "";
    note.style.display = off ? "none" : "";
    const buttons = tabs.querySelectorAll("button");
    for (let i = 0; i < buttons.length; i++) buttons[i].setAttribute("aria-checked", String(Number(buttons[i].getAttribute("data-i")) === at));
    send.textContent = off ? "그 화면 열기" : at < 0 ? "모두 아님" : `${lookLabel(at)}안으로`;
    send.title = off ? look.url : at < 0 ? "고르지 않고 덧붙일 말만 세션에 보냅니다" : "이 안을 골라 세션에 보냅니다";
    send.disabled = sending || (!off && at < 0 && !note.value.trim());
  };
  const show = (index: number) => {
    const now = look;
    if (!now || away()) return;
    page.run(`(${lookJs(now)}, window.__abLook.show(${index}))`).then((found) => {
      if (look !== now || missing === !found) return;
      missing = !found;
      draw();
    }, () => {});
  };
  const choose = (index: number) => {
    at = index;
    show(at);
    draw();
  };
  const answer = () => {
    if (!look || sending) return;
    if (away()) return page.go(look.url);
    const said = note.value.trim();
    if (at < 0 && !said) return note.focus();
    sending = true;
    draw();
    reportUse("ab-browser", at < 0 ? "look-none" : "look-pick");
    const name = at < 0 ? "" : `${lookLabel(at)}안을 `;
    page.answer(look.id, at < 0 ? null : at, said).then(
      () => page.toast(`${name}세션에 보냈습니다`),
      (e: unknown) => page.toast(e instanceof Error ? e.message : String(e)),
    ).finally(() => ((sending = false), draw()));
  };

  const indexOf = (target: { closest(s: string): El | null } | null) => Number(target?.closest("button")?.getAttribute("data-i") ?? NaN);
  // 페이지에 얹힌 것은 막대 밖으로 나가야 고른 안으로 돌아간다. 이름 사이를 지날 때 원래 화면이 번쩍이지 않는다.
  // 가만히 둔 포인터 아래로 막대가 뜬 것은 올린 것이 아니라서 mouseover 대신 움직임을 본다.
  let peek: number | null = null;
  tabs.addEventListener("mousemove", (e) => {
    const i = indexOf(e.target);
    if (!Number.isNaN(i) && i !== peek) show((peek = i));
  });
  tabs.addEventListener("mouseleave", () => {
    if (peek !== null) show(at);
    peek = null;
  });
  tabs.addEventListener("click", (e) => {
    const i = indexOf(e.target);
    if (!Number.isNaN(i)) choose((peek = i));
  });
  tabs.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!look || !step) return;
    e.preventDefault();
    choose(Math.max(-1, Math.min(look.options.length - 1, at + step)));
    tabs.querySelector(`[data-i="${at}"]`).focus();
  });
  note.addEventListener("input", draw);
  note.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    answer();
  });
  send.addEventListener("click", answer);
  $("close").addEventListener("click", () => look && void page.answer(look.id, null, "").catch((e: unknown) => page.toast(e instanceof Error ? e.message : String(e))));

  return {
    set(next) {
      if (next?.id === look?.id) return;
      look = next;
      at = 0;
      missing = false;
      note.value = "";
      if (!look) {
        page.run(LOOK_END_JS).catch(() => {});
        return draw();
      }
      const names = [{ i: -1, name: "지금" }, ...look.options.map((o, i) => ({ i, name: o.name }))];
      tabs.innerHTML = names.map(({ i, name }) => `<button type="button" role="radio" data-i="${i}" title="${escapeHtml(name)}">${i < 0 ? "" : `<b>${lookLabel(i)}</b>`}${escapeHtml(name)}</button>`).join("");
      reportUse("ab-browser", "look-shown");
      show(at);
      draw();
    },
    loaded() {
      if (!look) return;
      draw();
      show(at);
    },
  };
}
