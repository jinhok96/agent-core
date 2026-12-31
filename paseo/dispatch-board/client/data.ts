import { useRpc, type PluginClientContext } from "@getpaseo/plugin/client";
import { useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useAgents, useTerminals } from "./core/hosts";
import {
  fileChanges,
  getPrStatus,
  listArchivedIds,
  listDevServers,
  listPlans,
  prUrlsOf,
  type Board,
  type DevServer,
  type FileChangeKind,
  type PrInfo,
  type Plan,
  type PlanRow,
} from "../shared/contracts";
import { listActivity, type Activity, type Subagent } from "../shared/activity";
import { pendingRequestsOf, type PendingRequest } from "../shared/ask-dock";
import { pathWithin } from "../shared/paths";

type ChangeKind = FileChangeKind | "all";
const fileChangeListeners = new Set<(kind: ChangeKind, keys?: string[]) => void>();

/** 닫힌 구독을 다시 걸기까지의 대기(실패가 이어지면 두 배씩, 최대 30초). */
const RESUBSCRIBE_MIN_MS = 1_000;
const RESUBSCRIBE_MAX_MS = 30_000;

/**
 * 플러그인 구독을 풀 때까지 유지한다. Paseo 는 재연결 때만 다시 구독하고, 데몬이 구독을 닫으면(plugin.rpc.closed·에러)
 * 다시 걸지 않는다. 그대로 두면 리로드 전까지 이벤트가 끊기므로 닫히면 잠시 뒤 다시 건다. 돌려주는 함수로 푼다.
 */
export function subscribeKept(
  subscribe: (onClosed: (closed: { error?: Error }) => void) => () => void,
  name: string,
) {
  let stopped = false;
  let delay = RESUBSCRIBE_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let release = () => {};
  const retry = (openedAt: number) => {
    // 한동안 잘 돌던 구독이 닫혔으면 처음 대기부터 다시 센다.
    if (Date.now() - openedAt > RESUBSCRIBE_MAX_MS) delay = RESUBSCRIBE_MIN_MS;
    timer = setTimeout(open, delay);
    delay = Math.min(delay * 2, RESUBSCRIBE_MAX_MS);
  };
  const open = () => {
    if (stopped) return;
    const openedAt = Date.now();
    try {
      release = subscribe(({ error }) => {
        if (stopped) return;
        console.warn(`[dispatch-board] ${name} 구독이 닫혀 다시 겁니다`, error?.message ?? "");
        retry(openedAt);
      });
    } catch (error) {
      // 구독 걸기가 바로 던져도(연결 끊김 등) 재시도를 잃지 않는다.
      console.warn(`[dispatch-board] ${name} 구독을 걸지 못해 다시 겁니다`, error instanceof Error ? error.message : error);
      retry(openedAt);
    }
  };
  open();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    release();
  };
}

/**
 * 서버의 변경 푸시를 기기마다 한 번만 구독한다(닫히면 subscribeKept 가 다시 건다). 돌려주는 함수로 푼다.
 * 구독이 (다시) 시작될 때 서버가 all 을 보내 놓친 변경을 모두 다시 읽으므로, 푸시로 갱신하는 쿼리는 폴링하지 않는다.
 */
export function startFileChanges(client: PluginClientContext) {
  return subscribeKept(
    (onClosed) =>
      client.subscribe(
        fileChanges,
        {},
        ({ kind: pushed, keys }) => {
          const kind = pushed as ChangeKind;
          pushes.set(kind, pushesOf(kind) + 1);
          // 한 리스너(예: 알림음의 AudioContext)가 던져도 뒤쪽 리스너가 이 푸시를 놓치지 않게 한다.
          for (const listener of fileChangeListeners) {
            try {
              listener(kind, keys);
            } catch (error) {
              console.warn("[dispatch-board] 파일 변경 리스너 오류", error instanceof Error ? error.message : error);
            }
          }
        },
        { onClosed },
      ),
    "변경 푸시",
  );
}

/** React 밖(헤더 버튼 등)에서 변경 푸시를 받는다. 돌려주는 함수로 푼다. */
export function onFileChanges(listener: (kind: ChangeKind, keys?: string[]) => void) {
  fileChangeListeners.add(listener);
  return () => {
    fileChangeListeners.delete(listener);
  };
}

/** 화면이 쓰는 (kind, queryKey) 마다 리스너 하나. users 가 0 이 되면 뗀다. */
const watchedQueries = new WeakMap<QueryClient, Map<string, { users: number; stop(): void }>>();

/** 변경 푸시(kind 또는 all)를 받으면 그 쿼리를 다시 읽는다. 같은 쿼리를 쓰는 컴포넌트가 몇이든 푸시 하나에 한 번만 한다. */
function watchQuery(client: QueryClient, kind: ChangeKind, queryKey: readonly unknown[]) {
  const watched = watchedQueries.get(client) ?? new Map<string, { users: number; stop(): void }>();
  watchedQueries.set(client, watched);
  const id = JSON.stringify([kind, queryKey]);
  const entry = watched.get(id) ?? {
    users: 0,
    stop: onFileChanges((changed, keys) => {
      if (changed !== kind && changed !== "all") return;
      // 진행 중인 조회는 끊지 않고 이어 써서 한 번만 읽는다. 바뀐 대상이 오면 그 대상 쿼리(queryKey + key)만 다시 읽는다.
      if (changed === kind && keys) for (const key of keys) void client.invalidateQueries({ queryKey: [...queryKey, key] }, { cancelRefetch: false });
      else void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
    }),
  };
  entry.users++;
  watched.set(id, entry);
  return () => {
    if (--entry.users > 0) return;
    entry.stop();
    watched.delete(id);
  };
}

/** 화면이 떠 있는 동안 변경 푸시로 그 쿼리를 다시 읽는다. queryKey 는 렌더마다 같은 배열이어야 한다. */
export function useFileChanges(kind: ChangeKind, queryKey: readonly unknown[]) {
  const queryClient = useQueryClient();
  useEffect(() => watchQuery(queryClient, kind, queryKey), [kind, queryClient, queryKey]);
}

/** 종류마다 변경 푸시를 받은 횟수. 쓰는 화면이 하나도 없는 동안에도 센다. */
const pushes = new Map<ChangeKind, number>();
const pushesOf = (kind: ChangeKind) => pushes.get(kind) ?? 0;
/** 쿼리마다 마지막으로 성공한 조회를 시작할 때 받은 푸시 수(그 종류 + all). */
const readAt = new Map<string, number>();

/**
 * 변경 푸시로만 갱신하는 쿼리. 줄이 다른 묶음으로 옮겨 가 화면이 새로 붙을 때마다 다시 읽지 않고, 마지막으로 읽은 뒤
 * 푸시가 온 적이 있을 때만 다시 읽는다.
 */
export function usePushedQuery<T>(kind: ChangeKind, queryKey: readonly [string], read: () => Promise<T>) {
  useFileChanges(kind, queryKey);
  const client = useQueryClient();
  const [id] = queryKey;
  const count = () => pushesOf(kind) + pushesOf("all");
  return useQuery({
    queryKey,
    queryFn: async () => {
      const at = count();
      const data = await read();
      readAt.set(id, at);
      // 읽는 중에 온 푸시는 진행 중인 조회를 이어 쓰므로(useFileChanges) 그 변경이 빠졌을 수 있다. 이 조회가 끝난 뒤 한 번 더 읽는다.
      if (at !== count()) setTimeout(() => void client.invalidateQueries({ queryKey }, { cancelRefetch: false }), 0);
      return data;
    },
    staleTime: () => (readAt.get(id) === count() ? Infinity : 0),
    // 조회에 실패하면 다음 푸시를 기다리지 않고 10초마다 다시 읽는다.
    refetchInterval: (query) => (query.state.status === "error" ? 10_000 : false),
  });
}

export function useBoardQuery<T>(queryKey: readonly unknown[], queryFn: () => Promise<T>) {
  useFileChanges("board", queryKey);
  return useQuery({ queryKey, queryFn });
}

const PLANS_KEY = ["plans"] as const;

export function usePlans() {
  const list = useRpc(listPlans);
  return usePushedQuery("plans", PLANS_KEY, () => list({}));
}

const PR_KEY = ["pr"];

/** 서버가 PR 상태를 캐시하므로 줄마다 따로 불러도 gh 호출은 늘지 않는다. 서버가 열린 PR 을 점검해 바뀌면 푸시(prs)로 다시 읽는다. */
export function usePr(url: string | null | undefined) {
  const status = useRpc(getPrStatus);
  useFileChanges("prs", PR_KEY);
  return useQuery({
    queryKey: ["pr", url],
    queryFn: async () => (await status({ urls: [url as string] })).items[url as string] ?? null,
    enabled: Boolean(url),
  });
}

/** 여러 PR 상태(라벨 순서대로). 아직 못 읽은 PR 은 빠진다. usePr 와 캐시를 같이 쓴다. */
export function usePrs(urls: readonly string[] | null | undefined): PrInfo[] {
  const status = useRpc(getPrStatus);
  useFileChanges("prs", PR_KEY);
  const results = useQueries({
    queries: (urls ?? []).map((url) => ({
      queryKey: ["pr", url],
      queryFn: async () => (await status({ urls: [url] })).items[url] ?? null,
    })),
  });
  return results.flatMap((r) => (r.data ? [r.data] : []));
}

const NO_IDS: readonly string[] = [];
const idSets = new WeakMap<readonly string[], ReadonlySet<string>>();

/** 목록 하나에 Set 하나. 줄·카드마다 만들지 않는다. */
function idSetOf(ids: readonly string[]): ReadonlySet<string> {
  const set = idSets.get(ids) ?? new Set(ids);
  idSets.set(ids, set);
  return set;
}

/** 보관된 세션 id. 보관된 세션은 화면 세션 정보에서 idle 로 남아 살아 있는 것처럼 보이므로 이것으로 거른다. */
export function useArchivedIds(): ReadonlySet<string> {
  return idSetOf(useArchivedQuery().data?.ids ?? NO_IDS);
}

const ARCHIVED_KEY = ["archived-ids"] as const;

/** 보관하면 서버 푸시(sessions)로 다시 읽는다. */
function useArchivedQuery() {
  const list = useRpc(listArchivedIds);
  const client = useQueryClient();
  // 가진 목록의 hash 를 보내 바뀌지 않았으면 그 목록(같은 객체)을 그대로 쓴다(다시 받지도, 화면을 다시 그리지도 않는다).
  const read = async () => {
    const prev = client.getQueryData<{ ids: string[]; hash: string }>(ARCHIVED_KEY);
    const next = await list({ hash: prev?.hash || undefined });
    return next.unchanged && prev ? prev : { ids: next.ids, hash: next.hash };
  };
  return usePushedQuery("sessions", ARCHIVED_KEY, read);
}

/** 보관·보관 해제를 서버 응답 전에 보관 목록에 반영한다. 실제 목록은 서버 푸시가 다시 읽어 맞춘다. */
export function markArchived(client: QueryClient, agentId: string, archived: boolean) {
  client.setQueryData<{ ids: string[]; hash: string }>(ARCHIVED_KEY, (old) => {
    if (!old) return old;
    const ids = old.ids.filter((id) => id !== agentId);
    // 손으로 고친 목록은 서버 목록과 다를 수 있어 hash 를 비운다(다음 조회는 목록 전체를 받는다).
    return { ids: archived ? [...ids, agentId] : ids, hash: "" };
  });
}

/**
 * 보관 안 된 세션인지 가르는 함수. Paseo 를 다시 켜면 보관 안 한 세션도 다시 열기 전까지 closed 라 status 로는 못 가르고,
 * 워크스페이스째 보관된 세션은 화면 세션 정보로는 알 수 없어 서버의 보관 목록(listArchivedIds)으로만 가른다.
 * 목록을 받기 전에는 모두 보관된 것으로 쳐서, 보관된 세션이 잠깐 보였다 사라지지 않게 한다(받으면 바로 나타난다).
 */
export function useIsUnarchived(): (agent: { id: string; status: string }) => boolean {
  const query = useArchivedQuery();
  const ids = query.data?.ids;
  const failed = query.isError;
  return useMemo(() => {
    // 목록을 못 받으면(조회 실패) 세션 줄이 다음 푸시까지 모두 숨지 않게 closed 만 보관으로 친다.
    if (!ids) return failed ? (agent: { status: string }) => agent.status !== "closed" : () => false;
    const archived = idSetOf(ids);
    return (agent: { id: string }) => !archived.has(agent.id);
  }, [ids, failed]);
}

export const DEV_SERVERS_KEY = ["dev-servers"];

/**
 * 작업 폴더에서 떠 있는 dev 서버. 포트가 열리고 닫히는 것은 알림이 없어, 서버를 띄우거나 끄는 계기
 * (세션 턴 시작·끝 같은 세션 변경, 터미널이 생기거나 없어짐, 앱으로 돌아옴)에 다시 읽는다.
 */
export function useDevServers() {
  const list = useRpc(listDevServers);
  useFileChanges("sessions", DEV_SERVERS_KEY);
  // 터미널이 생기거나 없어지거나 제목(셸이 도는 명령으로 바꾸기도 한다)이 바뀌면 다시 읽는다.
  const terminals = useTerminals({ groupBy: (t) => t.title })
    .map((g) => `${g.key}:${g.items.length}`)
    .join("|");
  const queryClient = useQueryClient();
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: DEV_SERVERS_KEY }, { cancelRefetch: false });
  }, [terminals, queryClient]);
  return useQuery({ queryKey: DEV_SERVERS_KEY, queryFn: () => list({}) });
}

export function serversIn(servers: readonly DevServer[] | undefined, directory: string | null | undefined) {
  if (!servers || !directory) return [];
  return servers.filter((s) => pathWithin(s.cwd, directory) !== null);
}

interface AgentKeys {
  id: string;
  labels: Readonly<Record<string, string>>;
}

/** 표 「세션」 칸에 에이전트 id(앞 7자 이상)가 있거나, 에이전트 `pr` 라벨에 표 PR 이 있으면 같은 일로 본다. */
export function rowMatchesAgent(row: PlanRow, agent: AgentKeys): boolean {
  if (row.prUrl && prUrlsOf(agent.labels.pr).includes(row.prUrl)) return true;
  const tokens = row.session.match(/[0-9a-f]{7,}(?:-[0-9a-f-]+)?/gi) ?? [];
  return tokens.some((t) => agent.id.startsWith(t.toLowerCase()));
}

export function findPlanRow(plans: readonly Plan[] | undefined, agent: AgentKeys) {
  for (const plan of plans ?? []) {
    const row = plan.rows.find((r) => rowMatchesAgent(r, agent));
    if (row) return { plan, row };
  }
  return null;
}



/**
 * 답을 기다리며 멈춘 모든 세션의 대기 요청(agentId → 요청 목록). 전체 세션을 훑으므로 목록 화면에서만 쓰고,
 * 세션 하나는 useAgent 로 읽어 pendingRequestsOf 에 넘긴다.
 */
export function usePending(): ReadonlyMap<string, PendingRequest[]> {
  const isUnarchived = useIsUnarchived();
  // 묶음 이름에 내용을 담아, 요청이 바뀔 때만 다시 그린다.
  const key = useAgents({
    where: (a) => !a.background && pendingRequestsOf(a).length > 0 && isUnarchived(a),
    groupBy: (a) => JSON.stringify([a.id, pendingRequestsOf(a)]),
  })
    .map((g) => g.key)
    .join(",");
  return useMemo(() => new Map(JSON.parse(`[${key}]`) as [string, PendingRequest[]][]), [key]);
}

/*
 * 도는 세션이 지금 하는 일. 세션 줄마다 읽는 값이라, 줄마다 쿼리 관찰자를 두면 세션 상태가 바뀔 때마다 줄 수만큼 돈다.
 * 한 벌만 두고 자기 세션 것이 바뀐 줄만 다시 그린다.
 */
let activities: Record<string, Activity> = {};
const NO_SUBAGENTS: readonly Subagent[] = [];
let subagents: Record<string, readonly Subagent[]> = {};
let loadActivities: (() => void) | null = null;
const activityListeners = new Set<() => void>();
const subscribeActivity = (listener: () => void) => {
  if (activityListeners.size === 0) loadActivities?.();
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
};

/** 보는 줄이 있을 때만, 서버가 푸시(activity)할 때마다 전부 한 번에 읽는다. */
export function startActivity(client: PluginClientContext) {
  let reading = false;
  let again = false;
  const read = async (): Promise<void> => {
    if (reading) return void (again = true);
    reading = true;
    again = false;
    try {
      const { items, subagents: running } = await client.rpc(listActivity, {});
      const same = (id: string) => activities[id]?.text === items[id]?.text && activities[id]?.since === items[id]?.since;
      const ids = [...new Set([...Object.keys(activities), ...Object.keys(items)])];
      const sameRunning = (id: string) => JSON.stringify(subagents[id]) === JSON.stringify(running[id]);
      const parents = [...new Set([...Object.keys(subagents), ...Object.keys(running)])];
      if (!ids.every(same) || !parents.every(sameRunning)) {
        subagents = Object.fromEntries(Object.entries(running).map(([id, list]) => [id, sameRunning(id) ? subagents[id]! : list]));
        activities = Object.fromEntries(Object.entries(items).map(([id, item]) => [id, same(id) ? activities[id]! : item]));
        for (const listener of activityListeners) listener();
      }
    } catch (error) {
      // 다음 푸시(연결되면 all)에 다시 읽는다.
      console.warn("[dispatch-board] 지금 하는 일을 읽지 못함", error instanceof Error ? error.message : error);
    }
    reading = false;
    if (again) await read();
  };
  loadActivities = () => void read();
  const stop = onFileChanges((kind) => {
    if ((kind === "activity" || kind === "all") && activityListeners.size > 0) void read();
  });
  return () => {
    loadActivities = null;
    stop();
  };
}

/** 도는 세션이 지금 하는 일과 턴이 시작된 때. 돌지 않으면 null. */
export function useActivity(agentId: string | null | undefined): Activity | null {
  return useSyncExternalStore(subscribeActivity, () => (agentId ? (activities[agentId] ?? null) : null));
}

/** 세션이 Agent 도구로 띄워 지금 도는 서브에이전트. */
export function useSubagents(agentId: string | null | undefined): readonly Subagent[] {
  return useSyncExternalStore(subscribeActivity, () => (agentId ? (subagents[agentId] ?? NO_SUBAGENTS) : NO_SUBAGENTS));
}

/** 서버가 돌려준 보드를 가벼운 보드와 전체 보드(작업 보드 화면) 캐시에 함께 넣는다. */
export function putBoard(client: QueryClient, board: Board) {
  client.setQueryData(["board"], board);
  client.setQueryData(["board", "full"], board);
}
