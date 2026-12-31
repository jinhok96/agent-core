/** 채팅 쪽(client/run-block.tsx)과 터미널 페이지(terminal/main.ts)가 주고받는 메시지. */
export interface FrameTheme {
  background: string;
  foreground: string;
  selection: string;
}
export type ToFrame = { type: "output"; reset: boolean; data: string } | { type: "exit" } | { type: "focus" } | { type: "copy" } | { type: "theme"; theme: FrameTheme };
export type FromFrame = { type: "ready" } | { type: "input"; data: string } | { type: "size"; cols: number; rows: number } | { type: "height"; height: number } | { type: "open"; url: string } | { type: "text"; text: string };

export const FONT_SIZE = 12;
/** 명령이 보는 화면 높이(줄). 출력이 적으면 쓴 줄만큼만 보인다. */
export const ROWS = 16;
