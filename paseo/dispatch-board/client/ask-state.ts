import { useCallback, useSyncExternalStore } from "react";
import type { AskQuestion } from "../shared/ask-dock";

/*
 * 답할 판(ask-dock.tsx)에서 쓰던 답. 요청·카드 id 별로 모듈에 둔다.
 * 같은 세션을 세션 탭·「내 차례」·호버 카드에서 함께 보면 한쪽에서 고른 답이 다른 쪽에도 보이고, 화면을 옮겼다 와도 남는다.
 */
export interface AskState {
  /** 보고 있는 질문 번호(0부터). */
  step: number;
  /** 질문 번호 → 고른 선택지 번호. */
  picks: Readonly<Record<number, readonly number[]>>;
  /** 질문 번호 → 쓴 글. 승인·시안·폼은 0 에 덧붙일 말을 둔다. */
  texts: Readonly<Record<number, string>>;
  /** 크게 보고 있는 시안. null 이면 나란히. */
  big: number | null;
  /** 접어 두고 작성창을 쓴다. */
  collapsed: boolean;
  /** 보냈다. 요청이 풀리거나 실패할 때까지 판을 감춘다. */
  sent: boolean;
  error: string | null;
}

const EMPTY: AskState = { step: 0, picks: {}, texts: {}, big: null, collapsed: false, sent: false, error: null };
const states = new Map<string, AskState>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const askState = (id: string) => states.get(id) ?? EMPTY;

/** 처음 보는 항목의 첫 상태를 정한다. 그리기 전에 부르므로 알리지 않는다(판이 펴졌다 접히며 쓰던 칸의 포커스를 잃지 않게). */
export function seedAsk(id: string, first: () => Partial<AskState>) {
  if (!states.has(id)) states.set(id, { ...EMPTY, ...first() });
}

export function patchAsk(id: string, patch: Partial<AskState>) {
  states.set(id, { ...askState(id), ...patch });
  for (const listener of listeners) listener();
}

export function useAskState(id: string) {
  const state = useSyncExternalStore(subscribe, () => askState(id));
  const patch = useCallback((next: Partial<AskState>) => patchAsk(id, next), [id]);
  return [state, patch] as const;
}

/** 아직 답하지 않은(보내지 않은) 항목 가운데 첫 번째. */
export function useFirstOpen<Item extends { id: string }>(items: readonly Item[]): Item | null {
  const id = useSyncExternalStore(subscribe, () => items.find((item) => !askState(item.id).sent)?.id ?? null);
  return items.find((item) => item.id === id) ?? null;
}

/** 판을 띄운 화면이 있는 세션. 대화 안 카드가 「아래에서 고르기」로 줄어들지 정한다. */
const docks = new Map<string, number>();
export function addDock(agentId: string) {
  const count = (by: number) => {
    docks.set(agentId, (docks.get(agentId) ?? 0) + by);
    for (const listener of listeners) listener();
  };
  count(1);
  return () => count(-1);
}
export const useHasDock = (agentId: string) => useSyncExternalStore(subscribe, () => (docks.get(agentId) ?? 0) > 0);

/** 세션마다 편 판이 묻고 있는 항목. 고른 글을 인용하면 작성창 대신 그 답 칸에 적는다. */
const openItems = new Map<string, Map<object, string>>();
export function addOpenItem(agentId: string, id: string) {
  const view = {};
  const views = openItems.get(agentId) ?? new Map<object, string>();
  openItems.set(agentId, views.set(view, id));
  return () => void views.delete(view);
}
export function quoteIntoAsk(agentId: string, quote: string): boolean {
  const id = [...(openItems.get(agentId)?.values() ?? [])].at(-1);
  if (!id) return false;
  const { step, texts } = askState(id);
  const before = texts[step]?.trim();
  patchAsk(id, { texts: { ...texts, [step]: `${before ? `${before}\n` : ""}「${quote.replace(/\s+/g, " ")}」 ` } });
  return true;
}

const RECOMMENDED = /\s*\((추천|권장|Recommended)\)\s*$/i;
/** 「10초마다 (추천)」 → 라벨과 추천 여부. 답은 원래 라벨로 보낸다. */
export const splitLabel = (label: string) => ({ name: label.replace(RECOMMENDED, "") || label, recommended: RECOMMENDED.test(label) });

/** 한 질문의 답 글. 아직 답하지 않았으면 null. 하나만 고르는 질문에 글을 덧붙이면 「<선택지> · 덧붙임: <글>」 로 보낸다. */
export function answerOf(question: AskQuestion, picks: readonly number[] | undefined, text: string | undefined): string | null {
  const labels = (picks ?? []).flatMap((index) => question.options[index]?.label ?? []);
  const typed = text?.trim() ?? "";
  if (question.multiSelect) return labels.length || typed ? [...labels, typed].filter(Boolean).join(", ") : question.allowEmpty ? "" : null;
  if (labels.length) return typed ? `${labels[0]} · 덧붙임: ${typed}` : labels[0];
  return typed || (question.allowEmpty ? "" : null);
}
