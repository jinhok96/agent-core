import type { PluginSurfaceProps } from "@getpaseo/plugin/client";

/*
 * 떠다니는 유령은 React 밖(document.body)에 있어 테마와 세션 열기를 props 로 받지 못한다.
 * 사이드바의 봇 단추가 받은 것을 여기에 두고 유령이 꺼내 쓴다. 한 번 받은 값은 사이드바를 접어도 남는다.
 */
export interface Link {
  theme: PluginSurfaceProps["theme"];
  navigation: PluginSurfaceProps["navigation"];
}

let current: Link | null = null;
const listeners = new Set<() => void>();

export const link = () => current;
export function setLink(next: Link) {
  if (current && current.theme === next.theme && current.navigation === next.navigation) return;
  current = next;
  for (const tell of listeners) tell();
}
export function onLink(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** 유령을 부르거나(말풍선 열기) 재운다. 유령이 없는 앱(휴대폰 네이티브)에서는 비어 있다. */
let ghost: { toggle(): void } | null = null;
export const setGhost = (next: typeof ghost) => void (ghost = next);
export const getGhost = () => ghost;
