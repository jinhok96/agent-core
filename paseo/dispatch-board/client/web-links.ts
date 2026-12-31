import { Platform } from "react-native";
import { tailscaleUrl } from "./loopback";

/*
 * 대화 속 localhost 링크 누름을 가로채 브라우저 패널로 연다(웹·데스크톱 전용). 패널이 앱 안 브라우저면 localhost 그대로,
 * 바깥 브라우저면 Tailscale 주소로 바꿔 연다. 워크스페이스 밖이면 바깥 브라우저로 Tailscale 주소를 연다.
 * Paseo 마크다운 링크는 <a> 의 onClick 에서 열리므로, document capture 단계에서 먼저 막는다.
 */

interface Anchor {
  getAttribute(name: string): string | null;
}
interface LinkEvent {
  button: number;
  target: { closest?(selector: string): Anchor | null } | null;
  preventDefault(): void;
  stopPropagation(): void;
}
declare const document: {
  addEventListener(type: "click", listener: (event: LinkEvent) => void, capture: boolean): void;
  removeEventListener(type: "click", listener: (event: LinkEvent) => void, capture: boolean): void;
};
declare const window: { location: { pathname: string; hash: string } };

/** 지금 보는 화면의 호스트와 워크스페이스(`/h/<serverId>/workspace/<workspaceId>`). */
export function currentRoute(): { serverId: string; workspaceId: string | null } | null {
  const { pathname, hash } = window.location;
  const match = `${pathname}${hash}`.match(/\/h\/([^/?#]+)(?:\/workspace\/([A-Za-z0-9._~-]+))?/);
  if (!match) return null;
  return { serverId: decodeURIComponent(match[1]), workspaceId: match[2] ?? null };
}

export function startLoopbackLinks(open: (input: { url: string; remoteUrl: string; workspaceId: string | null }) => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const onClick = (event: LinkEvent) => {
    if (event.button !== 0) return;
    const href = event.target?.closest?.("a[href]")?.getAttribute("href");
    const route = href ? currentRoute() : null;
    const remoteUrl = href && route ? tailscaleUrl(href, route.serverId) : null;
    if (!href || !remoteUrl || !route) return;
    event.preventDefault();
    event.stopPropagation();
    open({ url: href, remoteUrl, workspaceId: route.workspaceId });
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}
