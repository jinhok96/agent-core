import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";

/** 화면 props 에는 openScreen 이 없다. contribute 에서 받은 client.openScreen 을 여기에 둔다. */
let opener: ((input: PluginOpenScreenInput) => void) | null = null;

export function setScreenOpener(open: (input: PluginOpenScreenInput) => void) {
  opener = open;
}

export function openScreen(input: PluginOpenScreenInput) {
  opener?.(input);
}

/**
 * 작업 보드를 열고 카드 내용 칸을 띄운다. 화면 params 는 탭에 남아 보드가 다시 마운트될 때마다 다시 읽히므로,
 * 누른 시각(at)을 붙여 보드가 그 한 번만 창을 열게 한다.
 */
export function openCardEditor(cardId: string, start = false, now = false) {
  openScreen({ screenId: "work", params: { [start ? "start" : "edit"]: cardId, at: String(Date.now()), ...(now ? { now: "1" } : {}) } });
}
