import { Platform } from "react-native";
import { type NoteColors, pickSummary, showNoteBox } from "./note-box";

/*
 * 웹·데스크톱 전용 DOM 코드. RN Web View 가 만든 DOM 요소에 뷰어 iframe 을 직접 붙인다. 네이티브에서는 쓰지 않는다.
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

export const WEB = Platform.OS === "web";

/**
 * host(RN Web View 의 DOM 요소)에 src 를 띄운 iframe 을 붙인다.
 * 뷰어가 요소 선택 결과({ abPick })를 보내면 요청 입력칸을 띄우고, 완료하면 onPick 으로 작성창에 첨부한 뒤
 * 결과({ abPickResult: composer·none·cancel })를 돌려준다.
 */
export function mountFrame(host: unknown, src: string, onPick: (detail: string, note: string) => boolean, colors: NoteColors): { destroy(): void } | null {
  if (!WEB || !host) return null;
  const frame = document.createElement("iframe");
  frame.src = src;
  frame.title = "브라우저";
  frame.style.cssText = "flex:1;width:100%;min-height:0;border:0;display:block";
  frame.allow = "clipboard-read; clipboard-write";
  const onMessage = ({ source, data }: FrameMessageEvent) => {
    if (source !== frame.contentWindow || !data || typeof data !== "object") return;
    const detail = (data as { abPick?: unknown }).abPick;
    if (typeof detail !== "string") return;
    const reply = (result: string) => frame.contentWindow?.postMessage({ abPickResult: result }, "*");
    const { label, url } = pickSummary(detail);
    showNoteBox(host, label, url, colors, (note) => reply(onPick(detail, note) ? "composer" : "none"), () => reply("cancel"));
  };
  window.addEventListener("message", onMessage);
  (host as { appendChild(child: DomFrame): void }).appendChild(frame);
  return {
    destroy() {
      window.removeEventListener("message", onMessage);
      frame.remove();
    },
  };
}

/** usage-log 에 기능 사용을 알린다(usage-log 가 「plugin.use」로 남긴다). usage-log 가 없으면 아무 일도 없다. */
export function reportUse(plugin: string, feature: string) {
  const g = globalThis as { dispatchEvent?: (event: unknown) => boolean; CustomEvent?: new (type: string, init: { detail: unknown }) => unknown };
  if (!WEB || !g.dispatchEvent || !g.CustomEvent) return;
  g.dispatchEvent(new g.CustomEvent("paseo-usage", { detail: { plugin, feature } }));
}
