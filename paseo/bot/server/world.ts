import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { BotState, News, Waiting } from "../shared/contracts";
import type { Routine } from "./greet";

export type PaseoApi = PluginServerContext["paseo"];

interface AgentLike {
  id: string;
  title?: string | null;
  status?: string;
  createdAt?: string;
  archivedAt?: string | null;
  background?: boolean;
  internal?: boolean;
  workspaceId?: string | null;
  parentAgentId?: string | null;
  labels?: Record<string, string> | null;
  metadata?: Record<string, unknown> | null;
  requiresAttention?: boolean;
  attentionReason?: string | null;
  attentionTimestamp?: string | null;
  pendingPermissions?: unknown[] | null;
}
interface WorkspaceLike {
  id: string;
  title?: string | null;
  name?: string | null;
  archivingAt?: string | null;
  githubRuntime?: { pullRequest?: { url?: string; isMerged?: boolean; title?: string } | null } | null;
}

/** dispatch-board 가 루틴 세션에 적는 결과 판정(그 플러그인의 ROUTINE_RESULT_KEY). 없으면 판정 없이 센다. */
const ROUTINE_RESULT = "dispatch-board.routine-result";
/** 소식은 이만큼만 기억한다(「돌아왔을 때」가 되짚는 길이). */
const NEWS_MS = 24 * 60 * 60_000;
/** 스트리밍 중 잇달아 오는 업데이트를 묶는 시간. */
const SETTLE_MS = 300;
/** 사용량은 턴이 끝날 때 다시 읽되 이보다 자주 읽지 않는다. */
const USAGE_MS = 5 * 60_000;
const RETRY_MS = 30_000;
const PAGE = 200;

const isRoutine = (a: AgentLike) => Boolean(a.labels?.["paseo.schedule-id"]);
/** 사용자가 챙기는 세션. 하위 세션은 상위 세션이 대신 말한다. */
const isMine = (a: AgentLike) => !a.background && !a.internal && !a.archivedAt && !a.parentAgentId && !a.labels?.["paseo.parent-agent-id"];
const resultOf = (a: AgentLike) => {
  const value = a.metadata?.[ROUTINE_RESULT] as { kind?: Routine["kind"]; line?: string } | undefined;
  return { kind: value?.kind ?? null, line: value?.line ?? "" };
};
const isStuck = (a: AgentLike) => a.status === "error" || (isRoutine(a) && resultOf(a).kind === "stuck");
const nameOf = (a: AgentLike) => a.title?.trim() || "이름 없는 세션";

export type World = Pick<BotState, "running" | "waiting" | "usage">;

/** 세션과 워크스페이스의 업데이트를 구독해, 지금 상태와 방금 일어난 일(끝남·실패·머지)을 알린다. */
export function watchWorld(paseo: PaseoApi, onChange: () => void, onNews: (news: News) => void) {
  const agents = new Map<string, AgentLike>();
  const spaces = new Map<string, WorkspaceLike>();
  /** 답을 기다리기 시작한 때. 데몬이 시각을 주지 않으면 처음 본 때를 쓴다. */
  const since = new Map<string, number>();
  let news: News[] = [];
  let usage: World["usage"] = null;
  let usageAt = 0;
  let stopped = false;
  let settle: ReturnType<typeof setTimeout> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let release = () => {};
  let loaded = () => {};
  /** 처음 목록을 다 읽었거나 읽지 못했다. 그 전에 말하면 「아무 일도 없다」고 잘못 말한다. */
  const ready = new Promise<void>((resolve) => (loaded = resolve));

  const changed = () => {
    if (!settle && !stopped)
      settle = setTimeout(() => {
        settle = null;
        onChange();
      }, SETTLE_MS);
  };
  const tell = (item: Omit<News, "at">) => {
    const at = Date.now();
    news = [...news.filter((n) => n.at > at - NEWS_MS), { ...item, at }];
    onNews({ ...item, at });
  };
  // 워크스페이스째 보관하면 세션의 archivedAt 은 비어 있으므로 살아 있는 워크스페이스에 든 것만 본다.
  const live = () => [...agents.values()].filter((a) => isMine(a) && (!a.workspaceId || (spaces.has(a.workspaceId) && !spaces.get(a.workspaceId)?.archivingAt)));

  const readUsage = async () => {
    if (Date.now() - usageAt < USAGE_MS) return;
    usageAt = Date.now();
    const { reports } = await paseo.usage.list();
    const windows = reports.flatMap(({ report }) => (report.status === "available" ? report.windows : [])) as { usedPct?: number | null; resetsAt?: string | null }[];
    const worst = windows.filter((w) => typeof w.usedPct === "number").sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
    usage = worst ? { pct: Math.round(worst.usedPct ?? 0), resetsAt: worst.resetsAt ?? null } : null;
    changed();
  };
  const usageSoon = () => void readUsage().catch((error) => console.error("[bot] 사용량 읽기 실패", error instanceof Error ? error.message : error));

  const seeAgent = (agent: AgentLike, quiet: boolean) => {
    const before = agents.get(agent.id);
    agents.set(agent.id, agent);
    if (!agent.pendingPermissions?.length) since.delete(agent.id);
    else if (!since.has(agent.id)) since.set(agent.id, (agent.attentionReason === "permission" && Date.parse(agent.attentionTimestamp ?? "")) || Date.now());
    if (!quiet && before && isMine(agent)) {
      const ended = before.status === "running" && agent.status !== "running";
      if (ended) usageSoon();
      const item = { title: nameOf(agent), agentId: agent.id, routine: isRoutine(agent) };
      if (isStuck(agent) && !isStuck(before)) tell({ ...item, kind: "fail" });
      // 루틴은 끝난 것을 하나하나 말하지 않는다(대부분 볼 것이 없다).
      else if (ended && agent.status === "idle" && !agent.pendingPermissions?.length && !isRoutine(agent)) tell({ ...item, kind: "done" });
    }
    changed();
  };
  const seeSpace = (space: WorkspaceLike, quiet: boolean) => {
    const before = spaces.get(space.id)?.githubRuntime?.pullRequest;
    spaces.set(space.id, space);
    const pr = space.githubRuntime?.pullRequest;
    if (!quiet && pr?.isMerged && before && before.url === pr.url && !before.isMerged)
      tell({ kind: "merge", title: pr.title?.trim() || space.title || space.name || "PR", agentId: live().find((a) => a.workspaceId === space.id)?.id ?? null, routine: false });
    changed();
  };

  const start = async () => {
    const offAgents = paseo.agents.subscribe((update) => {
      if (update.kind === "remove") {
        agents.delete(update.agentId);
        since.delete(update.agentId);
        changed();
      } else if (update.kind === "upsert") seeAgent(update.agent as unknown as AgentLike, false);
    });
    const offSpaces = paseo.workspaces.subscribe((update) => {
      if (update.kind === "remove") {
        spaces.delete(update.id);
        changed();
      } else if (update.kind === "upsert") seeSpace(update.workspace as unknown as WorkspaceLike, false);
    });
    const held: { release(): Promise<unknown> }[] = [];
    release = () => {
      offAgents();
      offSpaces();
      for (const one of held) void one.release().catch(() => {});
    };
    try {
      let cursor: string | undefined;
      do {
        const page = await paseo.workspaces.list({ ...(cursor ? {} : { subscribe: {} }), page: { limit: PAGE, cursor } });
        if (page.subscription) held.push(page.subscription);
        for (const space of page.entries) if (!spaces.has(space.id)) seeSpace(space as unknown as WorkspaceLike, true);
        cursor = page.pageInfo?.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
      do {
        const page = await paseo.agents.list({ ...(cursor ? {} : { subscribe: {} }), page: { limit: PAGE, cursor } });
        if (page.subscription) held.push(page.subscription);
        for (const { agent } of page.entries) if (!agents.has(agent.id)) seeAgent(agent as unknown as AgentLike, true);
        cursor = page.pageInfo?.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
      if (stopped) release();
      else usageSoon();
    } catch (error) {
      release();
      release = () => {};
      console.error("[bot] 세션 구독 실패, 다시 시도", error instanceof Error ? error.message : error);
      if (!stopped) retry = setTimeout(() => void start(), RETRY_MS);
    } finally {
      loaded();
    }
  };
  void start();

  return {
    ready,
    state(): World {
      const mine = live();
      const waiting: Waiting[] = mine
        .filter((a) => a.pendingPermissions?.length)
        .map((a) => ({ agentId: a.id, workspaceId: a.workspaceId ?? null, title: nameOf(a), since: since.get(a.id) ?? Date.now() }))
        .sort((a, b) => a.since - b.since);
      return { running: mine.filter((a) => a.status === "running" && !a.pendingPermissions?.length).length, waiting, usage };
    },
    newsSince: (at: number) => news.filter((n) => n.at >= at),
    /** at 뒤에 돈 루틴. */
    routinesSince: (at: number): Routine[] =>
      live()
        .filter((a) => isRoutine(a) && Date.parse(a.createdAt ?? "") >= at && a.status !== "running")
        .map((a) => ({ agentId: a.id, title: nameOf(a), at: Date.parse(a.createdAt ?? ""), ...(a.status === "error" ? { kind: "stuck" as const, line: resultOf(a).line || "오류로 멈췄어요." } : resultOf(a)) }))
        .sort((a, b) => b.at - a.at),
    stop() {
      stopped = true;
      if (settle) clearTimeout(settle);
      if (retry) clearTimeout(retry);
      release();
    },
  };
}
