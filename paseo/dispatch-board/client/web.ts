import { Platform, type PressableProps } from "react-native";
import { currentRoute } from "./web-links";

/*
 * 브라우저 탭을 오른쪽 분할 칸으로 보내는 우회로(웹·데스크톱 전용).
 * 플러그인 API(navigation.openBrowser)는 지금 칸에 새 탭만 연다. Paseo 의 분할·탭 이동은 단축키로만 되므로,
 * 탭을 연 뒤 Paseo 맥 기본 단축키를 합성 키 입력으로 보낸다(맥이 아니면 커맨드 센터로 같은 명령을 고른다).
 * Paseo 는 window keydown(capture)으로 받고 isTrusted 를 보지 않는다(packages/app/src/keyboard/internal/sources/dom.web.ts).
 * 오른쪽 칸이 있는지는 Paseo 가 로컬 저장소에 남기는 작업 영역 레이아웃으로 판단한다.
 * 구조를 확신할 수 없으면 아무것도 보내지 않는다(새 탭으로 남는다).
 */

// 이 모듈이 쓰는 DOM 전역만 선언한다(플러그인은 DOM 라이브러리 없이 타입 검사한다).
interface DomElement {
  parentElement: DomElement | null;
  firstElementChild: DomElement | null;
  textContent: string | null;
  value?: string;
  getAttribute(name: string): string | null;
  closest?(selector: string): DomElement | null;
  matches?(selector: string): boolean;
  querySelector?(selector: string): DomElement | null;
  click(): void;
  dispatchEvent?(event: unknown): boolean;
}
declare const document: {
  body: DomElement;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  addEventListener(type: string, listener: (event: { isTrusted: boolean; target: DomElement | null }) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: { isTrusted: boolean; target: DomElement | null }) => void, capture?: boolean): void;
};
declare const window: {
  innerWidth: number;
  innerHeight: number;
  dispatchEvent(event: unknown): boolean;
  localStorage: { length: number; key(index: number): string | null; getItem(key: string): string | null };
  navigator: { platform: string; userAgent: string };
};
declare const KeyboardEvent: new (
  type: string,
  init: { key: string; code: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; bubbles?: boolean },
) => unknown;
declare const HTMLInputElement: { prototype: object };
declare const MutationObserver: new (callback: (records: { addedNodes: ArrayLike<unknown>; removedNodes: ArrayLike<unknown> }[]) => void) => {
  observe(target: DomElement, options: { childList: boolean; subtree: boolean }): void;
  disconnect(): void;
};
declare const Storage: { prototype: { setItem(this: unknown, key: string, value: string): void } };
declare const Event: new (type: string, init: { bubbles: boolean }) => unknown;

interface PaneNode {
  kind: "pane";
  pane: {
    id: string;
    hidden?: boolean;
    focusedTabId?: string | null;
    tabs?: { tabId: string; target?: { kind?: string; pluginId?: string; panelId?: string } }[];
  };
}
interface GroupNode {
  kind: "group";
  group: { id: string; direction: "horizontal" | "vertical"; children: LayoutNode[] };
}
type LayoutNode = PaneNode | GroupNode;
interface Layout {
  root: LayoutNode;
  focusedPaneId: string | null;
}

const SHORTCUTS = {
  // 탭 닫기: 데스크톱 앱(desktopBindings)은 ⌘W, 웹은 ⌥⇧W (keyboard-shortcuts.ts workspace.tab.close.current).
  closeTab: { key: "w", code: "KeyW", metaKey: true },
  closeTabWeb: { key: "W", code: "KeyW", altKey: true, shiftKey: true },
  splitRight: { key: "\\", code: "Backslash", metaKey: true },
  focusLeft: { key: "ArrowLeft", code: "ArrowLeft", metaKey: true, shiftKey: true },
  focusRight: { key: "ArrowRight", code: "ArrowRight", metaKey: true, shiftKey: true },
  moveTabRight: { key: "ArrowRight", code: "ArrowRight", metaKey: true, altKey: true, shiftKey: true },
  // 오른쪽 사이드 패널(파일·변경 사항 탐색기) 열고 닫기(sidebar.toggle.right).
  toggleRightPanel: { key: "e", code: "KeyE", metaKey: true },
  // 맥이 아닌 데스크톱 앱의 탭 닫기와 커맨드 센터.
  closeTabCtrl: { key: "w", code: "KeyW", ctrlKey: true },
  commandCenterCtrl: { key: "k", code: "KeyK", ctrlKey: true },
  escape: { key: "Escape", code: "Escape" },
} as const;

/*
 * 분할·칸 포커스·탭 이동 단축키는 맥에만 있다(keyboard-shortcuts.ts, when: { mac: true }).
 * 맥이 아니면 커맨드 센터(Ctrl+K)에 같은 명령의 제목을 입력하고 그 줄을 누른다. 제목은 한국어·영어 화면 순서로 찾는다.
 */
const COMMANDS = {
  splitRight: ["창을 오른쪽으로 분할", "Split pane right"],
  focusLeft: ["왼쪽 창에 포커스", "Focus pane left"],
  focusRight: ["오른쪽 창에 포커스", "Focus pane right"],
  moveTabRight: ["탭을 오른쪽으로 이동", "Move tab right"],
} as const;

function typeInto(input: DomElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent?.(new Event("input", { bubbles: true }));
}

// 명령을 고르는 동안 커맨드 센터가 깜빡이지 않게 그 오버레이(패널의 부모)를 투명하게 둔다.
const HIDE_CC_CSS = `html[data-db-hide-cc] *:has(> [data-testid="command-center-panel"]) { opacity: 0 !important; }`;

function hideCommandCenter(hidden: boolean) {
  const doc = document as unknown as StyleDocument & {
    documentElement: { setAttribute(name: string, value: string): void; removeAttribute(name: string): void };
  };
  if (!doc.getElementById("dispatch-board-hide-cc")) {
    const style = doc.createElement("style");
    style.id = "dispatch-board-hide-cc";
    style.textContent = HIDE_CC_CSS;
    doc.head.appendChild(style);
  }
  if (hidden) doc.documentElement.setAttribute("data-db-hide-cc", "");
  else doc.documentElement.removeAttribute("data-db-hide-cc");
}

async function runCommand(titles: readonly string[]): Promise<boolean> {
  hideCommandCenter(true);
  try {
    return await pickCommand(titles);
  } finally {
    hideCommandCenter(false);
  }
}

async function pickCommand(titles: readonly string[]): Promise<boolean> {
  press(SHORTCUTS.commandCenterCtrl);
  const findInput = () => document.querySelectorAll('[data-testid="command-center-input"]')[0];
  await waitForDom(() => Boolean(findInput()), 1_000);
  const input = findInput();
  if (!input) return false;
  // 제목을 담은 누를 수 있는 요소 중 가장 안쪽(글자가 가장 적은) 것이 그 명령 줄이다.
  const rowsOf = (title: string) =>
    Array.from(document.querySelectorAll('[data-testid="command-center-panel"] [tabindex], [data-testid="command-center-panel"] [role="button"]'))
      .filter((el) => el.textContent?.includes(title))
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0));
  for (const title of titles) {
    typeInto(input, title);
    await waitForDom(() => rowsOf(title).length > 0, 300);
    const rows = rowsOf(title);
    if (rows[0]) {
      rows[0].click();
      await waitForDom(() => !findInput(), 300);
      return true;
    }
  }
  console.warn("[dispatch-board] 커맨드 센터에서 명령을 찾지 못함", titles);
  press(SHORTCUTS.escape);
  return false;
}

/** 맥은 단축키, 아니면 커맨드 센터로 같은 칸 동작을 한다. */
async function paneAction(name: keyof typeof COMMANDS, mac: boolean): Promise<boolean> {
  if (!mac) return runCommand(COMMANDS[name]);
  press(SHORTCUTS[name]);
  return true;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function isMacWeb() {
  if (Platform.OS !== "web") return false;
  const nav = window.navigator;
  return /Mac/i.test(nav.platform || nav.userAgent);
}

function isElectron() {
  return /Electron/i.test(window.navigator.userAgent);
}

function press(shortcut: { key: string; code: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }) {
  window.dispatchEvent(new KeyboardEvent("keydown", { ...shortcut, bubbles: true }));
  window.dispatchEvent(new KeyboardEvent("keyup", { ...shortcut, bubbles: true }));
}

/** 로컬 저장소에서 `<serverId>:<workspaceId>` 레이아웃을 찾는다. 형식이 다르면 null. */
function readLayout(serverId: string, workspaceId: string): Layout | null {
  const needle = `"${serverId}:${workspaceId}"`;
  const storage = window.localStorage;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    const raw = storage.getItem(key);
    if (!raw || !raw.includes(needle) || !raw.includes("focusedPaneId")) continue;
    try {
      const found = findLayout(JSON.parse(raw), `${serverId}:${workspaceId}`);
      if (found) return found;
    } catch {
      // 다른 값이면 넘어간다.
    }
  }
  return null;
}

function findLayout(value: unknown, layoutKey: string, depth = 0): Layout | null {
  if (!value || typeof value !== "object" || depth > 6) return null;
  const record = value as Record<string, unknown>;
  const candidate = record[layoutKey] as Layout | undefined;
  if (candidate && typeof candidate === "object" && candidate.root && "focusedPaneId" in candidate) return candidate;
  for (const child of Object.values(record)) {
    const found = findLayout(child, layoutKey, depth + 1);
    if (found) return found;
  }
  return null;
}

/** 맨 위 가로 묶음에서 보이는 칸 목록. 다른 모양(세로 분할·중첩)이면 null. */
function topLevelPanes(layout: Layout): string[] | null {
  if (layout.root.kind === "pane") return [layout.root.pane.id];
  if (layout.root.group.direction !== "horizontal") return null;
  const ids: string[] = [];
  for (const child of layout.root.group.children) {
    if (child.kind !== "pane") return null;
    if (!child.pane.hidden) ids.push(child.pane.id);
  }
  return ids;
}

function tabsIn(node: LayoutNode): NonNullable<PaneNode["pane"]["tabs"]> {
  if (node.kind === "pane") return node.pane.tabs ?? [];
  return node.group.children.flatMap(tabsIn);
}

/**
 * 이 워크스페이스에 주소가 urlPrefix 로 시작하는 브라우저 탭이 이미 있는지.
 * 탭 목록은 작업 영역 레이아웃에, 탭별 주소는 Paseo 의 `workspace-browser-store` 에 있다. 못 읽으면 false.
 */
export function hasBrowserTab(serverId: string, workspaceId: string, urlPrefix: string): boolean {
  if (Platform.OS !== "web") return false;
  const layout = readLayout(serverId, workspaceId);
  if (!layout) return false;
  const ids = tabsIn(layout.root)
    .map((tab) => tab.target as { kind?: string; browserId?: string } | undefined)
    .filter((target) => target?.kind === "browser" && target.browserId)
    .map((target) => target?.browserId as string);
  if (ids.length === 0) return false;
  try {
    const raw = window.localStorage.getItem("workspace-browser-store");
    const browsers = (raw ? JSON.parse(raw)?.state?.browsersById : null) as Record<string, { url?: string }> | null;
    return ids.some((id) => browsers?.[id]?.url?.startsWith(urlPrefix));
  } catch {
    return false;
  }
}

/**
 * 브라우저 탭을 열기 전에 오른쪽 칸으로 포커스를 옮긴다. 칸이 하나뿐이면 빈 오른쪽 칸을 만든다(분할하면 새 칸에 포커스가 간다).
 * 그러면 탭이 처음부터 오른쪽 칸에 열려, 열고 나서 옮기는 것보다 명령이 하나로 준다.
 */
export async function focusRightPane(serverId: string, workspaceId: string): Promise<boolean> {
  if (Platform.OS !== "web") return false;
  const layout = readLayout(serverId, workspaceId);
  const panes = layout && topLevelPanes(layout);
  if (!layout || !panes || !layout.focusedPaneId) return false;
  const index = panes.indexOf(layout.focusedPaneId);
  if (index < 0) return false;
  if (index > 0) return true;
  const ok = await paneAction(panes.length > 1 ? "focusRight" : "splitRight", isMacWeb());
  if (ok) await waitForLayout(() => readLayout(serverId, workspaceId)?.focusedPaneId !== layout.focusedPaneId, 500);
  return ok;
}

/**
 * 방금 연 브라우저 탭(지금 칸의 활성 탭)을 오른쪽 칸으로 보낸다.
 * - 이미 오른쪽 칸에 있으면 그대로 둔다.
 * - 오른쪽에 칸이 있으면 탭만 옮긴다.
 * - 칸이 하나뿐이면 빈 오른쪽 칸을 만들고, 원래 칸으로 포커스를 돌린 뒤 탭을 옮긴다.
 */
export async function moveNewTabToRightSplit(serverId: string, workspaceId: string): Promise<boolean> {
  if (Platform.OS !== "web") return false;
  const mac = isMacWeb();
  // openBrowser 가 작업 영역으로 이동해 새 브라우저 탭을 활성으로 저장할 때까지 기다린다(저장은 이 함수가 불린 뒤에 일어난다).
  // 이미 열린 탭으로 가기만 해 새 탭이 없으면 시간이 다 된 뒤 지금 활성 탭으로 판단한다.
  const before = readLayout(serverId, workspaceId);
  const known = new Set(before ? tabsIn(before.root).map((t) => t.tabId) : []);
  await waitForLayout(() => {
    const l = readLayout(serverId, workspaceId);
    const pane = l?.focusedPaneId ? findPane(l.root, l.focusedPaneId) : null;
    const active = pane?.tabs?.find((t) => t.tabId === pane.focusedTabId);
    return active?.target?.kind === "browser" && !known.has(active.tabId);
  }, 500);
  const layout = readLayout(serverId, workspaceId);
  const panes = layout && topLevelPanes(layout);
  if (!layout || !panes || !layout.focusedPaneId) return false;
  const index = panes.indexOf(layout.focusedPaneId);
  if (index < 0) return false;
  // 방금 연 브라우저 탭이 활성일 때만 옮긴다(openBrowser 가 늦으면 다른 탭을 옮기게 된다).
  const focused = findPane(layout.root, layout.focusedPaneId);
  const active = focused?.tabs?.find((t) => t.tabId === focused.focusedTabId);
  if (active?.target?.kind !== "browser") return false;
  if (index > 0) return true; // 이미 오른쪽 칸이다.
  if (panes.length > 1) return paneAction("moveTabRight", mac);
  if (!(await paneAction("splitRight", mac))) return false;
  // 칸 추가와 포커스 이동이 둘 다 저장될 때까지 기다린다(따로 저장되면 포커스 판정이 틀린다).
  await waitForLayout(() => {
    const l = readLayout(serverId, workspaceId);
    return Boolean(l && (topLevelPanes(l)?.length ?? 0) > panes.length && l.focusedPaneId !== layout.focusedPaneId);
  }, 500);
  const after = readLayout(serverId, workspaceId);
  if (after?.focusedPaneId && after.focusedPaneId !== layout.focusedPaneId) {
    if (!(await paneAction("focusLeft", mac))) return false;
    await waitForLayout(() => readLayout(serverId, workspaceId)?.focusedPaneId === layout.focusedPaneId, 500);
  }
  return paneAction("moveTabRight", mac);
}

/*
 * 대기열 한꺼번에 보내기(웹·데스크톱 전용).
 * Paseo 는 세션이 쉴 때마다 대기열 맨 앞 하나만 보낸다(host-runtime.ts drain). 그 순간 남은 메시지의
 * 「지금 보내기」 버튼을 차례로 눌러 같은 턴에 합친다. 보내기 설정이 「끌어들이기」면 지금 턴에 지시로 들어가고,
 * 「대기열」이면 직전 턴을 끊고 이어 보내 마지막 턴이 모두를 처리한다.
 * 사용자가 직접 「지금 보내기」·「편집」을 눌러 줄어든 경우는 건드리지 않는다.
 */
const SEND_NOW_LABELS = ["대기 중인 메시지 지금 보내기", "Send queued message now"];
const EDIT_LABELS = ["대기 중인 메시지 편집", "Edit queued message"];
const MANUAL_GRACE_MS = 2_000;

function labelSelector(labels: string[]) {
  return labels.map((l) => `[aria-label="${l}"]`).join(",");
}

/** 「지금 보내기」 버튼 → 대기열 줄(queueItem) → 대기열 묶음(queueTrack). Paseo composer/index.tsx 구조. */
function queueItemOf(button: DomElement) {
  return button.parentElement?.parentElement ?? null;
}
function queueTrackOf(button: DomElement) {
  return queueItemOf(button)?.parentElement ?? null;
}

function readQueues() {
  const tracks = new Map<DomElement, { texts: string[]; buttons: DomElement[] }>();
  const buttons = Array.from(document.querySelectorAll(labelSelector(SEND_NOW_LABELS)));
  for (const button of buttons) {
    const track = queueTrackOf(button);
    if (!track) continue;
    const entry = tracks.get(track) ?? { texts: [], buttons: [] };
    entry.texts.push(queueItemOf(button)?.firstElementChild?.textContent?.trim() ?? "");
    entry.buttons.push(button);
    tracks.set(track, entry);
  }
  return tracks;
}

/** 화면이 바뀔 때마다 cond 를 보고 참이 되면(또는 timeoutMs 가 지나면) 끝난다. */
function waitForDom(cond: () => boolean, timeoutMs: number) {
  return new Promise<void>((resolve) => {
    if (cond()) return resolve();
    const done = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new MutationObserver(() => cond() && done());
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(done, timeoutMs);
  });
}

/** Paseo 가 세션 대화를 읽는 동안 그 자리에 두는 표시(packages/app/src/panels/agent-panel.tsx). */
const CHAT_LOADING = ["agent-loading", "agent-history-overlay", "agent-initial-fill"].map((id) => `[data-testid="${id}"]`).join(",");
/** 읽기가 늦거나 실패하면 이만큼만 기다린다. */
const CHAT_WAIT_MS = 300;

const workspaceDeck = (workspaceId: string) => document.querySelector(`[data-testid^="workspace-deck-entry-"][data-testid$=":${workspaceId}"]`);

/** 이 워크스페이스 화면이 이미 떠 있고 읽는 중인 대화가 없는지. 화면째 새로 그리는 중이면 false. */
export function chatShown(workspaceId: string): boolean {
  if (Platform.OS !== "web") return true;
  const deck = workspaceDeck(workspaceId);
  return Boolean(deck?.firstElementChild) && !deck?.querySelector?.(CHAT_LOADING);
}

/** 이 워크스페이스 화면에 읽는 중인 대화가 없어지면 run 을 부른다. 돌려주는 함수로 취소한다. */
export function afterChatShown(workspaceId: string, run: () => void): () => void {
  let stopped = false;
  const deck = workspaceDeck(workspaceId);
  void waitForDom(() => stopped || !deck?.querySelector?.(CHAT_LOADING), CHAT_WAIT_MS).then(() => {
    if (!stopped) run();
  });
  return () => {
    stopped = true;
  };
}

function inputHasText(text: string) {
  if (!text) return false;
  return Array.from(document.querySelectorAll("textarea, input")).some((el) => (el.value ?? "").trim() === text);
}

export function startQueueFlush(): () => void {
  if (Platform.OS !== "web") return () => {};
  const seen = new WeakMap<DomElement, string[]>();
  const manualUntil = new WeakMap<DomElement, number>();
  const flushing = new WeakSet<DomElement>();

  // 사용자가 직접 누른 대기열 버튼(isTrusted)은 그 묶음을 잠시 건드리지 않는다. 합성 click() 은 isTrusted 가 false 다.
  const onClick = (event: { isTrusted: boolean; target: DomElement | null }) => {
    if (!event.isTrusted || !event.target?.closest) return;
    const button = event.target.closest(labelSelector([...SEND_NOW_LABELS, ...EDIT_LABELS]));
    const track = button ? queueTrackOf(button) : null;
    if (track) manualUntil.set(track, Date.now() + MANUAL_GRACE_MS);
  };
  document.addEventListener("click", onClick, true);

  async function flush(track: DomElement) {
    flushing.add(track);
    try {
      for (let guard = 0; guard < 20; guard++) {
        const entry = readQueues().get(track);
        if (!entry || entry.buttons.length === 0) break;
        const before = entry.buttons.length;
        entry.buttons[0].click();
        await waitForDom(() => (readQueues().get(track)?.buttons.length ?? 0) < before, 1_000);
      }
    } finally {
      flushing.delete(track);
      seen.delete(track);
    }
  }

  const check = () => {
    for (const [track, { texts }] of readQueues()) {
      const previous = seen.get(track);
      seen.set(track, texts);
      if (!previous || flushing.has(track)) continue;
      if (texts.length === 0 || texts.length >= previous.length) continue;
      if ((manualUntil.get(track) ?? 0) > Date.now()) continue;
      // Paseo 는 맨 앞 하나를 꺼내 보낸다. 남은 목록이 이전 목록에서 첫 줄만 빠진 모양일 때만 이어 보낸다
      // (탭 전환으로 다른 세션 대기열이 같은 자리에 그려지거나, 중간 줄을 지운 경우는 건드리지 않는다).
      const drainedFirst = texts.length === previous.length - 1 && texts.every((t, i) => t === previous[i + 1]);
      if (!drainedFirst) continue;
      if (inputHasText(previous[0])) continue; // 맨 앞 줄을 편집해 입력창으로 돌린 것.
      void flush(track);
    }
  };
  // 대기열 버튼이 붙거나 떨어질 때만 다시 읽는다(스트리밍 등 다른 화면 변경은 걸러 쉬는 동안 일을 하지 않는다).
  const selector = labelSelector(SEND_NOW_LABELS);
  const touchesQueue = (nodes: ArrayLike<unknown>) =>
    Array.from(nodes).some((node) => {
      const el = node as DomElement;
      return Boolean(el.matches?.(selector) || el.querySelector?.(selector));
    });
  const observer = new MutationObserver((records) => {
    if (records.some((r) => touchesQueue(r.addedNodes) || touchesQueue(r.removedNodes))) check();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  check();

  return () => {
    observer.disconnect();
    document.removeEventListener("click", onClick, true);
  };
}

/*
 * 글 드래그 → 「인용」「복사」 버튼(웹·데스크톱 전용).
 * 세션 채팅(Paseo `agent-chat-scroll`)에서 글을 고르면 그 위에 작은 버튼을 띄운다. 「인용」을 누르면 onQuote(글)를 부르고,
 * 붙인 인용과 그에 대한 말은 작성창 위 판(quote-dock.tsx)에 쌓인다.
 * 입력칸 안에서 고른 글과 채팅 밖(설정·보드 등)은 대상이 아니다. 버튼은 플러그인 화면 밖에 떠야 해서 DOM 으로 직접 그린다.
 */
const CHAT_SELECTOR = '[data-testid="agent-chat-scroll"]';
/**
 * 플러그인이 띄운 AgentChat(옆 칸 상위 세션 패널, 사이드바 호버 카드)은 testID 로 세션 id 를 남긴다.
 * 그 안의 글·인용 알약은 포커스된 칸과 상관없이 그 세션 것이다. 플러그인 탭이 포커스되면 Paseo 의 focused 작성창이 비기 때문이다.
 */
const CHAT_AGENT_PREFIX = "db-chat:";
export const chatTestId = (agentId: string) => `${CHAT_AGENT_PREFIX}${agentId}`;
/** 작성창마다 넣은 보이지 않는 표식(composer-marker.tsx)의 testID 앞부분. 뒤는 그 작성창을 찾는 키다. */
export const COMPOSER_MARKER_PREFIX = "db-composer:";
/**
 * 인용을 붙이거나 읽을 작성창. agentId 는 플러그인 AgentChat 안일 때 그 세션, composerKey 는 같은 칸 작성창의 표식 키,
 * 둘 다 없으면 포커스된 작성창이다. 분할 화면에서 포커스되지 않은 칸도 자기 칸 작성창을 쓰게 한다.
 */
export type QuoteTarget = { agentId: string | null; composerKey: string | null; dockAgentId: string | null };
/** 답할 판(ask-dock.tsx)이 자기 세션 id 를 남기는 testID 앞부분. */
export const DOCK_PREFIX = "db-dock:";
function quoteTargetOf(node: QuoteNode | null): QuoteTarget {
  const host = node?.closest?.(`[data-testid^="${CHAT_AGENT_PREFIX}"]`) ?? null;
  const agentId = host?.getAttribute?.("data-testid")?.slice(CHAT_AGENT_PREFIX.length) || null;
  if (agentId) return { agentId, composerKey: null, dockAgentId: agentId };
  // 위로 올라가며 표식이 처음 보이는 조상(= 같은 칸)에서 찾는다.
  let marker: QuoteNode | null = null;
  for (let n = node; n && !marker; n = n.parentElement) marker = n.querySelector?.(`[data-testid^="${COMPOSER_MARKER_PREFIX}"]`) ?? null;
  const composerKey = marker?.getAttribute?.("data-testid")?.slice(COMPOSER_MARKER_PREFIX.length) || null;
  // 판이 있는 칸에는 ask-place.ts 가 표시를 붙인다.
  const dock = node?.closest?.("[data-db-ask]")?.querySelector?.(`[data-testid^="${DOCK_PREFIX}"]`);
  return { agentId: null, composerKey, dockAgentId: dock?.getAttribute?.("data-testid")?.slice(DOCK_PREFIX.length) || null };
}

interface QuoteDom {
  createElement(tag: string): QuoteNode;
  body: QuoteNode;
  addEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
}
interface QuoteNode {
  style: Record<string, string>;
  value?: string;
  placeholder?: string;
  rows?: number;
  focus?(): void;
  textContent: string | null;
  innerHTML: string;
  setAttribute(name: string, value: string): void;
  appendChild(child: QuoteNode): void;
  remove(): void;
  addEventListener(type: string, listener: (event: QuoteEvent) => void): void;
  parentElement: QuoteNode | null;
  firstElementChild?: QuoteNode | null;
  closest?(selector: string): QuoteNode | null;
  querySelector?(selector: string): QuoteNode | null;
  getAttribute?(name: string): string | null;
  isContentEditable?: boolean;
}
interface QuoteEvent {
  preventDefault(): void;
  stopPropagation(): void;
  key?: string;
  shiftKey?: boolean;
  isComposing?: boolean;
}
interface QuoteSelection {
  rangeCount: number;
  anchorNode: (QuoteNode & { nodeType: number; parentElement: QuoteNode | null }) | null;
  toString(): string;
  getRangeAt(index: number): { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
  removeAllRanges(): void;
}
declare const getSelection: () => QuoteSelection | null;
declare const getComputedStyle: (node: QuoteNode) => { color: string; backgroundColor: string };
declare const innerWidth: number;

// Lucide "quote" 아이콘(MIT). 버튼이 Paseo 아이콘과 같은 모양이 되게 그대로 쓴다.
const QUOTE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/></svg>';

// Lucide "copy" 아이콘(MIT).
const COPY_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

/** Paseo 테마 색(플러그인 theme.colors 중 인용 버튼이 쓰는 것). 사이드바 머리 항목이 렌더할 때마다 넘겨준다. */
export interface QuoteThemeColors {
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  accentForeground: string;
}
let quoteTheme: QuoteThemeColors | null = null;
const themeListeners = new Set<() => void>();

export function setQuoteTheme(colors: QuoteThemeColors) {
  if (
    quoteTheme &&
    quoteTheme.surface1 === colors.surface1 &&
    quoteTheme.border === colors.border &&
    quoteTheme.foreground === colors.foreground
  ) {
    return;
  }
  quoteTheme = colors;
  themeListeners.forEach((listener) => listener());
}

const QUOTE_PILL_LABEL = /^인용 .+ 열기$/;

/** target 은 고른 글이 있는 칸의 작성창(QuoteTarget). */
export function startQuoteButton({ onQuote, onCopy }: { onQuote(text: string, target: QuoteTarget): void; onCopy(text: string): void }): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = document as unknown as QuoteDom;
  // Paseo 떠 있는 메뉴(팝오버) 모양: surface1 바탕 + border 테두리 + 반경 lg.
  const frame = doc.createElement("div");
  Object.assign(frame.style, {
    position: "fixed",
    zIndex: "2147483647",
    display: "none",
    gap: "2px",
    padding: "3px",
    borderRadius: "10px",
    borderWidth: "1px",
    borderStyle: "solid",
    boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
    fontFamily: "inherit",
  });
  let current = "";
  let target: QuoteTarget = { agentId: null, composerKey: null, dockAgentId: null };
  const hide = () => {
    frame.style.display = "none";
    current = "";
  };
  const themed: (() => void)[] = [];
  const addButton = (label: string, svg: string, name: string, primary: boolean, run: () => void) => {
    const button = doc.createElement("button");
    Object.assign(button.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      height: "32px",
      padding: "0 12px",
      border: "none",
      borderRadius: "7px",
      fontFamily: "inherit",
      fontSize: "13px",
      fontWeight: "500",
      cursor: "pointer",
    });
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", name);
    button.innerHTML = `${svg}<span>${label}</span>`;
    let hovered = false;
    const paint = () => {
      const t = quoteTheme;
      if (!t) return;
      Object.assign(button.style, primary ? { color: t.accentForeground, background: t.accent, opacity: hovered ? "0.9" : "1" } : { color: t.foreground, background: hovered ? t.surface2 : "transparent" });
    };
    button.addEventListener("mouseenter", () => ((hovered = true), paint()));
    button.addEventListener("mouseleave", () => ((hovered = false), paint()));
    // 버튼을 누를 때 선택이 풀리지 않게 mousedown 기본 동작을 막는다.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (current) run();
      getSelection()?.removeAllRanges();
      hide();
    });
    themed.push(paint);
    frame.appendChild(button);
  };
  addButton("인용", QUOTE_SVG, "고른 글 인용하기", true, () => onQuote(current, target));
  addButton("복사", COPY_SVG, "고른 글 복사하기", false, () => onCopy(current));
  const applyTheme = () => {
    const t = quoteTheme;
    if (!t) return;
    Object.assign(frame.style, { background: t.surface1, borderColor: t.border });
    themed.forEach((paint) => paint());
  };
  themeListeners.add(applyTheme);
  applyTheme();
  doc.body.appendChild(frame);

  const update = () => {
    const selection = getSelection();
    const text = selection?.toString().trim() ?? "";
    if (!selection || selection.rangeCount === 0 || !text) return hide();
    const anchor = selection.anchorNode;
    const element = anchor && anchor.nodeType === 1 ? anchor : (anchor?.parentElement ?? null);
    if (element?.closest?.("textarea, input, [contenteditable='true']") || element?.isContentEditable) return hide();
    if (!element?.closest?.(CHAT_SELECTOR)) return hide(); // 세션 채팅 밖에서는 띄우지 않는다.
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (!rect.width && !rect.height) return hide();
    if (!quoteTheme) return hide(); // 테마를 아직 못 받았으면 띄우지 않는다.
    current = text;
    target = quoteTargetOf(element);
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - 78), innerWidth - 164);
    const top = rect.top > 52 ? rect.top - 46 : rect.top + rect.height + 8;
    Object.assign(frame.style, { display: "flex", left: `${left}px`, top: `${top}px` });
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onSelection = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(update, 120);
  };
  // Paseo 는 플러그인 첨부를 누르면 항목 url 을 연다. 인용에는 열 주소가 없고 내용은 작성창 위 판에 있으므로 누름을 막는다.
  const swallow = (event: QuoteEvent & { target?: QuoteNode | null }) => {
    if (!QUOTE_PILL_LABEL.test(event.target?.closest?.("[aria-label]")?.getAttribute?.("aria-label") ?? "")) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const presses = ["pointerdown", "pointerup", "mousedown", "mouseup", "click"];
  presses.forEach((type) => doc.addEventListener(type, swallow, true));
  doc.addEventListener("selectionchange", onSelection);
  doc.addEventListener("scroll", hide, true);

  return () => {
    if (timer) clearTimeout(timer);
    presses.forEach((type) => doc.removeEventListener(type, swallow, true));
    doc.removeEventListener("selectionchange", onSelection);
    doc.removeEventListener("scroll", hide, true);
    themeListeners.delete(applyTheme);
    frame.remove();
  };
}

function findPane(node: LayoutNode, id: string): PaneNode["pane"] | null {
  if (node.kind === "pane") return node.pane.id === id ? node.pane : null;
  for (const child of node.group.children) {
    const found = findPane(child, id);
    if (found) return found;
  }
  return null;
}

/**
 * 지금 포커스된 칸의 활성 탭이 이 플러그인의 그 패널일 때만 ⌘W 로 닫는다.
 * 다른 탭(특히 세션 탭은 닫으면 보관된다)을 잘못 닫지 않도록 레이아웃으로 먼저 확인한다.
 */
export async function closeActivePanelTab(serverId: string, workspaceId: string, panelId: string): Promise<boolean> {
  if (Platform.OS !== "web") return false;
  const layout = readLayout(serverId, workspaceId);
  if (!layout?.focusedPaneId) {
    console.warn("[dispatch-board] 탭을 닫지 않음: 레이아웃을 못 읽음", { serverId, workspaceId });
    return false;
  }
  const pane = findPane(layout.root, layout.focusedPaneId);
  const tab = pane?.tabs?.find((t) => t.tabId === pane.focusedTabId);
  if (tab?.target?.kind !== "plugin" || tab.target.panelId !== panelId) {
    console.warn("[dispatch-board] 탭을 닫지 않음: 활성 탭이 바로가기 패널이 아님", { focused: pane?.focusedTabId, target: tab?.target });
    return false;
  }
  // 데스크톱 앱은 ⌘W, 웹은 ⌥⇧W 만 받는다(둘은 동시에 켜지지 않는다). 사용자 에이전트로 데스크톱을 가리기 어려워
  // 그럴 듯한 쪽을 먼저 보내고, 바로가기 탭이 아직 활성일 때만 다른 쪽을 보낸다.
  // 맥이 아닌 데스크톱 앱은 Ctrl+W 다.
  const desktopClose = isMacWeb() ? SHORTCUTS.closeTab : SHORTCUTS.closeTabCtrl;
  const order = isElectron() ? [desktopClose, SHORTCUTS.closeTabWeb] : [SHORTCUTS.closeTabWeb, desktopClose];
  const panelTabId = tab.tabId;
  for (const shortcut of order) {
    press(shortcut);
    await waitForLayout(() => {
      const l = readLayout(serverId, workspaceId);
      return (l?.focusedPaneId ? findPane(l.root, l.focusedPaneId) : null)?.focusedTabId !== panelTabId;
    }, 300);
    const after = readLayout(serverId, workspaceId);
    const afterPane = after?.focusedPaneId ? findPane(after.root, after.focusedPaneId) : null;
    // 처음 그 바로가기 탭이 여전히 활성일 때만 다음 키를 보낸다(다른 탭이 활성이면 그 탭을 닫게 된다).
    if (afterPane?.focusedTabId !== panelTabId) return true;
  }
  console.warn("[dispatch-board] 탭을 닫지 못함: 두 닫기 키 모두 반응 없음");
  return false;
}

/*
 * 팝오버 바깥 클릭·Esc 로 닫기(웹·데스크톱 전용).
 * 팝오버의 투명 막은 그 팝오버를 띄운 영역(예: 사이드바) 안만 덮어서, 가운데 화면을 눌러도 닫히지 않는다.
 * 그래서 문서 전체의 pointerdown 과 Esc 를 본다. RN Web 의 View ref 는 DOM 요소라 contains 로 안팎을 가린다.
 */
interface OutsideTarget {
  contains?(node: unknown): boolean;
}
interface OutsideDocument {
  addEventListener(type: string, listener: (event: { target: unknown; key?: string }) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: { target: unknown; key?: string }) => void, capture?: boolean): void;
}

/**
 * 우클릭(contextmenu) prop(웹·데스크톱 전용). 브라우저 기본 메뉴는 막고 누른 화면 좌표를 넘긴다.
 * RN Web View 는 onContextMenu 를 DOM 으로 넘기지만 RN 타입에 없어 object 로 돌려준다.
 */
export function contextMenuProps(open: ((point: { x: number; y: number }) => void) | undefined): object {
  if (Platform.OS !== "web" || !open) return {};
  return {
    onContextMenu: (event: { clientX: number; clientY: number; preventDefault(): void }) => {
      event.preventDefault();
      open({ x: event.clientX, y: event.clientY });
    },
  };
}

/** 터치는 이만큼 누르고 있어야 카드 끌기나 메뉴가 된다. 그 전에 움직이면 스크롤로 본다. */
export const TOUCH_HOLD_MS = 300;
/** 누르고 있는 동안 이만큼 넘게 움직이면 움직인 것으로 본다. */
export const TOUCH_SLOP = 8;
export interface TouchHold {
  x: number;
  y: number;
  long: boolean;
}

/**
 * 길게 누르기로 우클릭과 같은 메뉴를 여는 Pressable prop(휴대폰 앱 전용). 웹의 터치는 브라우저가 길게 누르기를 contextmenu 로 알린다.
 * 움직이지 않고 뗄 때 연다: 카드는 누른 채 움직이면 끌기(kanban.tsx)이고, 누르고 있는 동안 열면 떼는 손에 메뉴가 닫힐 수 있다.
 * hold 는 지금 누르고 있는 터치를 담는 ref 다.
 */
export function holdReleaseProps(
  open: ((point: { x: number; y: number }) => void) | undefined,
  hold: { current: TouchHold | null },
): Pick<PressableProps, "onLongPress" | "delayLongPress" | "onTouchStart" | "onTouchMove" | "onTouchEnd" | "onTouchCancel"> {
  if (Platform.OS === "web" || !open) return {};
  return {
    delayLongPress: TOUCH_HOLD_MS,
    onTouchStart: ({ nativeEvent: e }) => void (hold.current = { x: e.pageX, y: e.pageY, long: false }),
    onTouchMove: ({ nativeEvent: e }) => {
      const from = hold.current;
      if (from && Math.abs(e.pageX - from.x) + Math.abs(e.pageY - from.y) > TOUCH_SLOP) hold.current = null;
    },
    onTouchCancel: () => void (hold.current = null),
    onLongPress: () => {
      if (hold.current) hold.current.long = true;
    },
    onTouchEnd: () => {
      const from = hold.current;
      hold.current = null;
      if (from?.long) open({ x: from.x, y: from.y });
    },
  };
}

export function onOutsideOrEscape(element: unknown, close: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = document as unknown as OutsideDocument;
  const target = element as OutsideTarget | null;
  const onPointer = (event: { target: unknown }) => {
    if (target?.contains?.(event.target)) return;
    close();
  };
  const onKey = (event: { key?: string }) => {
    if (event.key === "Escape") close();
  };
  // 여는 클릭이 바로 닫지 않도록 다음 틱에 붙인다.
  const timer = setTimeout(() => {
    doc.addEventListener("pointerdown", onPointer, true);
    doc.addEventListener("keydown", onKey, true);
  }, 0);
  return () => {
    clearTimeout(timer);
    doc.removeEventListener("pointerdown", onPointer, true);
    doc.removeEventListener("keydown", onKey, true);
  };
}

interface StyleDocument {
  getElementById(id: string): unknown;
  createElement(tag: string): { id: string; textContent: string | null };
  head: { appendChild(node: unknown): void };
}

/*
 * 움직이는 표시(웹·데스크톱 전용): 「진행 중」 RunningRing 링 회전(spin), 「확인 필요」 BellRing 흔들기(ring),
 * 「질문 대기」 MessageCircleQuestion 튀기(ask), 「기다리는 중」 Hourglass 뒤집기(flip).
 * Paseo indicator-motion(loop.web.ts·steps.ts)과 같은 방식으로 돈다.
 * - CSS @keyframes 가 아니라 Web Animations API 로 건다. CSS 애니메이션은 animationiteration 이벤트 때문에
 *   Chromium 이 반복마다 메인 스레드를 깨운다(2026-12-10 측정: 표시 13개에 메인 프레임 초당 22회 → 1~3회).
 * - 모든 반복을 같은 원점의 초당 30칸 격자에 맞춘다. 몇 개가 돌든 모양이 바뀌는 순간이 초당 30번이라
 *   창을 다시 그리는 횟수가 화면 주사율(120Hz)까지 오르지 않는다.
 * 플러그인 화면 안에서는 Animated 값 변화도, RN Web 의 animationKeyframes 스타일도 반영되지 않았다.
 */
export type IndicatorLoop = "spin" | "ring" | "ask" | "flip";

interface AnimatableElement {
  style: { transformOrigin: string };
  animate(keyframes: object[], options: { duration: number; iterations: number; easing: string }): { startTime: number | null; cancel(): void };
}
declare const matchMedia: (query: string) => { matches: boolean };

/** 한 칸 길이(Paseo INDICATOR_STEP_MS). */
const STEP_MS = 1000 / 30;
/** 격자 원점. 칸 경계가 프레임 시각과 겹쳐 반올림으로 두 프레임에 나뉘지 않게 2.5µs 띄운다(Paseo STEP_GRID_ORIGIN_MS). */
const STEP_GRID_ORIGIN_MS = 0.0025;

const swing = (frames: [number, string][]) => frames.map(([offset, transform]) => ({ offset, transform, easing: "ease-in-out" }));

/** smooth 는 격자를 쓰지 않는다. 짧은 구간에 크게 도는 움직임은 초당 30칸이면 끊겨 보인다. */
const LOOPS: Record<IndicatorLoop, { keyframes: object[]; durationMs: number; origin?: string; smooth?: boolean }> = {
  spin: { durationMs: 900, keyframes: [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }] },
  ring: {
    durationMs: 2000,
    origin: "50% 10%",
    keyframes: swing([
      [0, "rotate(0deg)"],
      [0.06, "rotate(16deg)"],
      [0.12, "rotate(-14deg)"],
      [0.18, "rotate(10deg)"],
      [0.24, "rotate(-6deg)"],
      [0.3, "rotate(0deg)"],
      [1, "rotate(0deg)"],
    ]),
  },
  ask: {
    durationMs: 2000,
    origin: "50% 100%",
    keyframes: swing([
      [0, "translateY(0) rotate(0deg)"],
      [0.1, "translateY(-2px) rotate(-8deg)"],
      [0.2, "translateY(0) rotate(0deg)"],
      [0.28, "translateY(-1px) rotate(6deg)"],
      [0.4, "translateY(0) rotate(0deg)"],
      [1, "translateY(0) rotate(0deg)"],
    ]),
  },
  // 모래가 내려가는 동안 가만히 있다가 반 바퀴 뒤집는다. 모래시계는 위아래 대칭이라 180° 에서 0° 로 돌아와도 끊김이 없다.
  // 0.6초에 180° 를 돌아 격자(한 칸 약 10°)로는 끊겨 보여 smooth 로 둔다. 쉬는 구간은 모양이 바뀌지 않아 다시 그리지 않는다.
  flip: {
    durationMs: 2400,
    smooth: true,
    keyframes: [
      { offset: 0, transform: "rotate(0deg)" },
      { offset: 0.75, transform: "rotate(0deg)", easing: "cubic-bezier(0.65, 0, 0.35, 1)" },
      { offset: 1, transform: "rotate(180deg)" },
    ],
  },
};

/**
 * element(RN Web View 의 DOM 요소)에 name 반복을 건다. 같은 이름은 어디서 언제 붙었든 같은 위상으로 돈다.
 * 웹이 아니거나 시스템 「동작 줄이기」가 켜져 있으면 걸지 않는다. 돌려준 함수로 멈춘다.
 */
export function startIndicatorLoop(element: unknown, name: IndicatorLoop): (() => void) | undefined {
  const el = element as AnimatableElement | null;
  if (Platform.OS !== "web" || typeof el?.animate !== "function") return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const loop = LOOPS[name];
  // 같은 요소에 다른 반복이 걸릴 수 있어(질문 대기 → 기다리는 중) 앞 반복의 기준점이 남지 않게 늘 다시 정한다.
  el.style.transformOrigin = loop.origin ?? "50% 50%";
  const animation = el.animate(loop.keyframes, {
    duration: loop.durationMs,
    iterations: Number.POSITIVE_INFINITY,
    easing: loop.smooth ? "linear" : `steps(${Math.max(1, Math.round(loop.durationMs / STEP_MS))})`,
  });
  animation.startTime = STEP_GRID_ORIGIN_MS;
  return () => animation.cancel();
}

/*
 * 늘릴 수 있는 여러 줄 입력칸(웹·데스크톱 전용, data-db-resize 속성).
 * Paseo 가 모든 요소에 scrollbar-color 를 걸어 기본 스크롤바를 쓰면, 스크롤바가 생길 때 Chromium 이
 * 우측 하단 리사이저에 밝은 틀(위·왼쪽 1px 선)을 그린다. 이 칸만 표준 속성을 풀어 Paseo 의 -webkit- 스크롤바
 * (투명 corner)를 쓰게 하고, 리사이저는 흐린 빗금 두 줄로 직접 그린다.
 * 리사이저 칸은 스크롤바가 없으면 더 커지므로 빗금은 8px 로 고정해 우측 하단에 둔다.
 */
const RESIZE_CSS = `
textarea[data-db-resize] { scrollbar-color: auto; scrollbar-width: auto; }
textarea[data-db-resize]::-webkit-resizer {
  background: linear-gradient(135deg, transparent 50%, var(--colors-foreground-extra-muted) 50% 58%, transparent 58% 72%, var(--colors-foreground-extra-muted) 72% 80%, transparent 80%)
    right bottom / 8px 8px no-repeat;
}
`;

export function ensureResizeStyles() {
  if (Platform.OS !== "web") return;
  const doc = document as unknown as StyleDocument;
  const existing = doc.getElementById("dispatch-board-resize") as { textContent: string | null } | null;
  if (existing) {
    existing.textContent = RESIZE_CSS;
    return;
  }
  const style = doc.createElement("style");
  style.id = "dispatch-board-resize";
  style.textContent = RESIZE_CSS;
  doc.head.appendChild(style);
}

/*
 * 사이드바 세션 호버 카드(웹·데스크톱 전용, data-db-hover-layer·data-db-hover-card 속성).
 * 플러그인은 react-dom 포털을 못 써서, 카드를 사이드바 밖에 띄우려고 RN Modal(웹은 body 포털)에 넣는다.
 * RN Web Modal 은 화면 전체를 덮는 고정 막 몇 겹으로 그려지므로, 막(카드를 품은 조상 div 전부)은 포인터를 통과시키고
 * 카드만 받게 한다. 그래야 카드가 떠 있어도 사이드바 줄의 호버·클릭이 그대로 된다.
 * 막은 div:has(...) 로 고르면 앱의 모든 div 가 견줘져 스타일 계산이 느려지므로, 카드가 붙을 때 조상에 data-db-hover-veil 을 단다(hoverCardFocusRef).
 * 카드는 Modal 포커스 트랩이 처음 포커스를 주는 자리라 테두리를 그리지 않는다.
 */
const HOVER_CARD_CSS = `
[data-db-hover-veil], [data-db-hover-layer], [data-db-hover-layer] > div { pointer-events: none !important; }
[data-db-hover-card] { pointer-events: auto !important; }
[data-db-hover-card]:focus { outline: none; }
`;

interface FocusNode {
  isConnected: boolean;
  parentElement: FocusNode | null;
  closest(selector: string): FocusNode | null;
  contains(node: unknown): boolean;
  focus(): void;
  setAttribute(name: string, value: string): void;
}

/**
 * 호버 카드를 감싼 막에 표시를 달고, 카드가 포커스를 가져가지 않게 한다(카드 View 의 ref 로 쓴다. 카드마다 하나씩 만든다).
 * RN Web Modal 은 열릴 때와 바깥이 포커스를 받을 때마다 포커스를 안으로 끌어오고, 닫힐 때 열리기 전 요소로 되돌린다.
 * 카드는 마우스만 올려도 뜨므로 그대로 두면 작성창에 치던 글이 끊긴다. 끌 API 가 없어, 트랩이 「포커스가 이미 안에 있다」고
 * 보게 감싼 요소의 contains 를 바꾸고, 닫힌 뒤에는 그때 쓰던 요소로 포커스를 돌려놓는다.
 */
export function hoverCardFocusRef(): (node: unknown) => void {
  let card: FocusNode | null = null;
  return (node) => {
    if (Platform.OS !== "web") return;
    if (node) {
      card = node as FocusNode;
      const { body } = document as unknown as { body: FocusNode };
      for (let veil = card.parentElement; veil && veil !== body; veil = veil.parentElement) veil.setAttribute("data-db-hover-veil", "");
      const trap = card.closest("[aria-modal]")?.parentElement;
      if (trap) trap.contains = () => true;
      return;
    }
    const doc = document as unknown as { activeElement: FocusNode | null; body: unknown };
    const current = doc.activeElement;
    if (!current || current === doc.body || card?.contains(current)) return;
    // 트랩의 되돌리기는 카드가 지워진 뒤 따로 도는 effect 라, 그보다 늦게 돌려놓는다.
    setTimeout(() => current.isConnected && current.focus(), 50);
  };
}

export function ensureHoverCardStyles() {
  if (Platform.OS !== "web") return;
  const doc = document as unknown as StyleDocument;
  const existing = doc.getElementById("dispatch-board-hover-card") as { textContent: string | null } | null;
  if (existing) {
    existing.textContent = HOVER_CARD_CSS;
    return;
  }
  const style = doc.createElement("style");
  style.id = "dispatch-board-hover-card";
  style.textContent = HOVER_CARD_CSS;
  doc.head.appendChild(style);
}

/*
 * 화면 전체 기본 전환(웹·데스크톱 전용).
 * 글자색·배경색·투명도 같은 색·투명도 변화가 150ms 로 부드럽게 바뀌게 한다. Paseo 기본 화면도 포함한다.
 * :where() 로 우선순위를 0 으로 두어, 따로 정한 전환·애니메이션(알림 점멸 등)이 있으면 그쪽이 이긴다.
 * 크기·위치는 넣지 않는다(끌기·스크롤·레이아웃이 늦게 따라오지 않게).
 */
interface RemovableStyleDocument {
  getElementById(id: string): { remove(): void } | null;
  createElement(tag: string): { id: string; textContent: string | null };
  head: { appendChild(node: unknown): void };
}

const BASE_TRANSITION_CSS = `
:where(*, *::before, *::after) {
  transition-property: color, background-color, border-color, outline-color, text-decoration-color, fill, stroke, opacity, box-shadow;
  transition-duration: 150ms;
  transition-timing-function: ease;
}
@media (prefers-reduced-motion: reduce) {
  :where(*, *::before, *::after) { transition: none; }
}
`;

export function startBaseTransitions(): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = document as unknown as RemovableStyleDocument;
  if (!doc.getElementById("dispatch-board-transitions")) {
    const style = doc.createElement("style");
    style.id = "dispatch-board-transitions";
    style.textContent = BASE_TRANSITION_CSS;
    doc.head.appendChild(style);
  }
  // 플러그인을 끄거나 지우면 원래대로 돌린다.
  return () => doc.getElementById("dispatch-board-transitions")?.remove();
}

/*
 * 사이드바 헤더(플러그인 헤더 항목 줄)를 사이드바 높이의 30% 까지만 차지하게 한다(웹·데스크톱 전용).
 * Paseo 는 이 영역(ScrollView, testID sidebar-nav-scroll)을 maxHeight 50% 로 묶고 넘치면 스크롤한다.
 * 항목이 많아 낮은 해상도에서 작업 목록을 밀어내므로 상한만 30% 로 덮는다.
 * Paseo 는 이 영역의 스크롤바를 숨기므로(showsVerticalScrollIndicator false) 숨김을 풀어 넘친다는 것이 보이게 한다.
 * 표준 scrollbar-width·color 를 쓰면 맥 기본 설정에서 스크롤하는 동안만 보이므로, 표준 속성을 풀어
 * Paseo 의 -webkit- 스크롤바(8px, 늘 보임)를 쓰게 한다(textarea[data-db-resize] 와 같은 방법).
 */
const SIDEBAR_HEADER_CSS = `
[data-testid="sidebar-nav-scroll"] { max-height: 30% !important; scrollbar-width: auto !important; scrollbar-color: auto !important; }
[data-testid="sidebar-nav-scroll"]::-webkit-scrollbar { display: block !important; }
${launchCss()}
`;

/*
 * 작업 사이드바를 쓰는 동안(html[data-db-nav]) 헤더 항목 줄을 「새 세션 · 많이 쓰는 넷 · 더보기」 타일 한 줄로 접는다.
 * 줄은 Paseo 가 그리므로 다시 만들지 않고 모양만 바꾼다(누르기·선택 표시·숫자는 그대로 동작).
 * data-db-nav="open" 이면 나머지 항목을 타일 아래 두 열로 보여 준다. 「내 차례」 말고는 사용 기록(12-05~12-21)의 클릭 수로 정했다.
 * 타일 글자는 한 줄로 두고, 글자가 들어가지 않는 폭(260px 미만)에서는 아이콘만 남긴다. 펼친 항목은 340px 미만에서 한 열로 둔다.
 * DOM: scroll > 내용 > 묶음 > 항목(display: contents) > 칸 > 여백 > 줄(28px) > [button, 내용(아이콘·글자), 뒤 숫자]
 */
function launchCss() {
  const root = 'html[data-db-nav] [data-testid="sidebar-nav-scroll"]';
  // :has() 와 :nth-child 는 견줘 본 요소마다 「바뀌면 다시 계산」 표시를 남겨, 넓게 걸리면 앱 전체의 스타일 계산이 느려진다.
  // 그래서 늘 헤더 안인지 :is() 로 먼저 가린 요소에만 붙인다(한 요소의 조건은 앞에서부터 본다).
  const item = `:is(${root} > div > div > div)`;
  const tiles = ["dispatch-board-new-session", "dispatch-board-desk-desk", "dispatch-board-boards-work", "notes-notes", "dispatch-board-deploy-deploy", "dispatch-board-nav-more"];
  const button = (id: string) => `[data-testid="plugin-sidebar-${id}"]`;
  const has = (id: string) => `:has(${button(id)})`;
  const tile = `:has(:is(${tiles.map(button).join(", ")}))`;
  const part = `:is(${item}${tile} > div > div > div > *)`;
  return `
${root} { max-height: 45% !important; container-type: inline-size; }
${root} > div > div { display: grid !important; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 4px !important; padding: 4px 12px 8px !important; }
${item} > div { grid-column: span 6; order: 100; }
${item} > div > div { padding: 0 !important; }
html[data-db-nav="tiles"] ${item}:not(${tile}) > div { display: none !important; }
${tiles.map((id, i) => `${item}${has(id)} > div { grid-column: span 2; order: ${i}; }`).join("\n")}
${item}${tile} > div, ${item}${tile} > div > div, ${item}${tile} > div > div > div { height: 48px !important; }
${item}${tile} > div > div > div > button { height: 100% !important; }
${item}${tile} > div > div > div > div { height: 100% !important; padding: 0 2px !important; flex-direction: column !important; align-items: center !important; justify-content: center !important; gap: 4px !important; }
${item}${tile} > div > div > div > div > div[dir] { flex: none !important; max-width: 100%; font-size: 12px !important; font-weight: 500 !important; line-height: 16px !important; white-space: nowrap !important; }
${part}:nth-child(n + 3) { position: absolute !important; top: 4px; left: calc(50% + 10px); height: auto !important; padding: 0 !important; }
${item}${has(tiles[0])} > div > div > div { border-radius: 8px; background-color: rgba(140, 150, 175, 0.2); }
${item}${has(tiles[0])} { --db-new-session: var(--colors-foreground); }
html[class^="dark"] ${item}${has(tiles[0])} { --db-new-session: #ffffff; }
${item}${has(tiles[0])} div[dir] { color: var(--db-new-session) !important; }
${item}${has(tiles[0])} :is(svg, path) { stroke: var(--db-new-session) !important; }
@container (max-width: 339px) {
${item}:not(${tile}) > div { grid-column: 1 / -1; }
}
@container (max-width: 259px) {
${item}${tile} > div, ${item}${tile} > div > div, ${item}${tile} > div > div > div { height: 36px !important; }
${part}:nth-child(2) > div[dir] { display: none !important; }
${part}:nth-child(n + 3) { top: 2px; left: calc(50% + 6px); }
}
`;
}

/** 헤더 항목 줄을 타일로 접거나(tiles) 모두 펼치거나(open) 원래대로(null) 둔다. */
export function setNavTiles(mode: "tiles" | "open" | null) {
  if (Platform.OS !== "web") return;
  const root = (document as unknown as { documentElement: { setAttribute(name: string, value: string): void; removeAttribute(name: string): void } }).documentElement;
  if (mode) root.setAttribute("data-db-nav", mode);
  else root.removeAttribute("data-db-nav");
}

export function startSidebarHeaderCap(): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = document as unknown as RemovableStyleDocument;
  // 플러그인 reload 뒤에도 바뀐 CSS 가 걸리게, 이미 있으면 내용만 바꾼다.
  const existing = doc.getElementById("dispatch-board-sidebar-header") as { textContent: string | null } | null;
  if (existing) existing.textContent = SIDEBAR_HEADER_CSS;
  else {
    const style = doc.createElement("style");
    style.id = "dispatch-board-sidebar-header";
    style.textContent = SIDEBAR_HEADER_CSS;
    doc.head.appendChild(style);
  }
  return () => doc.getElementById("dispatch-board-sidebar-header")?.remove();
}

/*
 * 질문 폼 본문(ScrollView, testID question-form-body) 안의 키보드 포커스 링을 안쪽으로 그린다(웹·데스크톱 전용).
 * Paseo 전역 :focus-visible 링은 요소 바깥 4px(굵기 2px + offset 2px)에 그려지는데, 본문 ScrollView 는 넘침을 자르고
 * 「기타」 입력칸·선택지 줄이 본문 좌우·아래 끝에 붙어 있어 링이 잘린다. offset 을 -2px 로 두어 요소 안쪽에 그린다.
 * 「기타」 입력칸 링은 input 이 아니라 감싼 View 에 JS 포커스 상태(controlActive, outlineOffset 1)로 붙으므로
 * :focus-within 도 잡고, 스타일 클래스보다 앞서도록 !important 를 붙인다.
 */
const QUESTION_FORM_FOCUS_CSS = `
[data-testid="question-form-body"] :is(:focus-visible, :focus-within) { outline-offset: -2px !important; }
`;

export function startQuestionFormFocusInset(): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = document as unknown as RemovableStyleDocument;
  const existing = doc.getElementById("dispatch-board-question-focus") as { textContent: string | null } | null;
  if (existing) existing.textContent = QUESTION_FORM_FOCUS_CSS;
  else {
    const style = doc.createElement("style");
    style.id = "dispatch-board-question-focus";
    style.textContent = QUESTION_FORM_FOCUS_CSS;
    doc.head.appendChild(style);
  }
  return () => doc.getElementById("dispatch-board-question-focus")?.remove();
}

/*
 * 「내 차례」 칸 안의 대화를 칸 폭만큼 넓힌다(웹·데스크톱 전용).
 * Paseo 는 채팅 본문의 최대 폭(설정 「콘텐츠 너비」)을 테마 변수로 두므로 그 칸 안에서만 푼다. 세션 탭의 폭은 그대로다.
 */
const DESK_FILL_CSS = `
[data-db-desk-column] { --content-max-width: 100%; }
`;

export function startDeskFill(): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = document as unknown as RemovableStyleDocument;
  const existing = doc.getElementById("dispatch-board-desk-fill") as { textContent: string | null } | null;
  if (existing) existing.textContent = DESK_FILL_CSS;
  else {
    const style = doc.createElement("style");
    style.id = "dispatch-board-desk-fill";
    style.textContent = DESK_FILL_CSS;
    doc.head.appendChild(style);
  }
  return () => doc.getElementById("dispatch-board-desk-fill")?.remove();
}

/*
 * 새 터미널 탭을 오른쪽 사이드 패널로 보낸다(웹·데스크톱 맥 전용).
 * Paseo 는 새 터미널(⌘⇧T·헤더 버튼)을 늘 가운데 칸에 연다. 오른쪽 패널(탐색기 pane)도 터미널 탭을 받으므로
 * 새 터미널 탭이 가운데 칸의 활성 탭으로 생기면, 패널이 닫혀 있으면 열고(⌘E) 「탭을 오른쪽 칸으로 이동」(⌘⌥⇧→)을 보낸다.
 * 레이아웃은 Paseo 가 로컬 저장소 `workspace-layout-state` 에 남기는 것을 읽는다.
 * 이미 있던 터미널과 사용자가 직접 가운데로 옮긴 터미널은 건드리지 않는다(처음 본 탭만 한 번 옮긴다).
 */
const LAYOUT_STATE_KEY = "workspace-layout-state";
/** Paseo EXPLORER_SIDEBAR_PANE_ID. 저장된 탐색기 pane id 가 없을 때 쓴다. */
const EXPLORER_PANE_ID = "explorer";

interface LayoutState {
  layoutByWorkspace?: Record<string, Layout>;
  explorerPaneIdByWorkspace?: Record<string, string | null>;
  explorerSidebarPaneIdByWorkspace?: Record<string, string | null>;
}

function parseLayoutState(raw: string | null): LayoutState | null {
  try {
    return raw ? ((JSON.parse(raw) as { state?: LayoutState }).state ?? null) : null;
  } catch {
    return null;
  }
}

function readLayoutState(): LayoutState | null {
  return parseLayoutState(window.localStorage.getItem(LAYOUT_STATE_KEY));
}

/**
 * Paseo 가 로컬 저장소의 key 에 쓸 때마다 그 값을 넘긴다(웹·데스크톱 전용). 같은 창의 쓰기는 storage 이벤트가 오지 않아
 * setItem 을 감싼다. 푸는 함수는 그 사이 다른 코드가 다시 감쌌으면 건드리지 않는다.
 */
const storageListeners = new Map<string, Set<(raw: string) => void>>();
let storagePatch: { original: (typeof Storage.prototype)["setItem"]; patched: (typeof Storage.prototype)["setItem"] } | null = null;

export function onLocalStorageWrite(key: string, listener: (raw: string) => void): () => void {
  const proto = Storage.prototype;
  if (!storagePatch) {
    const original = proto.setItem;
    const patched = function (this: unknown, key: string, value: string) {
      original.call(this, key, value);
      const listeners = storageListeners.get(key);
      if (!listeners || this !== window.localStorage) return;
      // 리스너 예외가 Paseo 의 저장 호출로 올라가지 않게 하나씩 막는다.
      for (const l of [...listeners]) {
        try {
          l(value);
        } catch (error) {
          console.error("[dispatch-board] 로컬 저장 감시 실패", key, error);
        }
      }
    };
    proto.setItem = patched;
    storagePatch = { original, patched };
  }
  const listeners = storageListeners.get(key) ?? new Set();
  listeners.add(listener);
  storageListeners.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) storageListeners.delete(key);
    if (storageListeners.size || !storagePatch) return;
    if (proto.setItem === storagePatch.patched) proto.setItem = storagePatch.original;
    storagePatch = null;
  };
}

/** 레이아웃이 저장될 때마다 cond 를 보고 참이 되면 true, timeoutMs 가 지나면 false 로 끝난다. */
function waitForLayout(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  if (cond()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      off();
      clearTimeout(timer);
      resolve(ok);
    };
    const off = onLocalStorageWrite(LAYOUT_STATE_KEY, () => cond() && finish(true));
    const timer = setTimeout(() => finish(cond()), timeoutMs);
  });
}

function explorerPaneId(state: LayoutState, key: string) {
  return state.explorerPaneIdByWorkspace?.[key] ?? state.explorerSidebarPaneIdByWorkspace?.[key] ?? EXPLORER_PANE_ID;
}

function panesIn(node: LayoutNode): PaneNode["pane"][] {
  return node.kind === "pane" ? [node.pane] : node.group.children.flatMap(panesIn);
}

function terminalTabIds(state: LayoutState) {
  return Object.values(state.layoutByWorkspace ?? {}).flatMap((layout) =>
    tabsIn(layout.root)
      .filter((tab) => tab.target?.kind === "terminal")
      .map((tab) => tab.tabId),
  );
}

/** 가운데 칸에서 방금 활성이 된 새 터미널 탭. */
function newTerminalTab(state: LayoutState, seen: Set<string>) {
  // 합성 키는 지금 보는 워크스페이스에 들어가므로, 백그라운드 워크스페이스(에이전트·스크립트가 연 터미널)는 건드리지 않는다.
  const route = currentRoute();
  const current = route?.workspaceId ? `${route.serverId}:${route.workspaceId}` : null;
  for (const [key, layout] of Object.entries(state.layoutByWorkspace ?? {})) {
    if (key !== current) continue;
    if (!layout.focusedPaneId || layout.focusedPaneId === explorerPaneId(state, key)) continue;
    const pane = findPane(layout.root, layout.focusedPaneId);
    const active = pane?.tabs?.find((tab) => tab.tabId === pane.focusedTabId);
    if (active?.target?.kind === "terminal" && !seen.has(active.tabId)) return { key, tabId: active.tabId };
  }
  return null;
}

async function moveTerminalToExplorer(key: string, tabId: string) {
  await wait(150); // 탭이 그려지고 포커스가 잡힐 시간.
  let state = readLayoutState();
  const explorer = state?.layoutByWorkspace?.[key] ? findPane(state.layoutByWorkspace[key].root, explorerPaneId(state, key)) : null;
  if (!explorer || explorer.hidden) {
    press(SHORTCUTS.toggleRightPanel);
    await waitForLayout(() => {
      const s = readLayoutState();
      const root = s?.layoutByWorkspace?.[key]?.root;
      const pane = s && root ? findPane(root, explorerPaneId(s, key)) : null;
      return Boolean(pane && !pane.hidden);
    }, 500);
  }
  // 가운데가 여러 칸이면 오른쪽 끝에 닿을 때까지 몇 번 옮긴다. 사용자가 다른 탭으로 옮겨 가면 멈춘다.
  for (let i = 0; i < 3; i++) {
    state = readLayoutState();
    const layout = state?.layoutByWorkspace?.[key];
    if (!state || !layout) return;
    const pane = panesIn(layout.root).find((p) => p.tabs?.some((tab) => tab.tabId === tabId));
    if (!pane || pane.id === explorerPaneId(state, key)) return;
    if (layout.focusedPaneId !== pane.id || pane.focusedTabId !== tabId) return;
    press(SHORTCUTS.moveTabRight);
    const from = pane.id;
    await waitForLayout(() => {
      const root = readLayoutState()?.layoutByWorkspace?.[key]?.root;
      return !root || !panesIn(root).some((p) => p.id === from && p.tabs?.some((tab) => tab.tabId === tabId));
    }, 500);
  }
}

/** 새 터미널을 오른쪽 패널로 보내지 않을 워크스페이스. 앱 서버를 켜는 쪽(app-servers.tsx)이 닫힌 패널에 조용히 넣는다. */
const quietWorkspaces = new Set<string>();

export function quietTerminals(workspaceId: string): () => void {
  quietWorkspaces.add(workspaceId);
  return () => void quietWorkspaces.delete(workspaceId);
}

export function startTerminalToExplorer(): () => void {
  if (!isMacWeb()) return () => undefined;
  // 플러그인이 켜질 때 이미 있던 터미널은 그대로 둔다. 저장된 상태가 아직 없으면 첫 저장에서 채운다.
  const initial = readLayoutState();
  let seen: Set<string> | null = initial ? new Set(terminalTabIds(initial)) : null;
  // 활성이 아닌 채 처음 본 새 터미널. 탭 추가와 활성화가 따로 저장될 수 있어 한 번 더 저장될 때까지 새 것으로 둔다.
  let fresh = new Set<string>();
  let busy = false;
  let missed = false;
  const tick = async (state: LayoutState | null) => {
    if (!state) return;
    if (!seen) {
      seen = new Set(terminalTabIds(state));
      return;
    }
    if (busy) {
      missed = true; // 옮기는 동안 열린 터미널은 끝난 뒤 다시 본다.
      return;
    }
    const target = newTerminalTab(state, seen);
    fresh.forEach((id) => seen?.add(id));
    const unseen = terminalTabIds(state).filter((id) => !seen?.has(id) && id !== target?.tabId);
    fresh = new Set(unseen);
    if (!target) return;
    seen.add(target.tabId);
    if (quietWorkspaces.has(target.key.slice(target.key.indexOf(":") + 1))) return;
    busy = true;
    try {
      await moveTerminalToExplorer(target.key, target.tabId);
    } finally {
      busy = false;
    }
    if (missed) {
      missed = false;
      void tick(readLayoutState());
    }
  };
  // 레이아웃이 저장될 때만 본다(쉬는 동안 일을 하지 않는다).
  return onLocalStorageWrite(LAYOUT_STATE_KEY, (raw) => void tick(parseLayoutState(raw)));
}

/** usage-log 에 기능 사용을 알린다(usage-log 가 「plugin.use」로 남긴다). 웹·데스크톱에서만, usage-log 가 없으면 아무 일도 없다. */
export function reportUse(plugin: string, feature: string) {
  const g = globalThis as { dispatchEvent?: (event: unknown) => boolean; CustomEvent?: new (type: string, init: { detail: unknown }) => unknown; __paseoUsage?: { use(plugin: string, feature: string): void } };
  if (Platform.OS !== "web") return g.__paseoUsage?.use(plugin, feature);
  if (!g.dispatchEvent || !g.CustomEvent) return;
  g.dispatchEvent(new g.CustomEvent("paseo-usage", { detail: { plugin, feature } }));
}

/** ab-browser 탭의 꺼진 서버 안내에서 「앱 서버 켜기」를 누르면 부른다. */
export function onAppServersRequest(run: (workspaceId: string) => void): () => void {
  const g = globalThis as { addEventListener?: (type: string, f: (e: { detail: { workspaceId: string } }) => void) => void; removeEventListener?: (type: string, f: unknown) => void };
  if (Platform.OS !== "web") return () => {};
  const listener = (e: { detail: { workspaceId: string } }) => run(e.detail.workspaceId);
  g.addEventListener?.("paseo-app-servers", listener);
  return () => g.removeEventListener?.("paseo-app-servers", listener);
}

type PressFlags = { type?: string; detail?: number; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

/** 누르기 이벤트(nativeEvent)에 수식 키가 있는지. */
function hasModifier(event: unknown): boolean {
  const { altKey, ctrlKey, metaKey, shiftKey } = event as PressFlags;
  return Boolean(altKey || ctrlKey || metaKey || shiftKey);
}

/** 마우스 왼쪽 버튼만 누른 것인지(RN Web 은 왼쪽 버튼만 누르기로 친다). 터치는 touchstart, 키보드는 keydown 이고 네이티브에는 type 이 없다. */
export function isPlainMouseDown(event: unknown): boolean {
  return Platform.OS === "web" && (event as PressFlags).type === "mousedown" && !hasModifier(event);
}

/** onPress 로 온 click 이 마우스로 한 것인지. element.click() 은 누른 횟수(detail)가 0 이고, 키보드·네이티브에는 없다. onPressIn 이벤트에는 detail 이 없어 쓸 수 없다. */
export function isMouseClick(event: unknown): boolean {
  return ((event as PressFlags).detail ?? 0) > 0;
}

/** 포커스가 키보드로 왔는지(:focus-visible). 네이티브는 마우스가 없으므로 늘 true. */
export function isKeyboardFocus(target: unknown): boolean {
  if (Platform.OS !== "web") return true;
  return (target as { matches(selector: string): boolean }).matches(":focus-visible");
}

/** 포커스가 이 요소 안에 있는지. 네이티브는 늘 false. */
export function holdsFocus(node: unknown): boolean {
  if (Platform.OS !== "web" || !node) return false;
  return (node as FocusNode).contains((document as unknown as { activeElement: unknown }).activeElement);
}

/** 요소의 DOM 이 목록 안에서 옮겨지면 pointerleave 가 오지 않는다. 포인터가 요소 밖에 닿으면 onLeft 를 부른다. */
export function watchPointerLeft(node: unknown, onLeft: () => void): (() => void) | undefined {
  if (Platform.OS !== "web" || !node) return;
  type Listen = (type: string, listener: (event: { target: unknown }) => void) => void;
  const doc = document as unknown as { addEventListener: Listen; removeEventListener: Listen };
  const check = (event: { target: unknown }) => {
    if (!(node as FocusNode).contains(event.target)) onLeft();
  };
  doc.addEventListener("pointerover", check);
  return () => doc.removeEventListener("pointerover", check);
}

type PointerDoc = { addEventListener(type: string, listener: (event: { target: DomElement | null }) => void, capture?: boolean): void; removeEventListener(type: string, listener: (event: { target: DomElement | null }) => void, capture?: boolean): void };
const pointerDoc = () => document as unknown as PointerDoc;
let movedAt = 0;
if (Platform.OS === "web") pointerDoc().addEventListener("pointermove", () => (movedAt = Date.now()), true);
/** since 뒤로 포인터를 실제로 움직였는지. 메뉴가 닫혀 그 아래 줄이 드러난 것은 움직이지 않아도 pointerenter 가 온다. */
export const pointerMovedSince = (since: number) => movedAt >= since;
/** 포인터를 다음에 움직일 때 한 번 부른다. */
export function onNextPointerMove(run: () => void): () => void {
  const listener = () => (stop(), run());
  const stop = () => pointerDoc().removeEventListener("pointermove", listener, true);
  pointerDoc().addEventListener("pointermove", listener, true);
  return stop;
}
/** 호버 카드 바깥(작성창 등)에서 키를 누르면 부른다. */
export function onTypingOutsideHoverCard(run: () => void): () => void {
  const listener = (event: { target: DomElement | null }) => {
    if (!event.target?.closest?.("[data-db-hover-card]")) run();
  };
  pointerDoc().addEventListener("keydown", listener, true);
  return () => pointerDoc().removeEventListener("keydown", listener, true);
}

/** 작성창의 + 단추를 누를 때 부른다. */
export function onAttachButton(run: () => void): (() => void) | undefined {
  if (Platform.OS !== "web") return;
  const listener = (event: { target: DomElement | null }) => {
    if (event.target?.closest?.('[data-testid="message-input-attach-button"]')) run();
  };
  pointerDoc().addEventListener("click", listener, true);
  return () => pointerDoc().removeEventListener("click", listener, true);
}
/** 창이 닫히며 포커스가 아무 데도 없게 됐는지. */
export function focusLost(): boolean {
  if (Platform.OS !== "web") return false;
  const active = (document as unknown as { activeElement: unknown }).activeElement;
  return !active || active === document.body;
}
