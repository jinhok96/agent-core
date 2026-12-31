import {
  useAgent,
  useWorkspace,
  type AgentRef,
  type PluginSidebarItemProps,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, WorkspaceRowBadge, type WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { findPlanRow, serversIn, useDevServers, useIsUnarchived, usePlans, usePrs } from "./data";
import { useAgents } from "./core/hosts";
import { useNavTiles } from "./nav-launch";
import { prCompactLabel, prOverall, prSummary, shownPrs } from "./pr";
import { cardProjectName, useUserProjects } from "./projects";
import { useBoard } from "./work-board";
import { setQuoteTheme } from "./web";
import { isWorking, prUrlsOf } from "../shared/contracts";
import { MERGED_COLOR, planTone, type Tone } from "./ui";

/* ---------- 사이드바 머리 항목: 작업 보드·루틴 보드·자동 작업 ---------- */
// 사이드바 설정에서 하나씩 켜고 끄고 순서를 바꿀 수 있게 항목마다 따로 등록한다(index.client.tsx).

/** 사이드바 머리 항목은 늘 떠 있어, 화면에 직접 그리는 인용 버튼에 지금 테마 색을 넘기는 자리로 쓴다. 어느 항목을 꺼도 되게 모두 넘긴다. */
function useQuoteTheme(theme: PluginSidebarItemProps["theme"]) {
  useEffect(() => setQuoteTheme(theme.colors), [theme]);
}

export function WorkBoardItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const tiles = useNavTiles();
  useQuoteTheme(theme);
  return (
    <SidebarRow
      id="work"
      icon="SquareKanban"
      label={tiles ? "보드" : "작업 보드"}
      active={currentScreen?.screenId === "work"}
      onPress={() => openScreen({ screenId: "work" })}
    />
  );
}

export function RoutineBoardItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  useQuoteTheme(theme);
  return (
    <SidebarRow
      id="routines"
      icon="CalendarClock"
      label="루틴 보드"
      active={currentScreen?.screenId === "routines"}
      onPress={() => openScreen({ screenId: "routines" })}
    />
  );
}

export function AutomationsItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  useQuoteTheme(theme);
  return (
    <SidebarRow
      id="automations"
      icon="Timer"
      label="자동 작업"
      active={currentScreen?.screenId === "automations"}
      onPress={() => openScreen({ screenId: "automations" })}
    />
  );
}

export function ProjectsItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  useQuoteTheme(theme);
  return (
    <SidebarRow
      id="projects"
      icon="FolderKanban"
      label="프로젝트"
      active={currentScreen?.screenId === "projects"}
      onPress={() => openScreen({ screenId: "projects" })}
    />
  );
}

/* ---------- 워크스페이스 행 배지 ---------- */

const BADGE_TONE: Record<Tone, WorkspaceRowBadgeTone> = {
  muted: "muted",
  accent: "info",
  running: "info",
  sand: "muted",
  success: "success",
  warning: "warning",
  danger: "danger",
  // Paseo 배지 톤에 보라가 없어 글자는 회색으로 두고 아이콘만 머지 보라로 칠한다.
  merged: "muted",
};

function MergedIcon({ size }: { size: number }) {
  return <Icon name="GitMerge" size={size} color={MERGED_COLOR} />;
}

function AgentBadges({ reference, hostId }: { reference: AgentRef; hostId: string }) {
  const agent = useAgent(reference, (a) => ({ id: a.id, labels: a.labels }));
  const isUnarchived = useIsUnarchived();
  const children = useAgents({
    hosts: [hostId],
    where: (a) => !a.background && a.parentAgentId === reference.id && isUnarchived(a),
  });
  const runningChildren = useAgents({
    hosts: [hostId],
    where: (a) => !a.background && a.parentAgentId === reference.id && isWorking(a),
  });
  const match = findPlanRow(usePlans().data?.plans, agent ?? { id: "", labels: {} });
  const card = useBoard().data?.cards.find((c) => c.sessionId === reference.id);
  const userProjects = useUserProjects().data?.projects;
  const project = card ? cardProjectName(card, userProjects) : null;
  const { shown, rest } = shownPrs(usePrs(prUrlsOf(agent?.labels.pr)));
  return (
    <>
      {project ? <WorkspaceRowBadge icon="FolderKanban" label={project} tone="muted" accessibilityLabel={`프로젝트 ${project}`} /> : null}
      {shown.map((pr) => (
        <WorkspaceRowBadge
          key={pr.url}
          icon={prOverall(pr).tone === "merged" ? MergedIcon : prOverall(pr).icon}
          label={prCompactLabel(pr)}
          tone={BADGE_TONE[prOverall(pr).tone]}
          accessibilityLabel={`PR ${prSummary(pr)}, ${pr.title}`}
        />
      ))}
      {rest > 0 ? <WorkspaceRowBadge label={`PR 외 ${rest}`} tone="muted" /> : null}
      {agent?.labels["paseo.schedule-id"] ? <WorkspaceRowBadge icon="CalendarClock" label="일정" tone="muted" accessibilityLabel="일정(예약 작업)이 만든 세션" /> : null}
      {match ? (
        <WorkspaceRowBadge
          icon="ListChecks"
          label={`${match.row.id} ${match.row.status}`}
          tone={BADGE_TONE[planTone(match.row.status)]}
          accessibilityLabel={`${match.plan.name} ${match.row.id} ${match.row.status}`}
        />
      ) : null}
      {children.length > 0 ? (
        <WorkspaceRowBadge
          icon="Network"
          label={`하위 ${runningChildren.length}/${children.length}`}
          tone="info"
          accessibilityLabel={`하위 세션 ${children.length}개 중 ${runningChildren.length}개 진행 중`}
        />
      ) : null}
    </>
  );
}

export function WorkspaceBadges({ workspaceId, host }: PluginWorkspaceRowBadgeItemProps) {
  const agents = useAgents({ hosts: [host.id], where: (a) => a.workspaceId === workspaceId && !a.background });
  const directory = useWorkspace(workspaceId, (w) => w.directory);
  const servers = serversIn(useDevServers().data?.servers, directory);
  return (
    <>
      {agents.map((ref) => (
        <AgentBadges key={ref.key} reference={ref} hostId={host.id} />
      ))}
      {servers.slice(0, 2).map((s) => (
        <WorkspaceRowBadge key={s.port} icon="Globe" label={`:${s.port}`} accessibilityLabel={`dev 서버 localhost:${s.port}`} />
      ))}
    </>
  );
}
