import { openExternalUrl, useAgent, useRpc, useWorkspace, type AgentRef, type PluginClientContext, type PluginScreenProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Platform } from "react-native";
import { autoResumeWhen, isRoutineLabels, listSchedules, progressOf, prUrlsOf, scheduledResumeAt, statusOf } from "../shared/contracts";
import { pendingRequestsOf } from "../shared/ask-dock";
import { keepGoingOf, type KeepGoing } from "../shared/keep-going";
import { serversIn, useArchivedIds, useDevServers } from "./data";
import { moveNewTabToRightSplit } from "./web";
import { agentState, pendingState, repoName, type AgentState } from "./ui";
import { useAgentRefById, useRunningChildCount } from "./agent-index";

export type Navigation = PluginScreenProps["navigation"];

let layoutClient: PluginClientContext | null = null;
/** ab-browser·서브에이전트 탭을 열 때 쓸 클라이언트(워크스페이스 배치)를 받아 둔다. */
export function bindBrowserClient(client: PluginClientContext) {
  layoutClient = client;
  return () => {
    if (layoutClient === client) layoutClient = null;
  };
}

/**
 * 우리 브라우저(ab-browser 플러그인의 「브라우저(ab)」 탭)를 옆 칸에 열고 그 주소로 보낸다. Paseo 내장 브라우저는 쓰지 않는다.
 * 웹·데스크톱 앱에서만 되고, ab-browser 가 없거나 열지 못하면 false.
 */
export function openInAbBrowser(input: { url: string; workspaceId: string; app?: string | null }): boolean {
  if (Platform.OS !== "web" || !layoutClient) return false;
  try {
    layoutClient.workspaceLayout(input.workspaceId).open({ panelId: "ab-browser/browser", params: { url: input.url, app: input.app ?? undefined } }, { placement: { type: "beside" } });
    return true;
  } catch (error) {
    console.warn("[dispatch-board] ab-browser 탭 열기 실패", error instanceof Error ? error.message : error);
    return false;
  }
}

export const SUBAGENT_PANEL = "paseo/subagent";

/** Paseo 의 서브에이전트 대화 탭을 연다. 대화는 Paseo 가 실시간으로 그린다. */
export function openSubagentTab(input: { workspaceId: string; parentAgentId: string; subagentId: string }) {
  const { workspaceId, parentAgentId, subagentId } = input;
  try {
    layoutClient?.workspaceLayout(workspaceId).open({ panelId: SUBAGENT_PANEL, params: { parentAgentId, subagentId } });
  } catch (error) {
    console.warn("[dispatch-board] 서브에이전트 탭 열기 실패", error instanceof Error ? error.message : error);
  }
}

/** 우리 브라우저 탭으로 연다. 그게 안 되면(휴대폰 등) 앱 안 브라우저 탭을 오른쪽 칸에, 그것도 없으면 외부 브라우저로 연다. */
export function openInBrowser(navigation: Navigation, input: { url: string; workspaceId: string; serverId?: string }) {
  if (openInAbBrowser(input)) return;
  if (!navigation?.openBrowser) {
    void openExternalUrl(input.url);
    return;
  }
  navigation.openBrowser(input);
  if (input.serverId) void moveNewTabToRightSplit(input.serverId, input.workspaceId);
}

export interface SessionInfo {
  id: string;
  ref: AgentRef;
  hostId: string;
  workspaceId: string;
  /** 여러 호스트를 보는 화면에서도 찾을 수 있는 워크스페이스 참조. */
  workspaceRef: WorkspaceRef;
  title: string;
  repo: string;
  /** 마지막 활동 시각(ISO). 「3분 전」은 useAgo 로 그린다. */
  lastActivityAt: string;
  state: AgentState;
  /** 답을 기다리는 요청(질문·계획 승인·권한). 없으면 null. */
  pending: { kind: string; title: string } | null;
  /** 세션 `pr` 라벨의 PR 들(여는 순서). */
  prUrls: string[];
  /** 일정(Paseo 예약 작업)이 만든 세션. */
  scheduled: boolean;
  /** 루틴 세션(일정이 만들었고 사용자가 말을 걸지 않은 것). */
  routine: boolean;
  /** 상위 세션이 띄운 하위 세션. 이어 하기(자동·작업 예약)는 상위 세션이 맡아 하위 세션에는 걸지 않는다. */
  child: boolean;
  /** 한도나 연결 끊김으로 멈춘 세션이 스스로 이어 할 때(「13:00」·「연결되면」). 하위 세션이거나 없으면 null. */
  autoResumeWhen: string | null;
  /** 작업 예약으로 다시 이어 할 시각(ISO). 없으면 null. */
  resumeAt: string | null;
  /** 정한 시각까지 멈추지 않고 일하는 세션. */
  keep: KeepGoing | null;
  /** 세션이 워크스페이스 metadata 에 남긴 진행 상태 한 줄. 없으면 null. */
  progress: string | null;
}

export const ROUTINES_UNREAD_KEY = ["routines-unread"];

/** 살아 있는 루틴 실행과 그 이름. 새로 읽을 때는 사이드바가 알린다. */
export function useRoutineRuns(enabled: boolean) {
  const list = useRpc(listSchedules);
  const query = useQuery({ queryKey: ROUTINES_UNREAD_KEY, queryFn: () => list({ runs: 20, liveOnly: true }), enabled });
  const runs = useMemo(() => query.data?.schedules.flatMap((s) => s.runs.filter((r) => !r.archived).map((run) => ({ run, name: `${s.name} 실행` }))) ?? null, [query.data]);
  return { runs, query };
}

/** 보일 제목. 루틴 세션은 제목이 프롬프트 첫머리라 루틴 이름을 쓴다. */
export function useSessionTitle(session: SessionInfo | null): string {
  const { runs } = useRoutineRuns(Boolean(session?.routine));
  return (session?.routine && runs?.find((r) => r.run.id === session.id)?.name) || session?.title || "";
}

/** 에이전트 id 하나의 실시간 상태. 보관·삭제된 세션이면 null. */
export function useSession(agentId: string | null | undefined): SessionInfo | null {
  // 사이드바 뷰처럼 여러 호스트를 보는 화면에서는 id 문자열로 찾으면 못 찾는다. 목록에서 ref 를 얻어 읽는다.
  // 세션 목록 화면은 AgentIndexProvider 의 색인으로 찾는다(행마다 전체 세션을 훑지 않게).
  const ref = useAgentRefById(agentId);
  const agent = useAgent(ref ?? "", (a) => ({
    id: a.id,
    ref: a.ref,
    hostId: a.hostId,
    workspace: a.workspace,
    workspaceId: a.workspaceId,
    title: a.title,
    cwd: a.cwd,
    status: statusOf(a),
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    backgroundWork: a.backgroundWork,
    metadata: a.metadata,
    lastActivityAt: a.lastActivityAt,
    pr: a.labels.pr ?? null,
    scheduled: Boolean(a.labels["paseo.schedule-id"]),
    routine: isRoutineLabels(a.labels),
    child: Boolean(a.parentAgentId),
    autoResumeWhen: a.parentAgentId ? null : autoResumeWhen(a.status, a.metadata),
    resumeAt: scheduledResumeAt(a.metadata),
    keep: keepGoingOf(a.metadata),
    pendingPermissions: a.pendingPermissions,
  }));
  // Paseo 의 waitingOn 은 플러그인 스냅샷에 없어, 진행 중인 하위 세션을 백그라운드 작업 수에 더한다.
  const runningChildren = useRunningChildCount(agentId);
  // 제목 없는 워크스페이스(본 폴더 「main」 등)는 이름이 브랜치라, 세션 제목을 이름보다 먼저 쓴다.
  const ws = useWorkspace(agent?.workspace ?? "", (w) => ({ title: w.title, name: w.name, project: w.projectDisplayName, progress: progressOf(w.metadata) }));
  const pending = pendingRequestsOf(agent)[0] ?? null;
  const archived = useArchivedIds();
  if (!agentId || !agent || archived.has(agentId)) return null;
  return {
    id: agent.id,
    ref: agent.ref,
    hostId: agent.hostId,
    workspaceId: agent.workspaceId,
    workspaceRef: agent.workspace,
    title: ws?.title || agent.title || ws?.name || "제목 없음",
    // Paseo 워크트리(~/.paseo/worktrees/…)는 경로로 레포를 알 수 없어 워크스페이스의 프로젝트 이름을 먼저 쓴다.
    repo: ws?.project || repoName(agent.cwd),
    lastActivityAt: agent.lastActivityAt,
    state: pending ? pendingState(pending.kind) : agentState(agent, agent.backgroundWork.count + runningChildren),
    pending,
    prUrls: prUrlsOf(agent.pr),
    scheduled: agent.scheduled,
    routine: agent.routine,
    child: agent.child,
    autoResumeWhen: agent.autoResumeWhen,
    resumeAt: agent.resumeAt,
    keep: agent.keep,
    progress: ws?.progress ?? null,
  };
}

/** 그 세션 워크스페이스 폴더에서 띄운 dev 서버 포트(최대 2개). */
export function useSessionServers(session: SessionInfo | null) {
  const directory = useWorkspace(session?.workspaceRef ?? "", (w) => w.directory);
  return serversIn(useDevServers().data?.servers, session ? directory : null).slice(0, 2);
}
