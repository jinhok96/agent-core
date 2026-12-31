import { Platform } from "react-native";
import type { RemoteRequest } from "../shared/editor-page";

/*
 * 웹·데스크톱 전용 DOM 코드. 메모장 데스크톱 편집기(플러그인 서버가 서빙하는 페이지)를 iframe 으로 넣는다.
 * 플러그인 SDK 의 DocumentFrame 은 blob: 주소만 받아 쓸 수 없어서, RN Web View 가 만든 DOM 요소에 직접 붙인다.
 * 네이티브에서는 아무것도 하지 않는다(null).
 */

// 이 모듈이 쓰는 DOM 전역만 선언한다(플러그인은 DOM 라이브러리 없이 타입 검사한다).
interface DomFrame {
  src: string;
  srcdoc: string;
  title: string;
  allow: string;
  setAttribute(name: string, value: string): void;
  style: { cssText: string; pointerEvents: string };
  contentWindow: { postMessage(message: unknown, origin: string): void } | null;
  remove(): void;
}
interface DomHost {
  appendChild(child: DomFrame): void;
}
interface DomMessageEvent {
  source: unknown;
  origin: string;
  data: unknown;
}
interface DomNode {
  contains(other: unknown): boolean;
}
type DomListener = (event: { target: unknown; key?: string }) => void;
declare const document: {
  createElement(tag: "iframe"): DomFrame;
  addEventListener(type: string, listener: DomListener, capture?: boolean): void;
  removeEventListener(type: string, listener: DomListener, capture?: boolean): void;
};
declare const localStorage: { getItem(key: string): string | null };
declare const Storage: { prototype: { setItem(this: unknown, key: string, value: string): void } };
declare const window: {
  addEventListener(type: "message", listener: (event: DomMessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: DomMessageEvent) => void): void;
  addEventListener(type: "blur", listener: () => void): void;
  addEventListener(type: "storage", listener: (event: { key: string | null }) => void): void;
  removeEventListener(type: "blur", listener: () => void): void;
  dispatchEvent(event: unknown): boolean;
  open(url: string, target: string, features: string): unknown;
};
declare const KeyboardEvent: new (
  type: string,
  init: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; bubbles: boolean; cancelable: boolean },
) => unknown;

/** 지금 붙어 있는 편집기 iframe 들. 칸 경계를 끄는 동안 마우스를 가로채지 않게 잠시 끈다. */
const frames = new Set<DomFrame>();
/** 붙어 있는 편집기마다 메시지를 보내는 함수. */
const posters = new Set<(message: FrameMessage) => void>();

/**
 * 데스크톱 편집기 서버(127.0.0.1)에 이 화면이 닿는지. Paseo 와 데몬이 다른 컴퓨터에 있거나(원격 데몬, 휴대폰 브라우저)
 * 브라우저가 로컬 주소를 막으면 닿지 않는다. 그때는 iframe 대신 간단 편집기를 쓴다.
 */
// 데스크톱 메인 창은 새 창 처리기가 없어 크기를 주지 않으면 800px 너비 창으로 열려 본문이 잘린다.
export function openLinkWindow(url: string) {
  window.open(url, "_blank", "noopener,noreferrer,width=1600,height=1100");
}

export async function reachable(url: string, timeoutMs = 2500) {
  if (!WEB) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(url, { mode: "no-cors", signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 모든 편집기에 같은 메시지를 보낸다(파일 변경 알림). */
export function postToAllFrames(message: FrameMessage) {
  for (const post of posters) post(message);
}

/** Esc 를 누르면 fn 을 부른다(웹). 돌려준 함수로 감시를 끝낸다. */
export function watchEscape(fn: () => void) {
  if (!WEB) return () => {};
  const onKey: DomListener = (event) => {
    if (event.key === "Escape") fn();
  };
  document.addEventListener("keydown", onKey, true);
  return () => document.removeEventListener("keydown", onKey, true);
}

/**
 * 팝오버 밖을 누르면(편집기 iframe 포함) 닫는다. iframe 을 누르면 이 창의 문서에는 클릭이 오지 않고 창 blur 가 생겨 그것도 바깥 클릭으로 본다.
 * Esc 로도 닫는다. inside 는 팝오버의 DOM 요소(RN Web View ref). 돌려준 함수로 감시를 끝낸다.
 */
export function watchOutside(inside: unknown, onOutside: () => void): () => void {
  if (!WEB) return () => {};
  const down: DomListener = (event) => {
    const node = inside as Partial<DomNode> | null;
    if (typeof node?.contains === "function" && node.contains(event.target)) return;
    onOutside();
  };
  const key: DomListener = (event) => {
    if (event.key === "Escape") onOutside();
  };
  const blur = () => onOutside();
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("keydown", key, true);
  window.addEventListener("blur", blur);
  return () => {
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", blur);
  };
}

/** 칸·사이드바 경계를 끄는 동안 iframe 이 마우스 이벤트를 삼켜 끌기가 끊기지 않게 한다. */
export function setFramesInteractive(interactive: boolean) {
  for (const frame of frames) frame.style.pointerEvents = interactive ? "" : "none";
}

/**
 * 편집기(iframe) 안에서 눌린 Paseo 단축키를 Paseo 창에 다시 보낸다.
 * Paseo 는 window keydown 으로 전역 단축키(커맨드 센터 등)를 받는데, 교차 출처 iframe 안의 키는 부모로 올라오지 않는다.
 */
function replayKey(message: FrameMessage) {
  // 편집기가 넘기는 것은 ⌘·Ctrl 조합뿐이다. 그 밖의 키는 받지 않는다.
  if (!message.key || message.key.length > 20 || !(message.metaKey || message.ctrlKey)) return;
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: message.key,
      code: message.code ?? "",
      metaKey: Boolean(message.metaKey),
      ctrlKey: Boolean(message.ctrlKey),
      shiftKey: Boolean(message.shiftKey),
      altKey: Boolean(message.altKey),
      bubbles: true,
      cancelable: true,
    }),
  );
}

export const WEB = Platform.OS === "web";

/** Paseo 기본 콘텐츠 폭(theme.ts contentMaxWidth)과 「넓게」 폭. */
const CONTENT_WIDTH = { default: 820, wide: 1200 } as const;

const APP_SETTINGS_KEY = "@paseo:app-settings";
const settingsListeners = new Set<() => void>();
let settingsPatched = false;

/**
 * Paseo 앱 설정(폭·글꼴 등)이 저장될 때마다 알린다. 같은 창 안 저장은 storage 이벤트가 오지 않아 setItem 을 감싸고,
 * 다른 창의 저장은 storage 이벤트로 받는다. 돌려주는 함수로 푼다.
 */
export function onAppSettingsChange(listener: () => void): () => void {
  if (!WEB) return () => {};
  if (!settingsPatched) {
    settingsPatched = true;
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: unknown, key: string, value: string) {
      original.call(this, key, value);
      if (key !== APP_SETTINGS_KEY || !settingsListeners.size) return;
      // 리스너 예외가 Paseo 의 저장 호출로 올라가지 않게 하나씩 막는다.
      for (const l of [...settingsListeners]) {
        try {
          l();
        } catch (error) {
          console.error("[notes] 앱 설정 감시 실패", error);
        }
      }
    };
    window.addEventListener("storage", (event) => {
      if (event.key === APP_SETTINGS_KEY) settingsListeners.forEach((l) => l());
    });
  }
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

/**
 * Paseo 설정 > 레이아웃 > 콘텐츠 너비(채팅·입력창·마크다운 미리보기 폭). 「전체」면 null.
 * 플러그인 API 에 없어 Paseo 앱이 웹 저장소에 두는 앱 설정(`@paseo:app-settings`)을 읽는다. 못 읽으면 기본 폭.
 */
export function contentMaxWidth(): number | null {
  if (!WEB) return CONTENT_WIDTH.default;
  try {
    const value = (JSON.parse(localStorage.getItem("@paseo:app-settings") ?? "{}") as { contentWidth?: unknown }).contentWidth;
    if (value === "full") return null;
    if (value === "wide") return CONTENT_WIDTH.wide;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  } catch {
    // 형식이 바뀌었으면 기본 폭을 쓴다.
  }
  return CONTENT_WIDTH.default;
}

export type FrameMessage = {
  type?: string;
  path?: string;
  name?: string;
  href?: string;
  from?: string;
  width?: number | null;
  text?: string;
  base?: string | null;
  ok?: boolean;
  colors?: Record<string, string>;
  /** 채팅 마크다운 모양(chat-style.tsx). */
  css?: string;
  calloutTitles?: Record<string, string>;
  focusTitle?: boolean;
  paths?: string[];
  hashes?: Record<string, string>;
  /** 원격 편집기의 부탁(type "remote")과 그 답(type "reply"). */
  id?: number;
  req?: RemoteRequest;
  value?: unknown;
  error?: string;
  key?: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

export type MountedFrame = {
  post(message: FrameMessage): void;
  destroy(): void;
};

/**
 * host(RN Web View 의 DOM 요소)에 iframe 을 붙인다. 그 iframe 이 보낸 메시지만 onMessage 로 넘긴다.
 * src 는 편집기 서버 페이지, srcdoc 은 편집기 서버에 닿지 않는 화면용 원격 편집기(shared/editor-page.ts)다.
 */
export function mountFrame(host: unknown, page: { src: string } | { srcdoc: string }, onMessage: (message: FrameMessage) => void): MountedFrame | null {
  if (!WEB || !host) return null;
  const frame = document.createElement("iframe");
  const remote = "srcdoc" in page;
  if (remote) frame.srcdoc = page.srcdoc;
  else frame.src = page.src;
  frame.title = "메모 편집기";
  frame.style.cssText = "flex:1;width:100%;min-height:0;border:0;display:block;background:transparent";
  // 편집기는 스크립트·자기 서버 요청만 쓴다. 최상위 창 이동은 막고, 코드 블록 복사를 위해 클립보드만 허용한다.
  // 원격 편집기는 이 화면과 같은 출처가 되지 않게 allow-same-origin 을 빼 고유 출처(null)로 띄운다.
  frame.setAttribute("sandbox", `allow-scripts${remote ? "" : " allow-same-origin"} allow-popups allow-popups-to-escape-sandbox allow-downloads`);
  frame.allow = "clipboard-read; clipboard-write";
  // 원격 편집기는 출처가 null 이라 받는 쪽을 못 박을 수 없다. 그 대신 창 객체만 본다(srcdoc 은 다른 주소로 옮겨 가지 않는다).
  const origin = remote ? "*" : new URL(page.src).origin;
  (host as DomHost).appendChild(frame);
  const win = frame.contentWindow;
  frames.add(frame);
  const listener = (event: DomMessageEvent) => {
    const data = event.data as (FrameMessage & { source?: string }) | null;
    // iframe 이 다른 주소로 옮겨 가도 같은 창 객체이므로 출처(origin)까지 본다.
    if (remote ? event.source !== win : event.source !== frame.contentWindow || event.origin !== origin) return;
    if (data?.source !== "paseo-notes") return;
    if (data.type === "key") replayKey(data);
    else onMessage(data);
  };
  window.addEventListener("message", listener);
  // 받는 쪽 출처를 못 박아 다른 곳으로 옮겨 간 iframe 에는 보내지 않는다.
  const post = (message: FrameMessage) => frame.contentWindow?.postMessage({ ...message, source: "paseo-notes-host" }, origin);
  posters.add(post);
  return {
    post,
    destroy() {
      posters.delete(post);
      frames.delete(frame);
      frame.remove();
      // 원격 편집기는 닫힐 때(pagehide) 마지막 저장을 메시지로 보낸다. 그 메시지는 iframe 을 지운 뒤에 오므로 잠시 더 듣는다.
      if (remote) setTimeout(() => window.removeEventListener("message", listener), 5000);
      else window.removeEventListener("message", listener);
    },
  };
}
