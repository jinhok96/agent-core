import { type AgentRef } from "@getpaseo/plugin/client";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useAgents } from "./core/hosts";
import { isWorking } from "../shared/contracts";

/*
 * 세션 색인. 세션 목록 화면(작업 사이드바·작업 보드)은 행마다 「이 id 의 세션」·「이 세션의 하위 세션」을 찾는데,
 * 행마다 useAgents 를 쓰면 세션 하나가 바뀔 때마다 행 수 × 세션 수만큼 훑는다(세션 600·행 200 이면 데스크톱에서도 한 번에 4ms,
 * 휴대폰은 몇 배). 화면 맨 위에서 한 번만 훑어 색인을 만들고, 행은 자기 몫만 구독한다(바뀐 행만 다시 그린다).
 * AgentIndexProvider 밖에서는 각 훅이 예전처럼 직접 훑는다(행이 적은 화면).
 */

const NO_REFS: readonly AgentRef[] = Object.freeze([]);

type Groups = ReadonlyMap<string, readonly AgentRef[]>;

class AgentIndexStore {
  private groups: Groups = new Map();
  private listeners = new Set<() => void>();
  ready = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get(key: string): readonly AgentRef[] {
    return this.groups.get(key) ?? NO_REFS;
  }

  /** 첫 렌더에서는 알리지 않고 채운다(행이 아직 구독 전이라 그대로 읽는다). */
  fill(groups: Groups) {
    this.groups = groups;
    this.ready = true;
  }

  set(groups: Groups) {
    if (groups === this.groups) return;
    this.groups = groups;
    for (const listener of this.listeners) listener();
  }
}

const AgentIndexContext = createContext<AgentIndexStore | null>(null);

/** 색인 열쇠. 같은 세션이 여러 묶음에 든다. */
const idKey = (id: string) => `id:${id}`;
/** 숨은 도우미(background)가 아닌 하위 세션. 만든 순(활동마다 줄이 뛰지 않게). */
const childrenKey = (parentId: string) => `kids:${parentId}`;
/** 돌고 있거나 서브에이전트를 기다리는 하위 세션(도우미 포함). 카드 상태에서 백그라운드 작업으로 센다. */
const runningKey = (parentId: string) => `run:${parentId}`;
/** 워크스페이스의 메인 세션(숨은 도우미 제외). */
const mainKey = (workspaceId: string) => `main:${workspaceId}`;
/** 닫힌(closed) 세션. 보관 목록을 못 받았을 때 보관으로 친다(useIsUnarchived 와 같은 규칙). */
const CLOSED_KEY = "closed";

export function AgentIndexProvider({ children }: { children: ReactNode }) {
  // 한 번 훑어 묶는다. 묶음 구성이 그대로면 SDK 가 같은 배열을 돌려주므로 상태만 바뀐 세션은 행을 다시 그리지 않는다.
  const groups = useAgents({
    orderBy: ["createdAt", "asc"],
    groupBy: (a) => {
      const keys = [idKey(a.id)];
      if (a.parentAgentId) {
        if (!a.background) keys.push(childrenKey(a.parentAgentId));
        if (isWorking(a)) keys.push(runningKey(a.parentAgentId));
      } else if (!a.background) keys.push(mainKey(a.workspaceId));
      if (a.status === "closed") keys.push(CLOSED_KEY);
      return keys;
    },
  });
  const map = useMemo(() => new Map(groups.map((g) => [g.key, g.items])), [groups]);
  const store = useMemo(() => new AgentIndexStore(), []);
  if (!store.ready) store.fill(map);
  useLayoutEffect(() => store.set(map), [store, map]);
  return <AgentIndexContext.Provider value={store}>{children}</AgentIndexContext.Provider>;
}

/** 색인 안이면 색인, 밖이면 null. 화면에서 Provider 유무는 바뀌지 않으므로 이것으로 훅 경로를 고른다. */
export function useAgentIndex() {
  return useContext(AgentIndexContext);
}

function useGroup(store: AgentIndexStore, key: string) {
  return useSyncExternalStore(store.subscribe, () => store.get(key));
}

// biome-ignore-start lint/correctness/useHookAtTopLevel: 색인 유무는 마운트된 동안 바뀌지 않아 훅 순서가 늘 같다.
/** id 로 세션 ref 를 찾는다. 색인 밖이면 직접 훑는다. */
export function useAgentRefById(agentId: string | null | undefined): AgentRef | null {
  const store = useAgentIndex();
  // 색인 유무는 마운트된 동안 바뀌지 않으므로 두 경로 중 하나만 늘 불린다.
  if (store) return useGroup(store, idKey(agentId ?? ""))[0] ?? null;
  return useAgents({ where: (a) => Boolean(agentId) && a.id === agentId })[0] ?? null;
}

/** 그 워크스페이스에 메인 세션이 있는지 이벤트에서 알아본다. */
export function useHasMainSession(): (workspaceId: string) => boolean {
  const store = useAgentIndex();
  return (workspaceId) => (store?.get(mainKey(workspaceId)).length ?? 0) > 0;
}

/** 돌고 있는 하위 세션 수. */
export function useRunningChildCount(agentId: string | null | undefined): number {
  const store = useAgentIndex();
  if (store) return useGroup(store, runningKey(agentId ?? "")).length;
  return useAgents({ where: (a) => Boolean(agentId) && a.parentAgentId === agentId && isWorking(a) }).length;
}

/**
 * 보관 안 된 하위 세션(도우미 제외), 만든 순. isUnarchived 는 useIsUnarchived 의 값이다.
 * 색인에는 상태가 없으므로 닫힌 세션은 따로 묶은 것으로 알아본다.
 */
export function useChildRefs(
  agentId: string | null | undefined,
  isUnarchived: (agent: { id: string; status: string }) => boolean,
): readonly AgentRef[] {
  const store = useAgentIndex();
  if (store) {
    // 닫힌 세션 묶음은 다른 세션이 바뀌어도 새로 만들어진다. 걸러 낸 결과가 같으면 같은 배열을 돌려줘 줄을 다시 그리지 않는다.
    const last = useRef(NO_REFS);
    return useSyncExternalStore(store.subscribe, () => {
      const kids = store.get(childrenKey(agentId ?? ""));
      const closed = kids.length ? store.get(CLOSED_KEY) : NO_REFS;
      const next = kids.filter((r) => isUnarchived({ id: r.id, status: closed.includes(r) ? "closed" : "idle" }));
      if (next.length !== last.current.length || next.some((r, i) => r !== last.current[i])) last.current = next;
      return last.current;
    });
  }
  return useAgents({
    where: (a) => !a.background && a.parentAgentId !== null && a.parentAgentId === agentId && isUnarchived(a),
    orderBy: ["createdAt", "asc"],
  });
}
// biome-ignore-end lint/correctness/useHookAtTopLevel: 위와 같다.
