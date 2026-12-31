import { type RefObject, useLayoutEffect } from "react";
import { Platform } from "react-native";
import type { View } from "react-native";
import { chatTestId, DOCK_PREFIX } from "./web";

/*
 * 답할 판을 작성창 자리에 놓는다(웹·데스크톱 전용).
 * 세션 탭에서는 판이 작성창 위 알약 줄(Paseo addComposerPillItem)에 그려진다. 알약 줄은 대화 위에 떠 있는 가로 스크롤 한 줄이라,
 * 판이 있는 동안 줄을 흐름 안으로 내려 대화가 그만큼 줄게 하고 판을 줄 아래 전체 폭에 둔 뒤 작성창을 감춘다.
 * 「내 차례」·호버 카드처럼 플러그인이 띄운 대화에서는 대화 바로 아래에 그리므로 Paseo 질문 폼만 감춘다.
 *
 * Paseo 질문 폼과 승인 카드는 판이 그려진 칸에서만 감춘다(data-db-ask). 판이 뜨지 못하면 Paseo 폼이 LATE_MS 뒤에 나타나 그대로 답할 수 있다.
 * Paseo DOM(testID)에 기대므로 Paseo 를 올릴 때 이 셀렉터가 그대로인지 확인한다.
 */

interface Node {
  parentElement: Node | null;
  tagName: string;
  isConnected: boolean;
  closest(selector: string): Node | null;
  querySelector(selector: string): Node | null;
  contains(node: Node | null): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  value?: string;
  focus(): void;
  offsetHeight: number;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}
declare const document: {
  body: Node;
  activeElement: Node | null;
  head: { appendChild(node: unknown): void };
  getElementById(id: string): { remove(): void } | null;
  createElement(tag: "style"): { id: string; textContent: string };
};
declare const ResizeObserver: new (listener: () => void) => { observe(node: Node): void; disconnect(): void };
declare const getComputedStyle: (node: Node) => { position: string };

const CHAT = '[data-testid="agent-chat-scroll"]';
const COMPOSER = '[data-testid="message-input-root"]';
const TRACK = '[data-testid="composer-track-scroll"]';
const TRAY = '[data-testid="composer-attachment-tray"]';
const PILL = "composer-plugin-resource-attachment-pill";
const QUOTE = '[aria-label^="인용 "][aria-label$=" 열기"]';
/** 플러그인이 띄운 대화와 판을 함께 감싼 칸(ask-dock.tsx DockedChat). */
export const HOST = "[data-db-ask-host]";
const STYLE_ID = "dispatch-board-ask-dock";
const LATE_MS = 900;

/** 자리가 좁으면 Paseo 가 알약을 「첨부 N개」 하나로 접고 원래 줄은 이름 없이 숨겨 둔다. 숨긴 줄의 개수가 인용 개수와 같으면 인용뿐이다. */
const ONLY_QUOTES = Array.from({ length: 12 }, (_, i) => `[data-db-quoting="${i + 1}"] ${TRAY}:has([data-testid="attachment-summary"]):has([aria-hidden="true"] > :nth-child(${i + 1}):last-child)`).join(",\n");

const CSS = `
@keyframes db-ask-late { from { visibility: hidden; } }
[data-testid="question-form-card"] { animation: db-ask-late ${LATE_MS}ms step-end; }
[data-db-ask~="question"] [data-testid="question-form-card"],
[data-db-docked] ${COMPOSER} { display: none !important; }
[data-db-dock-empty] { min-height: 0 !important; }
/* 알약 줄은 원래 대화 끝 여백 위에 떠 있다. 흐름 안으로 내려도 그 자리에 두어 대화와 판 사이가 비지 않게 한다. */
[data-db-dock-bar] { position: relative !important; inset: auto !important; margin-top: -42px; }
[data-db-dock-bar="wide"] > * { max-width: min(100%, 1400px) !important; }
[data-db-dock-path] { width: 100% !important; max-width: 100% !important; flex-wrap: wrap !important; overflow: visible !important; transform: none !important; }
[data-db-dock-bar] [data-testid^="composer-track-scroll-shade"] { display: none !important; }
[data-db-dock] { max-height: 62vh; }
/* 시안은 되도록 스크롤 없이 다 보이게 더 높게 쓴다(design-pick.tsx PANE 과 같은 값). */
[data-db-dock="design"] { max-height: 80dvh; }
[data-db-quotes] { max-height: 34vh; }
[data-db-quotes] textarea { field-sizing: content; max-height: 120px; }
/* 인용은 판에 보이므로 작성창 안 알약에서는 뺀다. 인용뿐이면 알약 줄째 감춘다. */
[data-db-quoting] ${TRAY} [data-testid="${PILL}"]:has(> ${QUOTE}),
[data-db-quoting] ${TRAY}:has([data-testid="${PILL}"] > ${QUOTE}):not(:has([data-testid$="attachment-pill"] > [role="button"]:not([aria-label^="인용 "]))),
${ONLY_QUOTES} { display: none !important; }
/* 아주 좁은 칸(사이드바 펼침)에서는 줄 끝 단추가 글을 밀어내므로 아래 단추만 둔다. */
[data-db-dock] { container-type: inline-size; }
@container (max-width: 330px) { [data-db-ask-send] { display: none !important; } }
[data-db-dock] textarea { field-sizing: content; max-height: 120px; }
[data-db-ask-host] [data-db-dock] { max-height: 100%; }
/* 줄 끝 단추는 마우스를 올린 줄에만 보인다. 고른 뒤 판 아래 단추와 둘이 나란히 보이지 않게. */
@media (hover: hover) { [data-db-ask-row]:not(:hover, :focus-visible, :has(:focus-visible)) [data-db-ask-send] { opacity: 0; } }
@media (hover: none) { [data-db-ask-send] { display: none !important; } }
/* 플러그인이 띄운 대화에서는 판이 작성창보다 아래에 그려지므로 접은 판·인용을 작성창 위로 바꿔 앉힌다(값은 useAskPlace 가 잰다). */
[data-db-dock-above] { position: relative; bottom: var(--db-swap); }
[data-db-dock-below] { position: relative; top: var(--db-swap); }
[data-db-dock-unclip] { overflow: visible !important; }
`;

/** 모든 div 를 살피는 규칙이라 두기만 해도 답변이 늘어날 때마다 스타일 계산이 는다. 승인 판이 있는 동안에만 넣는다. */
const TOOL_CSS = `[data-db-ask~="tool"] div:has(> [data-testid="permission-request-question"]):not([data-testid="permission-plan-card"] *) { display: none !important; }`;
let toolDocks = 0;
function hideToolCards() {
  if (!toolDocks++) addStyle(`${STYLE_ID}-tool`, TOOL_CSS);
  return () => {
    if (!--toolDocks) document.getElementById(`${STYLE_ID}-tool`)?.remove();
  };
}
function addStyle(id: string, css: string) {
  document.getElementById(id)?.remove();
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}

/**
 * 그 세션에 보낼 글을 쓰던 중인지: 작성창에 포커스와 글이 있거나, 인용에 말을 쓰고 있다. 이때 온 답할 것은 판을 접은 채 띄운다.
 * 잠깐 멈췄어도 판이 작성창 자리를 가져가면 이어 친 키가 버려지거나 답으로 나가기 때문이다. focused: 그 세션 탭의 작성창이 지금 고른 작성창이다(플러그인이 띄운 대화의 작성창은 여기에 잡히지 않아 DOM 으로 본다).
 */
export function isDrafting(agentId: string, focused: boolean) {
  const at = document.activeElement;
  if (!at) return false;
  const mine = focused || at.closest(`[data-testid="${chatTestId(agentId)}"]`) != null;
  return (mine && Boolean(at.closest(COMPOSER)) && Boolean(at.value?.trim())) || at.closest("[data-db-quotes]")?.closest(`[data-testid="${DOCK_PREFIX}${agentId}"]`) != null;
}

export function startAskPlace(): () => void {
  if (Platform.OS !== "web") return () => {};
  addStyle(STYLE_ID, CSS);
  return () => document.getElementById(STYLE_ID)?.remove();
}

/** 그 세션 판의 글 칸에 포커스를 준다. */
export function focusDock(testId: string) {
  document.body.querySelector(`[data-testid="${testId}"] textarea`)?.focus();
}

/** 위로 올라가며 selector 를 처음 품는 조상. */
function around(node: Node, selector: string): Node | null {
  for (let at = node.parentElement; at && at !== document.body; at = at.parentElement) if (at.querySelector(selector)) return at;
  return null;
}

/** 플러그인이 띄운 대화에서 접은 판·인용과 작성창의 위아래를 바꾼다. 둘의 높이가 바뀔 때마다 다시 잰다. */
function swapWithComposer(node: Node, host: Node): () => void {
  const off = (name: string, target: Node) => (target.removeAttribute(name), target.style.removeProperty("--db-swap"));
  let area: Node | null = null;
  const clips: Node[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const size = () => {
    if (!area) return;
    node.style.setProperty("--db-swap", `${area.offsetHeight}px`);
    area.style.setProperty("--db-swap", `${node.offsetHeight}px`);
  };
  const observer = new ResizeObserver(size);
  const start = (left: number) => {
    // 작성창을 감싼 칸 가운데 대화와 나란히 놓인 것.
    for (let at = host.querySelector(COMPOSER); at && at !== host && !area; at = at.parentElement) if (at.parentElement?.querySelector(CHAT)) area = at;
    if (!area) {
      if (left) timer = setTimeout(() => start(left - 1), 100);
      return;
    }
    for (let at = area.parentElement; at && at !== host; at = at.parentElement) clips.push(at);
    for (const at of clips) at.setAttribute("data-db-dock-unclip", "");
    node.setAttribute("data-db-dock-above", "");
    area.setAttribute("data-db-dock-below", "");
    observer.observe(node);
    observer.observe(area);
    size();
  };
  start(20);
  return () => {
    if (timer) clearTimeout(timer);
    observer.disconnect();
    for (const at of clips) at.removeAttribute("data-db-dock-unclip");
    off("data-db-dock-above", node);
    if (area) off("data-db-dock-below", area);
  };
}

/**
 * quoting: 작성창 위에 쌓아 보이는 인용 개수. kinds: 판이 대신하는 Paseo 카드 종류(question·tool). expanded: 판을 펴서 작성창 자리를 쓴다. wide: 대화 폭보다 넓게 쓴다(시안).
 * 붙인 속성은 판이 사라지면 지운다.
 */
export function useAskPlace(ref: RefObject<View | null>, { kinds, expanded, wide, quoting }: { kinds: string; expanded: boolean; wide: boolean; quoting: number }) {
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const node = ref.current as unknown as Node | null;
    if (!node) return;
    const undo: (() => void)[] = [];
    const mark = (target: Node | null, name: string, value = "") => {
      if (!target) return;
      target.setAttribute(name, value);
      undo.push(() => target.removeAttribute(name));
    };
    const host = node.closest(HOST);
    mark(host ?? around(node, CHAT), "data-db-ask", kinds);
    if (quoting) mark(host ?? around(node, COMPOSER), "data-db-quoting", String(quoting));
    if (kinds.split(" ").includes("tool")) undo.push(hideToolCards());
    if (host) {
      if (!expanded) undo.push(swapWithComposer(node, host));
      return () => undo.forEach((run) => run());
    }

    const track = node.closest(TRACK);
    for (let at = node.parentElement; at && track?.contains(at); at = at.parentElement) mark(at, "data-db-dock-path");
    let bar = track;
    while (bar && getComputedStyle(bar).position !== "absolute" && bar.parentElement !== document.body) bar = bar.parentElement;
    mark(bar, "data-db-dock-bar", wide ? "wide" : "");
    let timer: ReturnType<typeof setTimeout> | null = null;
    let area: Node | null = null;
    const hideComposer = (left: number) => {
      area = around(node, COMPOSER);
      // 작성창이 판보다 늦게 붙을 수 있다.
      if (area) {
        mark(area, "data-db-docked");
        // 작성창을 감싼 칸에 최소 높이가 있어 감춰도 빈 자리가 남는다.
        for (let at = area.querySelector(COMPOSER)?.parentElement ?? null; at && at !== area; at = at.parentElement) mark(at, "data-db-dock-empty");
      }
      else if (left) timer = setTimeout(() => hideComposer(left - 1), 100);
    };
    const composer = around(node, COMPOSER)?.querySelector(COMPOSER) ?? null;
    const hadFocus = Boolean(composer?.contains(document.activeElement));
    if (expanded) hideComposer(20);
    return () => {
      if (timer) clearTimeout(timer);
      undo.forEach((run) => run());
      // 판이 작성창 자리를 차지하며 가져간 포커스를, 다른 곳을 누르지 않았으면 돌려준다.
      if (hadFocus && expanded && (document.activeElement === document.body || !document.activeElement)) composer?.querySelector("textarea")?.focus();
    };
  }, [ref, kinds, expanded, wide, quoting]);
}
