import type { PaseoApi } from "./paseo-api";
import { AUTO_RESUME_KEY, SCHEDULED_RESUME_KEY } from "../shared/contracts";
import { KEEP_GOING_KEY } from "../shared/keep-going";
import { noteAllAgents, noteArchived, noteWorkspaceArchiving } from "./sessions";

/*
 * Paseo 의 세션·워크스페이스 업데이트 스트림을 구독해, 화면이 다시 읽을 것(sessions)과 카드 동기화가 필요한 변경(board)을 알린다.
 * 같은 세션의 잦은 업데이트(스트리밍 중 활동 시각 등)는 관련 필드가 바뀔 때만 알린다.
 */
interface AgentLike {
  id: string;
  status?: string;
  archivedAt?: string | null;
  requiresAttention?: boolean;
  pendingPermissions?: { id: string }[] | null;
  lastError?: string | null;
  metadata?: Record<string, unknown> | null;
  labels?: Record<string, string> | null;
  title?: string | null;
  workspaceId?: string | null;
  parentAgentId?: string | null;
}

interface WorkspaceLike {
  id: string;
  /** Paseo 가 워크스페이스 브랜치의 PR 을 추적한 결과. 바뀌면 workspace_update 가 온다. */
  githubRuntime?: { pullRequest?: ({ url: string } & Record<string, unknown>) | null } | null;
  title?: string | null;
  projectDisplayName?: string | null;
  archivingAt?: string | null;
}

export interface LiveChange {
  /** 대기 요청·보관·상태가 바뀜. 화면의 대기 요청·보관 목록·루틴을 다시 읽는다. */
  sessions: boolean;
  /** 카드에 비치는 것(PR 라벨·제목·워크스페이스·보관·삭제)이 바뀜. 카드 동기화를 돌린다. */
  board: boolean;
  /** 상태·에러·metadata(작업 예약·자동 이어하기 예정)가 바뀜. 예약 일정을 다시 계산한다. */
  due: boolean;
}

const isRead = (a: AgentLike) => a.status === "idle" && !a.requiresAttention;
const sessionsKey = (a: AgentLike) =>
  JSON.stringify([a.status, a.archivedAt ?? null, a.requiresAttention ?? false, (a.pendingPermissions ?? []).map((p) => p.id)]);
const boardKey = (a: AgentLike) =>
  JSON.stringify([a.archivedAt ?? null, a.labels?.pr ?? null, a.title ?? null, a.workspaceId ?? null, a.parentAgentId ?? null, a.status === "running"]);
const dueKey = (a: AgentLike) =>
  JSON.stringify([a.status, a.lastError ?? null, a.metadata?.[SCHEDULED_RESUME_KEY] ?? null, a.metadata?.[AUTO_RESUME_KEY] ?? null, a.metadata?.[KEEP_GOING_KEY] ? [a.metadata[KEEP_GOING_KEY], (a.pendingPermissions ?? []).map((p) => p.id)] : null]);
/** Paseo 가 추적하는 PR 의 url 과 상태 요약. 없으면 null. */
const prOf = (w: WorkspaceLike) => {
  const pr = w.githubRuntime?.pullRequest;
  if (!pr?.url) return null;
  const { url, state, isMerged, isDraft, mergeable, checksStatus, reviewDecision, checks } = pr;
  return { url, key: JSON.stringify([state, isMerged, isDraft, mergeable, checksStatus, reviewDecision, checks]) };
};
const workspaceKey = (w: WorkspaceLike) => JSON.stringify([w.title ?? null, w.projectDisplayName ?? null, w.archivingAt ?? null]);

export type PaseoPrEvent = { type: "track" | "untrack" | "changed"; url: string };

/**
 * onPr: Paseo 가 워크스페이스 PR 을 새로 추적하거나(tracked true) 그만두면(false), 또는 그 PR 상태가 바뀌면(changed) 부른다.
 * PR 상태는 Paseo 가 GitHub 에서 읽어 주므로, 그 PR 은 따로 점검하지 않고 이 알림으로 다시 읽는다.
 * onRead: 쉬는 세션에 「확인 필요」 표시가 없으면(사용자가 읽음) 부른다.
 */
export async function watchLive(
  paseo: PaseoApi,
  onChange: (change: LiveChange) => void,
  onPr: (event: PaseoPrEvent) => void,
  onRead: (agentId: string) => void,
): Promise<() => void> {
  const agents = new Map<string, { sessions: string; board: string; due: string }>();
  const workspaces = new Map<string, string>();
  const workspacePrs = new Map<string, { url: string; key: string }>();
  const trackPr = (id: string, pr: { url: string; key: string } | null) => {
    const before = workspacePrs.get(id);
    if (before && before.url !== pr?.url) onPr({ type: "untrack", url: before.url });
    if (!pr) {
      workspacePrs.delete(id);
      return;
    }
    workspacePrs.set(id, pr);
    if (before?.url !== pr.url) onPr({ type: "track", url: pr.url });
    else if (before.key !== pr.key) onPr({ type: "changed", url: pr.url });
  };
  const offAgents = paseo.agents.subscribe((update) => {
    if (update.kind === "remove") {
      noteArchived(update.agentId, null);
      if (agents.delete(update.agentId)) onChange({ sessions: true, board: true, due: true });
      return;
    }
    if (update.kind !== "upsert") return;
    const agent = update.agent as unknown as AgentLike;
    if (isRead(agent)) onRead(agent.id);
    noteArchived(agent.id, Boolean(agent.archivedAt));
    const next = { sessions: sessionsKey(agent), board: boardKey(agent), due: dueKey(agent) };
    const before = agents.get(agent.id);
    agents.set(agent.id, next);
    const change = { sessions: before?.sessions !== next.sessions, board: before?.board !== next.board, due: before?.due !== next.due };
    if (change.sessions || change.board || change.due) onChange(change);
  });
  const offWorkspaces = paseo.workspaces.subscribe((update) => {
    if (update.kind === "remove") {
      trackPr(update.id, null);
      noteWorkspaceArchiving(update.id, false);
      // 기준을 지워 둔다. 같은 값으로 되살아나도 변화로 보고 카드를 다시 맞추게.
      workspaces.delete(update.id);
      // 워크스페이스째 보관하면 목록에서 빠진다. 그 안 세션이 보관 목록(listArchivedIds)에 들어가므로 다시 읽게 한다.
      onChange({ sessions: true, board: true, due: false });
      return;
    }
    if (update.kind !== "upsert") return;
    const workspace = update.workspace as unknown as WorkspaceLike;
    trackPr(workspace.id, prOf(workspace));
    noteWorkspaceArchiving(workspace.id, Boolean(workspace.archivingAt));
    const next = workspaceKey(workspace);
    const before = workspaces.get(workspace.id);
    if (before === next) return;
    workspaces.set(workspace.id, next);
    // 보관을 시작하거나 푼 워크스페이스는 그 안 세션의 보관 여부가 바뀌므로 보관 목록(listArchivedIds)을 다시 읽게 한다.
    const archivingChanged = !before || JSON.parse(before)[2] !== (workspace.archivingAt ?? null);
    onChange({ sessions: archivingChanged, board: true, due: false });
  });
  // 처음 목록으로 기준을 잡고, 데몬이 업데이트를 흘려보내게 구독한다. 실패하면 건 리스너를 풀고 알린다(부른 쪽이 다시 시도한다).
  // 한쪽만 성공했으면 그 구독도 풀어 둔다(다시 시도할 때마다 데몬 쪽 구독이 쌓이지 않게).
  const [agentsResult, workspacesResult] = await Promise.allSettled([
    paseo.agents.list({ subscribe: {}, filter: { includeArchived: true } }),
    paseo.workspaces.list({ subscribe: {} }),
  ]);
  if (agentsResult.status === "rejected" || workspacesResult.status === "rejected") {
    offAgents();
    offWorkspaces();
    if (agentsResult.status === "fulfilled") void agentsResult.value.subscription?.release().catch(() => {});
    if (workspacesResult.status === "fulfilled") void workspacesResult.value.subscription?.release().catch(() => {});
    throw agentsResult.status === "rejected" ? agentsResult.reason : (workspacesResult as PromiseRejectedResult).reason;
  }
  const agentList = agentsResult.value;
  const workspaceList = workspacesResult.value;
  noteAllAgents(agentList.entries); // 구독을 걸기 전에 보관된 세션은 보관 알림이 오지 않는다.
  for (const { agent } of agentList.entries) {
    const a = agent as unknown as AgentLike;
    if (isRead(a)) onRead(a.id);
    agents.set(a.id, { sessions: sessionsKey(a), board: boardKey(a), due: dueKey(a) });
  }
  for (const w of workspaceList.entries) {
    workspaces.set(w.id, workspaceKey(w as unknown as WorkspaceLike));
    trackPr(w.id, prOf(w as unknown as WorkspaceLike));
    noteWorkspaceArchiving(w.id, Boolean((w as unknown as WorkspaceLike).archivingAt));
  }
  return () => {
    offAgents();
    offWorkspaces();
    void agentList.subscription?.release().catch(() => {});
    void workspaceList.subscription?.release().catch(() => {});
    for (const pr of workspacePrs.values()) onPr({ type: "untrack", url: pr.url });
  };
}
