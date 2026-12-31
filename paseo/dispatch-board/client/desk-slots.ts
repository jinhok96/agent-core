/*
 * 「내 차례」 화면의 칸 배치. 화면을 열 때만 왼쪽부터 사이드바 위에서 아래 순서로 놓는다(sidebarSorted).
 * - 그 뒤로는 자리를 바꾸지 않는다. 새로 기다리는 세션은 오른쪽 끝에 붙고, 확인하거나 내린 칸만 빠진다.
 * - 답해서 다시 돌아가는 세션도 제자리에 둔다.
 * - 칸 수를 넘으면 가로로 굴려 본다. 기다리는 세션이 칸 수보다 적으면 돌아가는 세션으로 채운다.
 */
export interface DeskInput {
  /** 나를 기다리는 세션(붙일 순서). */
  turn: readonly string[];
  /** 돌아가는 세션(붙일 순서). 칸이 남을 때만 새로 붙인다. */
  run: readonly string[];
  /** 기다리지 않아도 이미 있는 칸이면 남길 세션(작성창을 연 세션, 답해서 돌아가는 하위 세션 등). */
  keep: ReadonlySet<string>;
  /** 한 화면에 보이는 칸 수. */
  count: number;
}

/** 사이드바 순서로 놓는다. 사이드바에 없는 세션은 뒤에 둔다. */
export const sidebarSorted = (ids: readonly string[], order: ReadonlyMap<string, number>): string[] => {
  const at = (id: string) => order.get(id) ?? order.size;
  return [...ids].sort((a, b) => at(a) - at(b));
};

export function nextSlots(prev: readonly string[], { turn, run, keep, count }: DeskInput): string[] {
  const kept = prev.filter((id) => turn.includes(id) || run.includes(id) || keep.has(id));
  const out = [...kept, ...turn.filter((id) => !kept.includes(id))];
  return [...out, ...run.filter((id) => !out.includes(id)).slice(0, Math.max(0, count - out.length))];
}

/** 칸이 바뀐 뒤 맨 왼쪽에 보일 칸. 보던 칸이 빠졌으면 그 오른쪽 칸이 자리를 잇는다. */
export function anchorAt(prev: readonly string[], first: number, next: readonly string[]): number {
  const id = prev.slice(first).find((it) => next.includes(it));
  return id ? next.indexOf(id) : Math.max(0, next.length - 1);
}
