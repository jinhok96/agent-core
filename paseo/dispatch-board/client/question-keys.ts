import { Platform } from "react-native";
import { PILL_HINT } from "./next-turn";
import { reportUse } from "./web";

/*
 * 답할 판(ask-dock.tsx)에 키보드로 답한다(웹·데스크톱 전용).
 * 1~9 로 선택지·시안을 고르고, Enter 로 「다음 질문」·「보내기」, ←·→ 로 질문을 옮긴다. 도구 승인은 키로 답하지 않는다.
 * 입력칸에서 글을 치는 중이거나 다른 창(메뉴·대화상자)이 떠 있으면 아무것도 하지 않는다. 보이는 판이 둘 이상이면 포커스가 있는 칸의 판만 받는다.
 */

interface Node {
  tagName: string;
  isContentEditable?: boolean;
  parentElement: Node | null;
  getAttribute(name: string): string | null;
  closest(selector: string): Node | null;
  contains(node: Node | null): boolean;
  querySelector(selector: string): Node | null;
  querySelectorAll(selector: string): ArrayLike<Node>;
  getBoundingClientRect(): { width: number; height: number };
  click(): void;
}
interface KeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}
declare const document: {
  activeElement: Node | null;
  head: { appendChild(node: unknown): void };
  getElementById(id: string): { textContent: string | null; remove(): void } | null;
  createElement(tag: string): { id: string; textContent: string | null };
  querySelectorAll(selector: string): ArrayLike<Node>;
  addEventListener(type: "keydown", listener: (event: KeyEvent) => void, capture: boolean): void;
  removeEventListener(type: "keydown", listener: (event: KeyEvent) => void, capture: boolean): void;
};

const CARD = '[data-testid="db-ask-card"]';
const OPTION = '[data-testid="db-ask-option"]';
const NAV = '[data-testid="db-ask-step"]';
/** 「보내기」를 감싼 칸. 보낼 수 없으면 aria-disabled 다. */
const PRIMARY = '[data-testid="db-ask-primary"]';
/** 「내 차례」 화면에서 숫자키가 답할 칸(desk.tsx). */
const DESK_ACTIVE = '[data-db-desk-active="true"]';
/** 「내 차례」 에서 가로로 굴려야 보이는 칸. 보이지 않는 질문에 숫자키로 답하지 않는다. */
const DESK_AWAY = '[data-db-desk-away="true"]';
const PANE = '[data-testid^="workspace-pane-"]';
const LAYER = '[aria-modal="true"], [role="dialog"], [role="menu"], [role="listbox"]';
const CONTROL = 'button, a, summary, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"]';
const STYLE_ID = "dispatch-board-question-keys";

const CSS = `[data-db-desk-column] [aria-label*="${PILL_HINT}"] { display: none !important; }`;

const shown = (node: Node) => {
  const { width, height } = node.getBoundingClientRect();
  return width > 0 && height > 0;
};
const list = (root: { querySelectorAll(selector: string): ArrayLike<Node> }, selector: string) => Array.from(root.querySelectorAll(selector));

function targetCard(active: Node | null): Node | null {
  const cards = list(document, CARD).filter((c) => shown(c) && !c.closest(DESK_AWAY));
  if (!cards.length) return null;
  const pane = active?.closest(PANE);
  const card = cards.length === 1 ? cards[0] : (cards.find((c) => c.contains(active) || pane?.contains(c)) ?? cards.find((c) => c.closest(DESK_ACTIVE)));
  if (!card || list(document, LAYER).some((layer) => shown(layer) && !layer.contains(card))) return null;
  return card;
}

export function startQuestionKeys(): () => void {
  if (Platform.OS !== "web") return () => {};
  document.getElementById(STYLE_ID)?.remove();
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);

  const onKey = (event: KeyEvent) => {
    const { key } = event;
    const digit = /^[1-9]$/.test(key);
    if (!digit && key !== "Enter" && key !== "ArrowLeft" && key !== "ArrowRight") return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return;
    const active = document.activeElement;
    if (active && (/^(INPUT|TEXTAREA|SELECT|WEBVIEW|IFRAME)$/.test(active.tagName) || active.isContentEditable)) return;
    const card = targetCard(active);
    if (!card) return;
    let target: Node | null | undefined;
    if (digit) {
      const option = list(card, OPTION)[Number(key) - 1];
      if (!option) return;
      const chosen = option.getAttribute("role") === "radio" && option.getAttribute("aria-checked") === "true";
      target = chosen ? null : option;
    } else if (key === "Enter") {
      // 다른 단추에 포커스가 있으면 그 단추의 Enter 다. 고른 선택지에 남은 포커스의 Enter 는 선택을 풀지 않고 보낸다.
      const control = active?.closest(CONTROL);
      if (control && !(card.contains(control) && control.closest(OPTION) === control)) return;
      const primary = card.querySelector(PRIMARY);
      if (!primary || primary.getAttribute("aria-disabled") === "true") return;
      target = primary.querySelector('button, [role="button"]');
      reportUse("dispatch-board", "question-keys");
    } else {
      const navs = list(card, NAV);
      target = navs[navs.findIndex((nav) => nav.getAttribute("aria-selected") === "true") + (key === "ArrowRight" ? 1 : -1)];
      if (!target) return;
    }
    event.preventDefault();
    event.stopPropagation();
    target?.click();
  };
  document.addEventListener("keydown", onKey, true);
  return () => {
    document.removeEventListener("keydown", onKey, true);
    document.getElementById(STYLE_ID)?.remove();
  };
}
