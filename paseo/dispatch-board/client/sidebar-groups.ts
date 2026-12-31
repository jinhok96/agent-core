import type { AgentRef } from "@getpaseo/plugin/client";
import { DELETED_COLUMN, type BoardCard, type ScheduleRun } from "../shared/contracts";

/*
 * 작업 사이드바의 묶음 계산(순수 함수). 세션은 보드 칸이 아니라 「내 차례 / 돌아가는 중 / 검토 / 쉬는 중」으로
 * 한 번씩만 보이고, 세션 없는 할 일·백로그와 완료·삭제됨 카드는 목록 끝의 칸 탭에 든다.
 */

export type LiveGroup = "turn" | "run" | "review" | "rest";
/** 세션 상태 갈래. 앞의 셋이 「내 차례」이고, 이 순서로 위에 온다. */
export type StateKey = "ask" | "error" | "check" | "run" | "wait" | "idle";
export const TURN_STATES: readonly StateKey[] = ["ask", "error", "check"];
const NOT_TURN = TURN_STATES.length;

export interface SidebarItem {
  key: string;
  card?: BoardCard;
  /** 살아 있는 세션. 세션 없는 카드·보관된 세션·숨은 루틴 세션이면 null. */
  ref: AgentRef | null;
  routine?: { run: ScheduleRun; name: string };
  /** 자신과 하위 세션 중 가장 급한 상태(TURN_STATES 자리). 내 차례가 아니면 TURN_STATES.length. */
  rank: number;
  /** 답·에러·확인을 기다리는 하위 세션. 상위 줄을 내 차례로 올린다. */
  needy: AgentRef[];
  /** 같은 상태 안의 자리(작을수록 위). */
  order: number;
}

/** 세션을 한 번 훑어 만든 색인: 상태별 목록(최근 활동 순)과 부모별 하위 세션. */
export interface AgentStates {
  byState: Record<StateKey, readonly AgentRef[]>;
  children: ReadonlyMap<string, readonly AgentRef[]>;
  top: readonly AgentRef[];
  routines: ReadonlySet<string>;
  closed: ReadonlySet<string>;
}

export interface Hold {
  id: string;
  rank: number;
  order: number;
}

export interface GroupInput {
  states: AgentStates;
  cards: readonly BoardCard[];
  /** 안 읽은 것을 골라낼 루틴 실행. 아직 못 읽었으면 null(루틴 세션을 보드 밖 세션으로 잘못 올리지 않게). */
  routines: readonly { run: ScheduleRun; name: string }[] | null;
  /** 열어 보는 동안 「내 차례」에 붙들어 둘 세션(열자마자 줄이 사라지지 않게). */
  hold: Hold | null;
}

export function groupItems({ states, cards, routines, hold }: GroupInput) {
  const stateOf = new Map<string, { state: StateKey; order: number; ref: AgentRef }>();
  for (const [state, refs] of Object.entries(states.byState) as [StateKey, readonly AgentRef[]][]) {
    refs.forEach((ref, order) => stateOf.set(ref.id, { state, order, ref }));
  }
  const covered = new Set<string>();

  /** 하위 세션을 끝까지 훑어 내 차례인 것과 돌고 있는지를 모은다. */
  const descend = (id: string) => {
    const needy: AgentRef[] = [];
    let working = false;
    const seen = new Set([id]);
    const queue = [...(states.children.get(id) ?? [])];
    for (let ref = queue.shift(); ref; ref = queue.shift()) {
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      const state = stateOf.get(ref.id)?.state;
      if (state && TURN_STATES.includes(state)) needy.push(ref);
      if (state === "run" || state === "wait") working = true;
      queue.push(...(states.children.get(ref.id) ?? []));
    }
    needy.sort((a, b) => rankOf(a.id) - rankOf(b.id) || stateOf.get(a.id)!.order - stateOf.get(b.id)!.order);
    return { needy, working };
  };
  const rankOf = (id: string) => {
    const at = TURN_STATES.indexOf(stateOf.get(id)?.state ?? "idle");
    return at < 0 ? NOT_TURN : at;
  };

  const groups: Record<LiveGroup, SidebarItem[]> = { turn: [], run: [], review: [], rest: [] };
  const drawers: Record<string, BoardCard[]> = {};

  const place = (item: Omit<SidebarItem, "rank" | "needy" | "order">, id: string | null, ownRank: number, order: number, column: string | null) => {
    const { needy, working } = id ? descend(id) : { needy: [], working: false };
    const own = id ? stateOf.get(id)?.state : undefined;
    let rank = Math.min(ownRank, ...needy.map((r) => rankOf(r.id)));
    const busy = working || own === "run" || own === "wait";
    const held = rank === NOT_TURN && !busy && hold !== null && hold.id === id;
    if (held) rank = hold.rank;
    if (id) covered.add(id);
    needy.forEach((r) => covered.add(r.id));
    const group: LiveGroup = rank < NOT_TURN ? "turn" : busy ? "run" : column === "review" ? "review" : "rest";
    // 내 차례는 자기 상태가 급하지 않으면(하위 때문에 올라왔으면) 그 하위의 최근 활동 순서를 따른다.
    // 붙들어 둔 줄은 원래 자리(빠진 만큼 당겨진 뒤 줄보다 앞)에 둔다.
    const by = held ? hold.order - 0.5 : rank < NOT_TURN && ownRank !== rank ? (stateOf.get(needy[0]?.id ?? "")?.order ?? order) : order;
    groups[group].push({ ...item, rank, needy, order: by });
  };

  cards.forEach((card, index) => {
    const live = card.sessionId ? stateOf.get(card.sessionId) : undefined;
    // 한 세션에 카드가 여럿이면 앞 카드 한 줄만 보인다.
    if (live && covered.has(live.ref.id)) return;
    const closed = card.column === "done" || card.column === DELETED_COLUMN;
    const waitsForMe = live ? rankOf(live.ref.id) < NOT_TURN : false;
    if ((closed && !waitsForMe) || (!live && (card.column === "todo" || card.column === "backlog"))) {
      (drawers[card.column] ??= []).push(card);
      return;
    }
    // 돌아가는 중·검토는 보드 순서를 지켜 활동마다 줄이 뛰지 않게 하고, 나머지는 최근 활동 순으로 둔다.
    const own = live ? rankOf(live.ref.id) : NOT_TURN;
    const stable = own === NOT_TURN && (card.column === "review" || (live && live.state !== "idle"));
    const order = stable ? index : live ? live.order : 10_000 + index;
    place({ key: card.id, card, ref: live?.ref ?? null }, live?.ref.id ?? null, own, order, card.column);
  });

  for (const entry of routines ?? []) {
    // 사용자가 말을 걸어 작업 세션이 된 실행은 카드나 아래 보드 밖 세션으로 보인다.
    if (stateOf.has(entry.run.id) && !states.routines.has(entry.run.id)) continue;
    const own = entry.run.requiresAttention ? TURN_STATES.indexOf("check") : NOT_TURN;
    const rank = Math.min(own, rankOf(entry.run.id));
    const { needy } = descend(entry.run.id);
    covered.add(entry.run.id);
    if (rank === NOT_TURN && !needy.length && hold?.id !== entry.run.id) continue;
    // 루틴은 같은 상태 안에서 맨 뒤에 둔다.
    place({ key: `routine:${entry.run.id}`, routine: entry, ref: stateOf.get(entry.run.id)?.ref ?? null }, entry.run.id, rank, 10_000, null);
  }

  for (const ref of states.top) {
    if (covered.has(ref.id) || states.routines.has(ref.id) || states.closed.has(ref.id)) continue;
    const live = stateOf.get(ref.id);
    if (live) place({ key: ref.key, ref }, ref.id, rankOf(ref.id), rankOf(ref.id) < NOT_TURN || live.state === "idle" ? live.order : 10_000, null);
  }
  // 상위 줄이 없는 세션(상위가 보관됐거나 목록 밖)도 내 차례면 빠뜨리지 않는다.
  for (const state of TURN_STATES) {
    for (const ref of states.byState[state]) {
      if (covered.has(ref.id) || (states.routines.has(ref.id) && (!routines || state === "check"))) continue;
      place({ key: ref.key, ref }, ref.id, rankOf(ref.id), stateOf.get(ref.id)?.order ?? 0, null);
    }
  }

  groups.turn.sort((a, b) => a.rank - b.rank || a.order - b.order);
  for (const key of ["run", "review", "rest"] as const) groups[key].sort((a, b) => a.order - b.order);
  return { groups, drawers };
}
