/*
 * 요소 선택 뒤 뜨는 요청 입력칸(웹·데스크톱 DOM 코드). 고른 요소를 인용처럼 보여 주고 그 요소에 대해 할 말을 받는다.
 * 완료하면 요소 정보와 요청이 작성창에 첨부 하나로 붙는다. 네이티브 탭·스트림 뷰어가 같이 쓴다.
 */

import { elementName } from "../shared/contracts";
import { keys } from "./keys";
import { reportUse } from "./web";
import { saveTuneOpen, tuneOpen, type Tune } from "./tune";

interface El {
  style: { cssText: string };
  textContent: string | null;
  value: string;
  placeholder: string;
  title: string;
  src: string;
  appendChild(child: El): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: { key?: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; target?: unknown; preventDefault(): void }) => void): void;
  getBoundingClientRect(): { top: number; bottom: number };
  focus(options?: { preventScroll: boolean }): void;
  select(): void;
  remove(): void;
}
declare const ResizeObserver: new (cb: () => void) => { observe(el: El): void; disconnect(): void };
declare const document: { createElement(tag: string): El };

export type NoteColors = { bg: string; fg: string; muted: string; line: string; field: string; accent: string; accentFg: string };

/** 「시안으로」 를 켜고 첨부하면 요청 끝에 붙는 말. */
const AS_LOOKS = "바로 고치지 말고, 시안 3개를 이 화면 위에 얹어(page_looks) 고르게 해 주세요.";

/** 앞 요청을 다른 요소에도 쓸 때 앞에 붙는 말. */
const SAME = "앞 요청과 같게: ";
/** 다음 요소에 다시 쓸 요청. 붙은 말은 겹쳐 쌓지 않는다. */
export const plainAsk = (text: string) => (text.startsWith(SAME) ? text.slice(SAME.length) : text);

let cancelOpen: (() => void) | null = null;
/** 열려 있는 입력칸을 취소한다. */
export const closeNoteBox = () => cancelOpen?.();

/**
 * container 아래쪽에 입력칸을 띄운다. 완료면 onDone(요청, 비어 있을 수 있음. 바로 보내기면 true), 취소면 onCancel.
 * extra.tune 을 주면 요청 위에 「바로 조절」 판을 두고(펴고 접은 것은 기억한다), extra.top 이면 요소를 가리지 않게 위쪽에 띄운다.
 * extra.send 면 그 이름으로 첨부하고 바로 보내는 단추를 두고, extra.fit 은 입력칸 크기가 정해지거나 바뀔 때마다 그 자리를 받는다.
 * 돌려준 cite 로 인용을 바꾸고, finish 로 첨부하고, touched 로 글을 고쳤는지 본다.
 * extra.last 는 앞에 첨부한 요청이다. 단추를 누르거나 빈 칸에서 ↑ 를 누르면 「앞 요청과 같게: …」 로 채운다.
 * extra.looks 면 고치기 전에 시안부터 달라고 하는 「시안으로」 를 둔다.
 * extra.image(데이터 URL)를 주면 인용 위에 미리보기로 보이고(영역 캡처), extra.note 는 미리 채워 고른 채로 둔다(다시 요청).
 */
export function showNoteBox(
  container: unknown,
  label: string,
  url: string,
  c: NoteColors,
  onDone: (note: string, send?: boolean) => void,
  onCancel?: () => void,
  extra: { image?: string; placeholder?: string; note?: string; tune?: Tune; last?: string; top?: boolean; send?: string; looks?: boolean; fit?(box: { top: number; bottom: number }): void } = {},
) {
  cancelOpen?.();
  const box = document.createElement("div");
  box.style.cssText = `position:absolute;left:8px;right:8px;${extra.top ? "top" : "bottom"}:8px;max-height:${extra.tune ? "72%" : "calc(100% - 16px)"};overflow:auto;box-sizing:border-box;z-index:10;display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid ${c.line};border-radius:10px;background:${c.bg};color:${c.fg};box-shadow:0 6px 24px rgba(0,0,0,.25);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif`;
  const quote = document.createElement("div");
  quote.style.cssText = `border-left:3px solid ${c.accent};padding:2px 8px;color:${c.muted};font:12px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
  const cite = (name: string) => {
    quote.textContent = `${name}  ·  ${url}`;
    quote.title = `${name}\n${url}`;
  };
  cite(label);
  const input = document.createElement("textarea");
  input.placeholder = `${extra.placeholder ?? "이 요소에 대해 요청할 내용"} (Enter 첨부${extra.send ? keys(" · ⌘Enter 보내기") : ""} · Shift+Enter 줄바꿈 · Esc 취소)`;
  input.style.cssText = `min-height:52px;max-height:160px;resize:vertical;border:1px solid ${c.line};border-radius:6px;background:${c.field};color:${c.fg};padding:6px 8px;font:inherit;outline:none`;
  const row = document.createElement("div");
  row.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px";
  const button = (text: string, primary: boolean) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.style.cssText = primary
      ? `border:0;border-radius:6px;padding:4px 12px;background:${c.accent};color:${c.accentFg};cursor:pointer;font:inherit`
      : `border:1px solid ${c.line};border-radius:6px;padding:4px 12px;background:transparent;color:${c.fg};cursor:pointer;font:inherit`;
    return b;
  };
  const cancel = button("취소", false);
  const done = button("첨부", true);
  const close = () => {
    size.disconnect();
    box.remove();
    if (cancelOpen === dismiss) cancelOpen = null;
  };
  const dismiss = () => {
    close();
    onCancel?.();
  };
  const finish = (send?: boolean) => {
    const said = input.value.trim();
    const note = asLooks ? `${said || "더 나은 모양이 있을지 보고 싶습니다."}\n${AS_LOOKS}` : said;
    close();
    onDone(note, send);
  };
  const fit = () => extra.fit?.(box.getBoundingClientRect());
  const size = new ResizeObserver(fit);
  cancel.addEventListener("click", dismiss);
  done.addEventListener("click", () => finish());
  const repeat = extra.last ? button("", false) : null;
  const fillLast = () => {
    input.value = `${SAME}${extra.last}`;
    input.focus({ preventScroll: true });
    reportUse("ab-browser", "pick-same");
  };
  if (repeat) {
    repeat.textContent = `앞 요청과 같게 · ${extra.last}`;
    repeat.title = `방금 첨부한 요청을 이 요소에도 씁니다 (빈 칸에서 ↑)\n\n${extra.last}`;
    repeat.style.cssText += ";align-self:flex-start;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:3px 10px";
    repeat.addEventListener("click", fillLast);
  }
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (repeat && e.key === "ArrowUp" && !input.value) {
      e.preventDefault();
      fillLast();
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      finish(!!extra.send && (e.metaKey || e.ctrlKey));
    }
  });
  box.addEventListener("keydown", (e) => {
    // ⌘Z 는 마지막으로 한 것이 글이면 글을, 조절이면 조절을 한 단계 되돌린다.
    if (tune && e.key?.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !(e.target === input && input.value && typing)) {
      e.preventDefault();
      tune.undo();
    }
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    if (tune?.unaim()) return;
    dismiss();
  });
  const tune = extra.tune;
  let typing = false;
  const fold = tune && button("바로 조절", false);
  if (fold) {
    const show = (open: boolean) => {
      tune.panel.style.display = tune.sum.style.display = open ? "" : "none";
      fold.setAttribute("aria-expanded", String(open));
      fold.textContent = open ? "접기" : "바로 조절";
    };
    fold.addEventListener("click", () => {
      saveTuneOpen(!tuneOpen());
      show(tuneOpen());
    });
    show(tuneOpen());
    row.appendChild(fold);
  }
  if (tune) {
    tune.onEnter = () => input.focus();
    // 판의 단추를 마우스로 눌러도 커서는 요청 칸에 둔다. 누른 뒤 바로 이어 치고 Enter 로 첨부할 수 있다(단추에 남으면 Enter 가 그것을 한 번 더 누른다).
    box.addEventListener("mousedown", (e) => {
      if (!(e.target as { closest?(s: string): unknown } | null)?.closest?.("button")) return;
      e.preventDefault();
      input.focus({ preventScroll: true });
      typing = false;
    });
    input.addEventListener("input", () => (typing = true));
  }
  let asLooks = false;
  if (extra.looks) {
    const looks = button("시안으로", false);
    const mark = (next: boolean) => {
      asLooks = next;
      looks.setAttribute("aria-pressed", String(next));
      looks.style.cssText = `border:1px solid ${next ? c.accent : c.line};border-radius:6px;padding:4px 12px;background:${next ? `color-mix(in srgb,${c.accent} 32%,transparent)` : "transparent"};color:${c.fg};cursor:pointer;font:inherit`;
    };
    looks.title = "바로 고치지 않고, 시안 3개를 이 화면 위에 얹어 바꿔 보며 고르게 합니다. 요청을 비워도 됩니다";
    mark(!!extra.note?.endsWith(AS_LOOKS));
    looks.addEventListener("click", () => {
      mark(!asLooks);
      input.focus({ preventScroll: true });
      if (asLooks) reportUse("ab-browser", "look-ask");
    });
    row.appendChild(looks);
  }
  cancel.style.cssText += ";margin-left:auto";
  row.appendChild(cancel);
  if (extra.send) {
    const go = button(extra.send, false);
    go.title = keys("첨부하고, 작성창에 있는 글·첨부와 함께 바로 보냅니다 (⌘Enter)");
    go.addEventListener("click", () => finish(true));
    row.appendChild(go);
  }
  row.appendChild(done);
  if (extra.image) {
    const img = document.createElement("img");
    img.src = extra.image;
    img.style.cssText = `align-self:flex-start;max-width:100%;max-height:140px;border:1px solid ${c.line};border-radius:6px;object-fit:contain`;
    box.appendChild(img);
  }
  const head = document.createElement("div");
  head.style.cssText = "display:flex;align-items:center;gap:4px";
  quote.style.cssText += ";flex:1;min-width:0";
  head.appendChild(quote);
  for (const move of tune?.moves ?? []) head.appendChild(move as unknown as El);
  box.appendChild(head);
  // 고른 요소가 보이게 입력칸은 탭의 72% 까지만 쓰고, 넘치면 조절 판만 굴린다.
  for (const part of [head, input, row, ...(repeat ? [repeat] : [])]) part.style.cssText += ";flex-shrink:0";
  for (const part of tune ? [tune.panel, tune.sum] : []) box.appendChild(part as unknown as El);
  if (repeat) box.appendChild(repeat);
  box.appendChild(input);
  box.appendChild(row);
  (container as El).appendChild(box);
  size.observe(box);
  cancelOpen = dismiss;
  const kept = (extra.note ?? "").replace(`\n${AS_LOOKS}`, "");
  const keptLooks = asLooks;
  input.value = kept;
  setTimeout(() => (input.focus(), input.select()), 0);
  return { cite, finish, fit, touched: () => asLooks !== keptLooks || input.value.trim() !== kept.trim() };
}

/** 요소 선택 결과 글에서 인용에 보일 요소 이름과 주소. */
export function pickSummary(detail: string) {
  const lines = detail.split("\n");
  return {
    url: (lines[0] ?? "").replace(/^\[브라우저 요소\]\s*/, ""),
    label: elementName(detail).full,
  };
}
