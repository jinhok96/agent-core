import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, type PluginClientContext } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { clearAttention, completeWork, OTHER_PROJECT_LABEL, queueMessage, searchSessions, sessionSource, setCardProject, stopAutoResume, type BoardCard } from "../shared/contracts";
import { usePrs } from "./data";
import { cardProjectName, useUserProjects } from "./projects";
import type { KanbanColumn } from "./kanban";
import { formatAt, ResumeModal, useScheduleItems } from "./schedule-start";
import { useSession, type SessionInfo } from "./session";
import { Button, FieldInput, font, RADIUS, SPACE, WEIGHT } from "./ui";
import { contextMenuProps, onOutsideOrEscape } from "./web";

/** 팝오버를 띄울 기준점(누른 위치)과 그 화면의 크기. 둘 다 화면 루트 기준 좌표다. */
export interface MenuAnchor {
  /** 메뉴 오른쪽 끝을 맞출 x, 메뉴를 붙일 기준 아래쪽 y. */
  x: number;
  y: number;
  /** 트리거 윗변 y. 아래 공간이 모자라 위로 펼칠 때 이 위에 붙인다(없으면 y). */
  top?: number;
  /** 우클릭으로 열면 메뉴 왼쪽 끝을 이 x(누른 자리)에 맞춘다. */
  left?: number;
  width: number;
  height: number;
}

export interface MenuActions {
  onMove(column: string): void;
  onEdit(): void;
  /** now 면 카드의 프로젝트로 바로 연다(정할 것이 남은 카드는 시작 칸을 편다). 아니면 시작 칸만 편다. */
  onStartSession(now?: boolean): void;
  /** 없으면 「세션으로 이동」을 뺀다(이미 그 세션 안에서 연 메뉴). */
  onOpenSession?(session: { id: string; hostId: string }): void;
  onReopenSession(agentId: string): void;
  onArchiveSession(agentId: string): void;
  /** 없으면 「메시지 보내기」를 뺀다(작성창 메뉴처럼 이미 그 세션 입력창이 있는 곳). */
  onQueueMessage?(agentId: string): void;
  onDelete(): void;
}

export interface MenuItem {
  key: string;
  icon: string;
  /** 있으면 아이콘 자리에 대신 그린다(프로젝트 아이콘 등). */
  leading?: ReactNode;
  label: string;
  danger?: boolean;
  onPress(): void;
}

export interface MenuSection {
  title: string;
  items: MenuItem[];
}

/** 메뉴에서 연 작업 예약 창의 대상. 메뉴를 그린 곳이 이것을 받아 메뉴 대신 예약 창을 띄운다. */
export interface ResumeTarget {
  agentId: string;
  currentAt: string | null;
  /** 정한 시각까지 계속. */
  keep?: boolean;
  /** 여는 시트에 이미 제목이 있다. */
  titled?: boolean;
}

let composersOf: PluginClientContext["composers"] = () => [];
export function bindSessionAttach(client: PluginClientContext) {
  composersOf = (selector) => client.composers(selector);
}

/** 세션 메뉴 동작. 카드 메뉴와 세션 메뉴(카드 없는 세션)가 같이 쓴다. */
export type SessionActions = Pick<MenuActions, "onOpenSession" | "onArchiveSession" | "onQueueMessage">;

/**
 * 「세션」 묶음 항목: 이동·자동 이어하기·읽음·(보관된 세션이면 reopen)·PR·보관.
 * session 이 null(보관된 세션)이면 PR 은 prUrls 로 보이고 reopen 을 넣는다.
 */
function useSessionItems(
  session: SessionInfo | null,
  prUrls: readonly string[],
  actions: SessionActions,
  close: () => void,
  onResume: (target: ResumeTarget) => void,
  reopen?: MenuItem,
) {
  const prs = usePrs(session?.prUrls ?? prUrls);
  const clear = useRpc(clearAttention);
  const stopResume = useRpc(stopAutoResume);
  const find = useRpc(searchSessions);
  const toast = useToast();
  const items: MenuItem[] = [];
  if (session) {
    // 다른 대화를 보면서 이 세션을 가리킬 때: 그 작성창에 첨부로 붙인다.
    const composer = composersOf({ focused: true })[0];
    if (composer && composer !== composersOf({ agentId: session.id })[0]) {
      items.push({
        key: "attach",
        icon: "Paperclip",
        label: "보던 대화에 붙이기",
        onPress: () => {
          close();
          find({ query: "", id: session.id })
            .then(({ items: [item] }) => {
              if (!item) throw new Error("세션을 찾지 못했습니다");
              composer.addAttachment({ sourceId: sessionSource.id, item });
              return composer.focus();
            })
            .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
        },
      });
    }
    // 에이전트에게 이 세션을 가리킬 때 쓴다.
    items.push({
      key: "copy-id",
      icon: "Copy",
      label: "세션 ID 복사",
      onPress: () => {
        close();
        copyText(session.id)
          .then(() => toast.show("세션 ID 를 복사했습니다"))
          .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
      },
    });
    const open = actions.onOpenSession;
    if (open) items.push({ key: "open", icon: "MessageSquare", label: "세션으로 이동", onPress: () => open(session) });
    // 한도나 연결 끊김으로 멈춘 세션: 자동 이어하기 토글(켜짐). 누르면 끄고 에러를 푼다.
    if (session.autoResumeWhen) {
      items.push({
        key: "auto-resume",
        icon: "ToggleRight",
        label: `자동 이어하기 켜짐 · ${session.autoResumeWhen}`,
        onPress: () => {
          close();
          stopResume({ agentId: session.id })
            .then(() => toast.show("자동 이어하기를 끄고 에러를 풀었습니다"))
            .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
        },
      });
    }
    // 「확인 필요」·「에러」 표시를 세션을 열지 않고 지운다. 답을 기다리는 요청(질문·권한)은 답해야 지워지므로 뺀다.
    if (!session.pending && session.state.section === "attention" && (session.state.tone === "success" || session.state.tone === "danger")) {
      items.push({
        key: "read",
        icon: "CheckCheck",
        label: "읽음으로 표시",
        onPress: () => {
          close();
          clear({ agentId: session.id }).catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
        },
      });
    }
    // 작업 예약: 지금 응답은 그대로 끝내고 정한 시각에 이어 한다. 누르면 메뉴 대신 예약 창을 띄운다.
    // 하위 세션은 상위 세션이 이어 하므로 걸지 않는다(이미 걸린 예약은 취소할 수 있게 남긴다).
    if (!session.child || session.resumeAt) {
      items.push({
        key: "resume",
        icon: "AlarmClock",
        label: session.resumeAt ? `작업 예약 · ${formatAt(session.resumeAt)}` : "작업 예약",
        onPress: () => onResume({ agentId: session.id, currentAt: session.resumeAt }),
      });
    }
    if (!session.child && !session.routine) {
      items.push({
        key: "keep",
        icon: "Infinity",
        label: session.keep ? `${formatAt(session.keep.until)}까지 계속` : "정한 시각까지 계속",
        onPress: () => onResume({ agentId: session.id, currentAt: session.keep?.until ?? null, keep: true }),
      });
    }
    // 돌고 있는 턴은 끊지 않고 끝난 뒤 이어서 처리하게 메시지를 줄 세운다. 쉬고 있으면 바로 시작한다.
    const queue = actions.onQueueMessage;
    if (queue) {
      items.push({
        key: "queue",
        icon: "ListPlus",
        label: session.state.section === "running" ? "끝나면 이어서 보내기" : "메시지 보내기",
        onPress: () => queue(session.id),
      });
    }
  } else if (reopen) {
    items.push(reopen);
  }
  // 보관된 세션도 카드에 적어 둔 PR 로 보러 갈 수 있다.
  for (const pr of prs) {
    items.push({
      key: `pr-${pr.url}`,
      icon: "GitPullRequest",
      label: `PR #${pr.number} 보러 가기`,
      onPress: () => {
        void openExternalUrl(pr.url);
        close();
      },
    });
  }
  if (session) items.push({ key: "archive", icon: "Archive", label: "세션 보관", onPress: () => actions.onArchiveSession(session.id) });
  return items;
}

/** 카드 없는 세션(하위 세션·보드 밖 세션)의 메뉴 내용. 세션이 목록에 없으면 null. */
export function useSessionMenu(agentId: string, actions: SessionActions, close: () => void) {
  const session = useSession(agentId);
  const [resume, setResume] = useState<ResumeTarget | null>(null);
  const items = useSessionItems(session, [], actions, close, setResume);
  if (!session) return null;
  return { sections: [{ title: "세션", items }] as MenuSection[], title: session.title, resume };
}

/** 「프로젝트」 묶음: 세션 카드의 프로젝트를 직접 바꾸거나 자동 판정으로 되돌린다. 세션 없는 메모 카드는 비운다. */
function useProjectItems(card: BoardCard, close: () => void): MenuItem[] {
  const projects = useUserProjects().data?.projects ?? [];
  const set = useRpc(setCardProject);
  const client = useQueryClient();
  const toast = useToast();
  if (!card.sessionId) return [];
  const pick = (input: { projectId: string | null; auto?: boolean }) => {
    close();
    set({ cardId: card.id, ...input })
      .then((board) => client.setQueryData(["board"], board))
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
  };
  const current = cardProjectName(card, projects);
  const items: MenuItem[] = [...projects, { id: null, name: OTHER_PROJECT_LABEL }].map((p) => ({
    key: `project-${p.id ?? "other"}`,
    icon: current === p.name ? "Check" : "FolderKanban",
    label: p.name,
    onPress: () => pick({ projectId: p.id }),
  }));
  if (card.projectManual) items.push({ key: "project-auto", icon: "Wand", label: "레포로 자동 판정", onPress: () => pick({ projectId: null, auto: true }) });
  return items;
}

/** 메뉴 내용. 팝오버와 모바일 시트가 같은 목록을 그린다. */
function useSections(
  card: BoardCard,
  columns: readonly KanbanColumn[],
  actions: MenuActions,
  confirmDelete: boolean,
  askDelete: () => void,
  close: () => void,
  onResume: (target: ResumeTarget) => void,
) {
  const session = useSession(card.sessionId);
  // 완료 칸 카드는 「완료」 묶음의 「작업 이어하기」가 같은 일을 하므로 뺀다.
  const reopenId = card.column === "done" ? undefined : card.sessionId;
  const sessionItems = useSessionItems(
    session,
    card.prUrls ?? [],
    actions,
    close,
    onResume,
    reopenId ? { key: "reopen", icon: "ArchiveRestore", label: "보관 해제하고 이어 하기", onPress: () => actions.onReopenSession(reopenId) } : undefined,
  );
  sessionItems.push({ key: "start", icon: "SquarePlus", label: "이 카드로 새 세션 열기", onPress: () => actions.onStartSession(true) });
  const projectItems = useProjectItems(card, close);
  const scheduleItems = useScheduleItems(card, close, () => actions.onStartSession());
  // 실제로 누른 횟수 순서(2026-12: 완료 123, 프로젝트 106, 세션 24, 칸 이동 8). 짧은 화면에서는 아래쪽이 스크롤 밑에 가린다.
  const sections: MenuSection[] = [
    ...(projectItems.length ? [{ title: "프로젝트", items: projectItems }] : []),
    { title: "세션", items: sessionItems },
    ...(scheduleItems.length ? [{ title: "자동 시작", items: scheduleItems }] : []),
    {
      title: "칸 이동",
      items: columns
        .filter((c) => c.id !== card.column)
        .map((c) => ({ key: `move-${c.id}`, icon: c.icon ?? "ArrowRight", label: c.title, onPress: () => actions.onMove(c.id) })),
    },
    {
      title: "카드",
      // 살아 있는 세션의 카드는 지워도 동기화가 다시 올리므로 삭제를 감춘다(세션 보관·작업 완료로 정리한다).
      items: [
        { key: "edit", icon: "Pencil", label: "편집", onPress: actions.onEdit },
        ...(session
          ? []
          : [
              confirmDelete
                ? { key: "delete", icon: "Trash2", label: "정말 지우기", danger: true, onPress: actions.onDelete }
                : { key: "delete", icon: "Trash2", label: "카드 삭제", onPress: askDelete },
            ]),
      ],
    },
  ];
  return { sections, title: card.autoTitle && session ? session.title : card.title };
}

function Row({ theme, item, dense, first }: { theme: PluginTheme; item: MenuItem; dense: boolean; first: boolean }) {
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityLabel={item.label}
      onPress={item.onPress}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: dense ? SPACE[2] : SPACE[3],
        minHeight: dense ? 32 : 44,
        paddingHorizontal: dense ? SPACE[2] : SPACE[4],
        borderRadius: dense ? RADIUS.md : 0,
        borderTopWidth: dense || first ? 0 : 1,
        borderTopColor: theme.colors.border,
        backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      {item.leading ?? <Icon name={item.icon} size={dense ? 14 : 16} color={item.danger ? theme.colors.statusDanger : theme.colors.foregroundMuted} />}
      <Text style={{ flex: 1, color: item.danger ? theme.colors.statusDanger : theme.colors.foreground, fontSize: font(theme).body }}>{item.label}</Text>
    </Pressable>
  );
}

const POPOVER_WIDTH = 240;
const ROW_HEIGHT = 32;
const HEADING_HEIGHT = 26;
const EDGE = 8;

/** 넓은 화면: 누른 자리 옆에 뜨는 팝오버. 바깥을 누르면 닫힌다. 아래 공간이 모자라면 위로 펼친다. */
function Popover({
  theme,
  anchor,
  sections,
  onClose,
}: {
  theme: PluginTheme;
  anchor: MenuAnchor;
  sections: MenuSection[];
  onClose(): void;
}) {
  // 처음엔 어림 높이로 두고, 그린 뒤 잰 실제 높이로 다시 자리 잡는다(어림이 작으면 위로 펼칠 때 트리거를 덮는다).
  const estimate = sections.reduce((sum, s) => sum + HEADING_HEIGHT + s.items.length * ROW_HEIGHT, 0) + SPACE[1] * 2 + (sections.length - 1);
  const [measured, setMeasured] = useState<number | null>(null);
  const natural = measured ?? estimate;
  const left = Math.max(EDGE, Math.min(anchor.left ?? anchor.x - POPOVER_WIDTH + 16, anchor.width - POPOVER_WIDTH - EDGE));
  const below = anchor.y + 4;
  const triggerTop = anchor.top ?? anchor.y;
  const spaceBelow = anchor.height - EDGE - below;
  const spaceAbove = triggerTop - 4 - EDGE;
  // 아래에 들어가면 아래, 위에 들어가면 위. 둘 다 모자라면 넓은 쪽에 붙이고 그 높이로 줄여 안을 스크롤한다.
  // 어느 경우에도 트리거를 덮지 않는다.
  const placeBelow = natural <= spaceBelow || (natural > spaceAbove && spaceBelow >= spaceAbove);
  const height = Math.min(natural, placeBelow ? spaceBelow : spaceAbove);
  const top = placeBelow ? below : triggerTop - 4 - height;

  const menuRef = useRef<View>(null);
  // 바깥 클릭(사이드바 밖 포함)과 Esc 로 닫는다. 화면을 덮는 투명 막은 이 영역 안에서만 받으므로 웹은 문서 전체를 본다.
  useEffect(() => onOutsideOrEscape(menuRef.current, onClose), []);
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Pressable accessibilityLabel="메뉴 닫기" onPress={onClose} {...contextMenuProps(onClose)} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <View
        ref={menuRef}
        accessibilityRole="menu"
        style={{
          position: "absolute",
          top,
          left,
          opacity: measured === null ? 0 : 1,
          width: POPOVER_WIDTH,
          maxHeight: measured === null ? undefined : height,
          borderRadius: RADIUS.lg,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          overflow: "hidden",
        }}
      >
        <ScrollView>
          {/* 높이를 잴 때는 내용 전체 높이를 본다(스크롤로 줄기 전). */}
          <View onLayout={(e) => setMeasured(e.nativeEvent.layout.height + 2)}>
            <MenuList theme={theme} sections={sections} compact={false} />
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

function SheetGroup({ theme, title, children }: { theme: PluginTheme; title: string; children: ReactNode }) {
  return (
    <View style={{ gap: SPACE[2] }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, marginLeft: SPACE[1] }}>{title}</Text>
      <View style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, overflow: "hidden" }}>
        {children}
      </View>
    </View>
  );
}

/** 카드 메뉴 내용(작업 완료하기 포함). 카드 ⋯ 메뉴와 작성창 ⋯ 버튼이 같이 쓴다. */
export function useCardMenu(card: BoardCard, columns: readonly KanbanColumn[], actions: MenuActions, onClose: () => void) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [resume, setResume] = useState<ResumeTarget | null>(null);
  const { sections: base, title } = useSections(card, columns, actions, confirmDelete, () => setConfirmDelete(true), onClose, setResume);
  // 작업 완료하기: 세션 보관 + (워크트리면) 워크스페이스 보관 + 카드 「완료」. 남은 변경이 있으면 한 번 더 묻는다.
  const client = useQueryClient();
  const toast = useToast();
  const complete = useRpc(completeWork);
  const [confirmComplete, setConfirmComplete] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const runComplete = async (force: boolean) => {
    if (completing) return;
    setCompleting(true);
    try {
      const result = await complete({ cardId: card.id, force });
      client.setQueryData(["board"], result.board);
      if (result.needsConfirm) {
        setConfirmComplete(result.needsConfirm);
        return;
      }
      toast.show(result.workspaceArchived ? "작업을 완료했습니다(워크트리까지 정리)" : "작업을 완료했습니다");
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCompleting(false);
    }
  };
  const completeItem: MenuItem = confirmComplete
    ? { key: "complete", icon: "TriangleAlert", label: `${confirmComplete} · 그래도 완료`, danger: true, onPress: () => void runComplete(true) }
    : { key: "complete", icon: "CircleCheckBig", label: completing ? "완료하는 중..." : "작업 완료하기", onPress: () => void runComplete(false) };
  // 완료 칸의 세션 카드는 완료 대신 이어 하기: 「진행 중」으로 옮기고(직접 옮김이라 자동 이동이 되돌리지 않는다) 보관을 푼다.
  const sessionId = card.sessionId;
  const continueItem: MenuItem | null =
    card.column === "done" && sessionId
      ? {
          key: "continue",
          icon: "Play",
          label: "작업 이어하기",
          onPress: () => {
            actions.onMove("doing");
            actions.onReopenSession(sessionId);
          },
        }
      : null;
  const sections =
    card.column === "done" && !sessionId ? base : [{ title: "완료", items: [continueItem ?? completeItem] }, ...base];
  return { sections, title, resume };
}

/** 팝오버 틀 없이 메뉴 목록만 그린다. 좁은 화면은 묶음 카드, 넓은 화면은 촘촘한 목록이다. */
export function MenuList({ theme, sections, compact }: { theme: PluginTheme; sections: MenuSection[]; compact: boolean }) {
  if (compact) {
    return (
      <View style={{ gap: SPACE[4] }}>
        {sections.map((section) => (
          <SheetGroup key={section.title} theme={theme} title={section.title}>
            {section.items.map((item, i) => (
              <Row key={item.key} theme={theme} item={item} dense={false} first={i === 0} />
            ))}
          </SheetGroup>
        ))}
      </View>
    );
  }
  return (
    <View style={{ padding: SPACE[1] }}>
      {sections.map((section, i) => (
        <View key={section.title} style={{ borderTopWidth: i === 0 ? 0 : 1, borderTopColor: theme.colors.border, paddingTop: i === 0 ? 0 : SPACE[0.5] }}>
          <Text style={{ height: HEADING_HEIGHT, lineHeight: HEADING_HEIGHT, paddingHorizontal: SPACE[2], color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>
            {section.title}
          </Text>
          {section.items.map((item, j) => (
            <Row key={item.key} theme={theme} item={item} dense first={j === 0} />
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * 카드 ⋯ 메뉴. 끌지 않고 칸을 옮기거나 세션 동작을 한다.
 * 넓은 화면은 팝오버, 좁은 화면(모바일)은 아래 시트로 연다.
 */
export function CardMenu({
  card,
  columns,
  theme,
  compact,
  anchor,
  onClose,
  ...actions
}: MenuActions & {
  card: BoardCard;
  columns: readonly KanbanColumn[];
  theme: PluginTheme;
  compact: boolean;
  anchor: MenuAnchor | null;
  onClose(): void;
}) {
  const [queueId, setQueueId] = useState<string | null>(null);
  const { sections, title, resume } = useCardMenu(card, columns, { ...actions, onQueueMessage: setQueueId }, onClose);
  if (queueId) return <QueueModal theme={theme} compact={compact} agentId={queueId} onDone={onClose} />;
  if (resume) return <ResumeModal theme={theme} compact={compact} agentId={resume.agentId} currentAt={resume.currentAt} keep={resume.keep} onDone={onClose} />;
  return <SectionsMenu theme={theme} compact={compact} anchor={anchor} title={title} sections={sections} onClose={onClose} />;
}

/** 세션에 보낼 메시지 창. 돌고 있는 턴이 있으면 끝난 뒤 이어서 처리된다. */
function QueueModal({ theme, compact, agentId, onDone }: { theme: PluginTheme; compact: boolean; agentId: string; onDone(): void }) {
  const session = useSession(agentId);
  const send = useRpc(queueMessage);
  const toast = useToast();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const running = session?.state.section === "running";
  const submit = () => {
    if (!text.trim() || sending) return;
    setSending(true);
    send({ agentId, text: text.trim() })
      .then(() => {
        toast.show(running ? "지금 턴이 끝나면 이어서 처리합니다" : "메시지를 보냈습니다");
        onDone();
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error));
        setSending(false);
      });
  };
  return (
    <Modal title={running ? "끝나면 이어서 보내기" : "메시지 보내기"} open onOpenChange={(open) => !open && onDone()}>
      <Modal.Content>
        <View style={{ gap: SPACE[3] }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 5 }}>
            {running
              ? `${session?.title ?? "세션"} 은 지금 작업 중입니다. 이 메시지는 지금 턴을 끊지 않고, 끝난 뒤 이어서 처리합니다.`
              : `${session?.title ?? "세션"} 에 바로 보냅니다.`}
          </Text>
          <FieldInput theme={theme} compact={compact} multiline autoFocus value={text} onChangeText={setText} placeholder="보낼 메시지" accessibilityLabel="보낼 메시지" />
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button theme={theme} compact={compact} variant="default" icon="Send" label={sending ? "보내는 중…" : "보내기"} onPress={submit} />
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** 카드 없는 세션(하위 세션·보드 밖 세션) 줄의 ⋯·우클릭 메뉴. */
export function SessionMenu({
  agentId,
  theme,
  compact,
  anchor,
  onClose,
  ...actions
}: SessionActions & {
  agentId: string;
  theme: PluginTheme;
  compact: boolean;
  anchor: MenuAnchor | null;
  onClose(): void;
}) {
  const [queueId, setQueueId] = useState<string | null>(null);
  const menu = useSessionMenu(agentId, { ...actions, onQueueMessage: setQueueId }, onClose);
  if (!menu) return null;
  if (queueId) return <QueueModal theme={theme} compact={compact} agentId={queueId} onDone={onClose} />;
  if (menu.resume) return <ResumeModal theme={theme} compact={compact} agentId={menu.resume.agentId} currentAt={menu.resume.currentAt} keep={menu.resume.keep} onDone={onClose} />;
  return <SectionsMenu theme={theme} compact={compact} anchor={anchor} title={menu.title} sections={menu.sections} onClose={onClose} />;
}

/** 묶음 목록 메뉴. 넓은 화면은 anchor 자리 팝오버, 좁은 화면(또는 anchor 없음)은 아래 시트로 연다. */
export function SectionsMenu({
  theme,
  compact,
  anchor,
  title,
  sections,
  onClose,
}: {
  theme: PluginTheme;
  compact: boolean;
  anchor: MenuAnchor | null;
  title: string;
  sections: MenuSection[];
  onClose(): void;
}) {
  if (!compact && anchor) return <Popover theme={theme} anchor={anchor} sections={sections} onClose={onClose} />;
  return (
    <Modal title={title} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        {sections.map((section) => (
          <SheetGroup key={section.title} theme={theme} title={section.title}>
            {section.items.map((item, i) => (
              <Row key={item.key} theme={theme} item={item} dense={false} first={i === 0} />
            ))}
          </SheetGroup>
        ))}
      </Modal.Content>
    </Modal>
  );
}
