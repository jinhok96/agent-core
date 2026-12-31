import { Platform } from "react-native";

/*
 * 웹·데스크톱 전용 DOM 코드. SDK 의 DocumentFrame 은 blob: 주소만 받고 스크립트를 막아 상대경로가 살지 않으므로,
 * RN Web View 가 만든 DOM 요소에 플러그인 서버 주소의 iframe 을 직접 붙인다. 네이티브에서는 쓰지 않는다.
 */

interface DomFrame {
  src: string;
  title: string;
  allow: string;
  setAttribute(name: string, value: string): void;
  style: { cssText: string };
  remove(): void;
  contentWindow: { postMessage(message: unknown, origin: string): void } | null;
}
type FrameMessageEvent = { source: unknown; data: unknown };
declare const document: { createElement(tag: "iframe"): DomFrame };
declare const window: {
  addEventListener(type: "message", listener: (event: FrameMessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: FrameMessageEvent) => void): void;
};

/** 미리보기 주소별 스크롤 위치. 서버가 HTML 에 붙인 스크립트(SCROLL_KEEPER)가 보내 오고, 탭이 다시 뜨면 돌려준다. 앱이 켜져 있는 동안만 둔다. */
const scrolls = new Map<string, unknown>();
const SCROLL_TAG = "paseoPreviewScroll";

export const WEB = Platform.OS === "web";

export type MountedFrame = {
  reload(): void;
  destroy(): void;
};

/** host(RN Web View 의 DOM 요소)에 src 를 띄운 iframe 을 붙인다. */
export function mountFrame(host: unknown, src: string): MountedFrame | null {
  if (!WEB || !host) return null;
  const frame = document.createElement("iframe");
  frame.src = src;
  frame.title = "파일 미리보기";
  frame.style.cssText = "flex:1;width:100%;min-height:0;border:0;display:block;background:#fff";
  // 크롬에서 연 것처럼 스크립트·폼·팝업은 허용하고, Paseo 창 자체를 다른 주소로 옮기는 것만 막는다(allow-top-navigation 없음).
  frame.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads",
  );
  frame.allow = "clipboard-read; clipboard-write; fullscreen";
  const onMessage = ({ source, data }: FrameMessageEvent) => {
    if (source !== frame.contentWindow || !data || typeof data !== "object") return;
    const message = data as { [SCROLL_TAG]?: string; saved?: unknown };
    if (message[SCROLL_TAG] === "save") scrolls.set(src, message.saved);
    else if (message[SCROLL_TAG] === "ready" && scrolls.has(src)) {
      frame.contentWindow?.postMessage({ [SCROLL_TAG]: "restore", saved: scrolls.get(src) }, "*");
    }
  };
  window.addEventListener("message", onMessage);
  (host as { appendChild(child: DomFrame): void }).appendChild(frame);
  return {
    reload() {
      // 같은 주소를 다시 넣으면 다시 읽는다(서버가 no-store 로 보내 캐시를 쓰지 않는다).
      frame.src = src;
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      frame.remove();
    },
  };
}

const LOCAL_TIMEOUT_MS = 1_500;

/**
 * 미리보기 주소(http://127.0.0.1:포트/…)가 이 기기에서 닿으면 그대로, 닿지 않으면(다른 기기) 데몬 컴퓨터의 remoteHost 로 바꾼다.
 * 데몬 컴퓨터에서는 로컬 요청이 곧바로 성공하므로 기다림이 거의 없다.
 */
export async function reachableUrl(url: string, remoteHost: string | undefined): Promise<string> {
  if (!WEB || !remoteHost) return url;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOCAL_TIMEOUT_MS);
  try {
    await fetch(url, { method: "HEAD", mode: "no-cors", signal: controller.signal });
    return url;
  } catch {
    return url.replace("//127.0.0.1:", `//${remoteHost}:`);
  } finally {
    clearTimeout(timer);
  }
}

/** usage-log 에 기능 사용을 알린다(usage-log 가 「plugin.use」로 남긴다). 웹·데스크톱에서만, usage-log 가 없으면 아무 일도 없다. */
export function reportUse(plugin: string, feature: string) {
  const g = globalThis as { dispatchEvent?: (event: unknown) => boolean; CustomEvent?: new (type: string, init: { detail: unknown }) => unknown };
  if (Platform.OS !== "web" || !g.dispatchEvent || !g.CustomEvent) return;
  g.dispatchEvent(new g.CustomEvent("paseo-usage", { detail: { plugin, feature } }));
}
