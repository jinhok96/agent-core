import { Platform } from "react-native";

/*
 * 웹·데스크톱 전용 DOM 코드. 네이티브에서는 아무것도 하지 않는다.
 * 플러그인은 DOM 라이브러리 없이 타입 검사하므로 쓰는 전역만 선언한다.
 */

interface DomElement {
  tagName: string;
  isContentEditable?: boolean;
  dispatchEvent(event: unknown): boolean;
  closest(selector: string): DomElement | null;
}
interface DomKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}
type KeyListener = (event: DomKeyEvent) => void;
declare const document: {
  activeElement: DomElement | null;
  addEventListener(type: "keydown", listener: KeyListener, capture: boolean): void;
  removeEventListener(type: "keydown", listener: KeyListener, capture: boolean): void;
};
declare const navigator: { userAgent: string };
declare const KeyboardEvent: new (
  type: string,
  init: {
    key: string;
    code: string;
    keyCode: number;
    which: number;
    metaKey: boolean;
    ctrlKey: boolean;
    bubbles: boolean;
    cancelable: boolean;
  },
) => unknown;

function isEditable(element: DomElement | null) {
  if (!element) return false;
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable === true;
}

function enterEvent(withModifier: boolean, from: DomKeyEvent) {
  return new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13,
    metaKey: withModifier && from.metaKey,
    ctrlKey: withModifier && from.ctrlKey,
    bubbles: true,
    cancelable: true,
  });
}

/**
 * 편집 칸 밖에서 ⌘+Enter(macOS)·Ctrl+Enter(그 밖)를 누르면 focusComposer 로 입력칸을 잡고 입력칸에서 Enter 를 누른 것처럼 보낸다.
 * 입력칸 안의 ⌘+Enter 는 「기본 전송 동작」의 반대(대기열 설정이면 즉시 전송)라서, 먼저 맨 Enter 를 보내 기본 동작을 따른다.
 * 「전송 단축키」가 ⌘+Enter 라 맨 Enter 를 입력칸이 처리하지 않았으면(preventDefault 안 함) 그때 ⌘/Ctrl+Enter 를 보낸다.
 * 세션 입력칸 안의 ⌘/Ctrl+Enter 는 맨 Enter 로 바꿔 보내, Enter 와 같은 기본 동작을 따르게 한다(반대 동작은 전송 버튼 길게 누르기로 남는다).
 * focusComposer 가 false 를 돌려주면(보고 있는 세션 없음) 키를 건드리지 않는다.
 * window 가 아니라 document 에 건다. 메모장 편집기가 iframe 안의 단축키를 window 로 다시 보내는데, 그것까지 받지 않기 위해서다.
 */
export function listenSendShortcut(focusComposer: () => Promise<boolean> | false): () => void {
  if (Platform.OS !== "web") return () => {};
  const mac = navigator.userAgent.includes("Mac");
  const listener: KeyListener = (event) => {
    if (event.key !== "Enter" || event.repeat || event.isComposing || event.defaultPrevented) return;
    if (event.shiftKey || event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
    const active = document.activeElement;
    if (isEditable(active)) {
      // 세션 입력칸 안의 ⌘/Ctrl+Enter 도 맨 Enter 와 같은 「기본 전송 동작」(대기열 설정이면 대기열)을 따르게 한다.
      // 맨 Enter 를 입력칸이 처리하지 않았으면(「전송 단축키」가 ⌘+Enter) 원래 키를 그대로 둔다.
      if (!active!.closest('[data-testid="message-input-root"]')) return;
      if (active!.dispatchEvent(enterEvent(false, event))) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const focusing = focusComposer();
    if (!focusing) return;
    event.preventDefault();
    event.stopPropagation();
    void focusing.then((focused) => {
      const input = document.activeElement;
      if (!focused || !isEditable(input)) return;
      const enter = (withModifier: boolean) => input!.dispatchEvent(enterEvent(withModifier, event));
      if (enter(false)) enter(true);
    });
  };
  document.addEventListener("keydown", listener, true);
  return () => document.removeEventListener("keydown", listener, true);
}
