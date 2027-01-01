import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import {
  addCard,
  archiveSession,
  DELETED_COLUMN,
  DONE_RECENT_DAYS,
  isRoutineLabels,
  openSession,
  getBoard,
  moveCard,
  NEWEST_FIRST_COLUMNS,
  removeCard,
  setCardProject,
  startCardSession,
  startSettings,
  unarchiveSession,
  updateCard,
  NEW_CARD_TITLE,
  type Board,
  type BoardCard,
} from "../shared/contracts";
import { ATTACHING } from "./attachments";
import { CardDetail } from "./card-detail";
import { CardMenu, type MenuAnchor } from "./card-menu";
import { CardShell, HoverActions, Passive } from "./card";
import { SuggestDoneButton } from "./suggest-done";
import { setQuoteTheme } from "./web";
import { Kanban, type KanbanColumn } from "./kanban";
import { ListDetail, ROOMY_MIN, StateText, useSelection, useSplit } from "./list-detail";
import { markArchived, useActivity, useBoardQuery, useIsUnarchived, usePending, usePrs } from "./data";
import { prCompactLabel, prOverall, prSummary, shownPrs } from "./pr";
import { cardProjectName, chosenProject, otherName, projectValue, startProjects, useUserProjects } from "./projects";
import { openInBrowser, useSession, useSessionServers, type Navigation } from "./session";
import { agentState, Button, COLUMN_ICON, controlHeight, Empty, font, Icon, IconText, FieldInput, RADIUS, RUNNING_ICON, Segmented, SPACE, toneColor, TOUCH, useAgo, WEIGHT } from "./ui";
import { scheduleLabel, useSchedule } from "./schedule-start";
import { cardPrNumber } from "./start-session";
import { AgentIndexProvider } from "./agent-index";

const BOARD_KEY = ["board"];
/** 지난 카드까지 든 보드. 키가 ["board"] 로 시작해 보드를 무효화하면 함께 다시 읽는다. */
const FULL_BOARD_KEY = ["board", "full"];

/** 보드. full 이 아니면 지난 「완료」 카드가 빠진 가벼운 보드다(shared getBoard 참고). */
export function useBoard(full = false) {
  const get = useRpc(getBoard);
  return useBoardQuery(full ? FULL_BOARD_KEY : BOARD_KEY, () => get({ full }));
}

/** 서버 응답을 기다리지 않고 화면에서 먼저 옮긴다. 서버 결과가 오면 그것으로 덮는다. */
function moveLocally(board: Board, id: string, column: string, index?: number): Board {
  const cards = board.cards.filter((c) => c.id !== id);
  const card = board.cards.find((c) => c.id === id);
  if (!card) return board;
  const moved = { ...card, column };
  const inColumn = cards.filter((c) => c.column === column);
  const anchor = inColumn[index ?? (NEWEST_FIRST_COLUMNS.includes(column) ? 0 : inColumn.length)];
  const at = anchor ? cards.indexOf(anchor) : inColumn.length ? cards.indexOf(inColumn[inColumn.length - 1]) + 1 : cards.length;
  cards.splice(at, 0, moved);
  return { ...board, cards };
}



/* ---------- 카드 ---------- */

const ACTION_ICON = 16;

function IconAction({
  theme,
  icon,
  label,
  accessibilityLabel,
  drawn,
  onPress,
}: {
  theme: PluginTheme;
  icon: string;
  label?: string;
  /** false 면 아이콘 자리만 둔다(아직 한 번도 보인 적 없는 버튼). */
  drawn: boolean;
  accessibilityLabel: string;
  /** 누른 버튼의 화면 좌표. 팝오버를 그 버튼 아래(모자라면 위)에 붙이는 데 쓴다. */
  onPress(rect: { x: number; y: number; width: number; height: number } | null): void;
}) {
  const ref = useRef<View>(null);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        const view = ref.current as (View & { measureInWindow?(cb: (x: number, y: number, w: number, h: number) => void): void }) | null;
        if (view?.measureInWindow) view.measureInWindow((x, y, width, height) => onPress({ x, y, width, height }));
        else onPress(null);
      }}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[1],
        justifyContent: "center",
        paddingHorizontal: SPACE[1.5],
        minWidth: 28,
        height: 28,
        borderRadius: RADIUS.md,
        backgroundColor: hovered ? theme.colors.surface1 : "transparent",
      })}
    >
      {/* 글자 없는 버튼의 아이콘 자리는 최소 크기로 두어, 카드마다 빈 칸을 그리지 않는다. */}
      {drawn ? <Icon name={icon} size={ACTION_ICON} color={theme.colors.foregroundMuted} /> : label ? <View style={{ width: ACTION_ICON, height: ACTION_ICON }} /> : null}
      {label ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{label}</Text> : null}
    </Pressable>
  );
}

/** 카드 아랫줄 오른쪽의 PR 하나. 여럿이면 급한 것만 보이고 나머지는 「외 N」. 누르면 GitHub 에서 연다. */
function CardPr({ theme, urls }: { theme: PluginTheme; urls: readonly string[] }) {
  const { shown, rest } = shownPrs(usePrs(urls));
  const pr = shown[0];
  if (!pr) return null;
  const more = shown.length + rest - 1;
  const mark = prOverall(pr);
  const loud = mark.tone === "danger" || mark.tone === "warning";
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`PR ${prSummary(pr)}, ${pr.title}. 누르면 GitHub 에서 열기`}
      hitSlop={6}
      onPress={() => void openExternalUrl(pr.url)}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[1],
        marginVertical: -SPACE[1],
        marginRight: -SPACE[1.5],
        paddingHorizontal: SPACE[1.5],
        height: 28,
        borderRadius: RADIUS.md,
        backgroundColor: hovered ? theme.colors.surface1 : "transparent",
      })}
    >
      <Icon name={mark.icon} size={13} color={toneColor(theme, mark.tone)} />
      <Text numberOfLines={1} style={{ color: loud ? toneColor(theme, mark.tone) : theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
        {`${prCompactLabel(pr)}${more ? ` 외 ${more}` : ""}`}
      </Text>
    </Pressable>
  );
}

function CardAgo({ theme, at }: { theme: PluginTheme; at: string }) {
  return <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{useAgo(at)}</Text>;
}

/** 확장이 카드 아랫줄에 붙이는 배지. 진입점이 화면을 등록하기 전에 정한다. */
let badges: readonly ComponentType<{ theme: PluginTheme; card: BoardCard }>[] = [];
export function setCardBadges(next: typeof badges) {
  badges = next;
}

/** 카드: 제목, 한 줄 설명(진행 상태, 없으면 메모), 아랫줄(상태 · 프로젝트 · PR 이나 시간). 나머지는 눌러서 오른쪽에서 본다. */
function WorkCard({
  card,
  theme,
  compact,
  dragging,
  selected,
  navigation,
  onSelect,
  onOpen,
  onMenu,
}: {
  card: BoardCard;
  theme: PluginTheme;
  compact: boolean;
  dragging: boolean;
  selected: boolean;
  navigation: Navigation;
  onSelect(card: BoardCard): void;
  /** 카드의 세션을 연다. */
  onOpen(card: BoardCard, session: { id: string; hostId: string } | null): void;
  /** 누른 화면 좌표(page)를 함께 넘겨 팝오버를 그 자리에 띄운다. */
  onMenu(card: BoardCard, rect: { x: number; y: number; width: number; height: number; pointer?: boolean } | null): void;
}) {
  const session = useSession(card.sessionId);
  const servers = useSessionServers(session);
  const title = card.autoTitle && session ? session.title : card.title;
  const names = useUserProjects().data;
  const project = cardProjectName(card, names);
  // 저절로 「기타」가 된 카드에는 배지를 붙이지 않고, 직접 고른 것만 보인다.
  const projectName = project === otherName(names) && !(names && card.projectManual && !card.project) ? null : project;
  const doing = useActivity(card.sessionId);
  const line = doing?.text ?? session?.progress ?? card.body;
  const prUrls = session?.prUrls ?? card.prUrls ?? [];
  const state = session
    ? session.state
    : card.scheduledStart
      ? { tone: "accent" as const, icon: "AlarmClock", label: scheduleLabel(card.scheduledStart.at) }
      : card.scheduleError
        ? { tone: "danger" as const, icon: "TriangleAlert", label: "예약 시작 실패" }
        : card.sessionId
          ? { tone: "muted" as const, icon: undefined, label: card.archived === false ? "숨은 세션" : "보관됨" }
          : null;
  // 세션 없는 카드는 프로젝트가 있어야 시작·예약할 수 있어, 없으면 그렇다고 적는다.
  const projectText = projectName ?? (card.sessionId ? null : "프로젝트 없음");
  const footer = state || projectText || prUrls.length || card.attachments?.length || badges.length;
  return (
    <CardShell
      theme={theme}
      dragging={dragging}
      selected={selected}
      accessibilityLabel={`${title}${session ? `, ${session.state.label}` : ""}`}
      onPress={() => onSelect(card)}
      onContextMenu={(p) => onMenu(card, { ...p, width: 0, height: 0, pointer: true })}
    >
      {(hovered, seen) => (
        <>
          <Passive style={{ gap: SPACE[1], paddingRight: compact ? 64 : 0 }}>
            <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 6, fontWeight: WEIGHT.medium }}>
              {title}
            </Text>
            {line ? (
              <Text numberOfLines={doing ? 1 : 2} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 }}>
                {line}
              </Text>
            ) : null}
          </Passive>
          {footer ? (
            <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: 20 }}>
              <Passive style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
                {state ? <StateText theme={theme} tone={state.tone} icon={state.icon} label={state.label} /> : null}
                {projectText ? (
                  <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
                    {projectText}
                  </Text>
                ) : null}
                {card.attachments?.length ? <IconText theme={theme} icon="Paperclip" text={String(card.attachments.length)} /> : null}
                {badges.map((Badge, i) => (
                  <Badge key={i} theme={theme} card={card} />
                ))}
              </Passive>
              {card.column !== "done" ? <SuggestDoneButton session={session} title={title} theme={theme} compact={compact} /> : null}
              {prUrls.length ? (
                <CardPr theme={theme} urls={prUrls} />
              ) : session ? (
                <Passive>
                  <CardAgo theme={theme} at={session.lastActivityAt} />
                </Passive>
              ) : null}
            </View>
          ) : null}
          {/* 자주 쓰는 동작은 올려놓으면 오른쪽 위에 뜬다. 글자 자리를 차지하지 않게 카드 위에 겹친다. */}
          <HoverActions
            visible={hovered || compact}
            style={{ position: "absolute", top: SPACE[1.5], right: SPACE[1.5], borderRadius: RADIUS.lg, backgroundColor: compact ? "transparent" : theme.colors.surface2 }}
          >
            {session
              ? servers.map((server) => (
                  <IconAction
                    key={server.port}
                    theme={theme}
                    icon="Globe"
                    drawn={seen || compact}
                    label={String(server.port)}
                    accessibilityLabel={`localhost:${server.port} 브라우저로 열기`}
                    onPress={() => openInBrowser(navigation, { url: `http://localhost:${server.port}`, workspaceId: session.workspaceId, serverId: session.hostId })}
                  />
                ))
              : null}
            {card.sessionId ? <IconAction theme={theme} icon="ArrowUpRight" drawn={seen || compact} accessibilityLabel={`${title}, 세션 열기`} onPress={() => onOpen(card, session)} /> : null}
            <IconAction theme={theme} icon="Ellipsis" drawn={seen || compact} accessibilityLabel={`${title}, 메뉴`} onPress={(rect) => onMenu(card, rect)} />
          </HoverActions>
        </>
      )}
    </CardShell>
  );
}

/* ---------- 칸 아래 카드 추가 ---------- */

/** 누르면 칸에 빈 카드를 만들고 오른쪽 내용에서 제목부터 쓰게 한다. */
function AddCard({ theme, compact, onAdd }: { theme: PluginTheme; compact: boolean; onAdd(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="카드 추가"
      onPress={onAdd}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[2],
        paddingHorizontal: SPACE[2],
        height: controlHeight(compact),
        borderRadius: RADIUS.lg,
        backgroundColor: hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name="Plus" size={14} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>카드 추가</Text>
    </Pressable>
  );
}

/* ---------- 화면 ---------- */


function recent(iso: string) {
  return Date.now() - new Date(iso).getTime() < DONE_RECENT_DAYS * 24 * 60 * 60 * 1000;
}

/** 마지막으로 처리한 카드 열기 요청의 params.at. 보드가 다시 마운트돼도 같은 요청으로 창을 다시 열지 않게 화면 밖에 둔다. */
let handledOpenAt = 0;

/** 카드마다 세션을 찾으므로 화면 맨 위에서 세션 색인을 한 번 만든다(agent-index). */
export function WorkBoard(props: PluginScreenProps) {
  return (
    <AgentIndexProvider>
      <WorkBoardScreen {...props} />
    </AgentIndexProvider>
  );
}

function WorkBoardScreen({ theme, layout, navigation, params }: PluginScreenProps) {
  // 사이드바가 접혀 있어도 인용 버튼이 테마 색을 받도록 화면에서도 넘긴다.
  useEffect(() => setQuoteTheme(theme.colors), [theme]);
  // 카드를 고치는 화면이라 지난 카드까지 든 보드를 쓴다(가벼운 보드의 빈 본문으로 저장하지 않게).
  const compact = layout.compact;
  const query = useBoard(true);
  const client = useQueryClient();
  const toast = useToast();
  const add = useRpc(addCard);
  const update = useRpc(updateCard);
  const move = useRpc(moveCard);
  const remove = useRpc(removeCard);
  const start = useRpc(startCardSession);
  const assignProject = useRpc(setCardProject);
  const archive = useRpc(archiveSession);
  const unarchive = useRpc(unarchiveSession);
  const scheduleStart = useSchedule(false);
  const [menu, setMenu] = useState<{ card: BoardCard; anchor: MenuAnchor | null } | null>(null);
  const rootRef = useRef<View>(null);
  const openMenu = (card: BoardCard, rect: { x: number; y: number; width: number; height: number; pointer?: boolean } | null) => {
    const root = rootRef.current as (View & { measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void }) | null;
    if (!root || !rect) return setMenu({ card, anchor: null });
    // 메뉴는 ⋯ 버튼 아래(모자라면 위)에 붙는다. 버튼 좌표를 화면 루트 기준으로 바꾼다.
    root.measureInWindow((x, y, width, height) =>
      setMenu({ card, anchor: { x: rect.x + rect.width - x, y: rect.y + rect.height - y, top: rect.y - y, left: rect.pointer ? rect.x - x : undefined, width, height } }),
    );
  };
  const [search, setSearch] = useState("");
  const [project, setProject] = useState<string>("all");
  const [showOldDone, setShowOldDone] = useState(false);
  const pending = usePending();
  // 보관된 세션(워크스페이스째 보관 포함)은 화면 세션 정보에 그대로 남으므로 서버의 보관 목록으로 뺀다.
  const isUnarchived = useIsUnarchived();
  const needAnswer = useAgents({ where: (a) => !a.background && pending.has(a.id) && isUnarchived(a) });
  // 루틴 세션은 작업 보드에 없으므로 「확인이 필요한 세션」에서 뺀다.
  const attention = useAgents({ where: (a) => !a.background && a.requiresAttention && !pending.has(a.id) && isUnarchived(a) && !isRoutineLabels(a.labels) });
  const running = useAgents({ where: (a) => !a.background && agentState(a).section === "running" && isUnarchived(a) });

  const fail = (error: unknown) => {
    toast.error(error instanceof Error ? error.message : String(error));
    void client.invalidateQueries({ queryKey: ["board"] });
  };
  const settle = { onSuccess: (board: Board) => client.setQueryData(FULL_BOARD_KEY, board), onError: fail };
  const adding = useMutation({ mutationFn: add, ...settle });
  const moving = useMutation({
    mutationFn: move,
    onMutate: (input) => {
      const board = client.getQueryData<Board>(FULL_BOARD_KEY);
      if (board) client.setQueryData(FULL_BOARD_KEY, moveLocally(board, input.id, input.column, input.index));
    },
    ...settle,
  });
  const updating = useMutation({ mutationFn: update, ...settle });
  // 「새 세션 시작」 앞의 편집 저장. 저장·예약과 따로 두어야 그쪽 저장 중에 시작 버튼이 로딩으로 바뀌지 않는다.
  const preparing = useMutation({ mutationFn: update, ...settle });
  const removing = useMutation({ mutationFn: remove, ...settle });
  const starting = useMutation({
    mutationFn: start,
    onSuccess: ({ agentId, board }) => {
      client.setQueryData(FULL_BOARD_KEY, board);
      navigation?.openAgent({ agentId });
    },
    onError: fail,
  });
  const reopening = useMutation({
    mutationFn: (agentId: string) => unarchive({ agentId }).then(() => agentId),
    onSuccess: (agentId) => (markArchived(client, agentId, false), navigation?.openAgent({ agentId })),
    onError: fail,
  });
  const archiving = useMutation({
    mutationFn: (agentId: string) => archive({ agentId }),
    onMutate: (agentId) => markArchived(client, agentId, true),
    onSuccess: () => toast.show("세션을 보관했습니다"),
    onError: (error, agentId) => (markArchived(client, agentId, false), fail(error)),
  });

  const board = query.data;
  const columns: KanbanColumn[] = (board?.columns ?? []).map((c) => ({ ...c, icon: COLUMN_ICON[c.id] }));
  // 세션이 삭제된 카드는 보드에서 뺀다(작업 사이드바 「삭제됨」에서만 본다).
  const live = useMemo(() => (board?.cards ?? []).filter((c) => c.column !== DELETED_COLUMN), [board]);
  // 프로젝트 칸은 사용자 프로젝트 순서대로, 프로젝트 없는 세션 카드가 있으면 끝에 「기타」.
  const names = useUserProjects().data;
  const userProjects = names?.projects;
  const other = otherName(names);
  const projectOf = (card: BoardCard) => cardProjectName(card, names);
  const projects = useMemo(() => {
    const used = new Set(live.map(projectOf).filter(Boolean));
    return [...(userProjects ?? []).map((p) => p.name).filter((name) => used.has(name)), ...(used.has(other) ? [other] : [])];
  }, [live, names]);
  const needle = search.trim().toLowerCase();
  const matches = (card: BoardCard) =>
    (project === "all" || projectOf(card) === project) &&
    (!needle || `${card.title} ${card.body} ${card.repo ?? ""} ${projectOf(card) ?? ""}`.toLowerCase().includes(needle));
  const filtered = useMemo(() => live.filter(matches), [live, project, needle, names]);
  const hiddenDone = filtered.filter((c) => c.column === "done" && !recent(c.updatedAt)).length;
  const visible = useMemo(
    () => filtered.filter((c) => c.column !== "done" || showOldDone || recent(c.updatedAt)),
    [filtered, showOldDone],
  );

  // 걸러 낸 화면의 칸 안 위치를 전체 카드 기준 위치로 바꾼다.
  const onMove = useCallback(
    (card: BoardCard, column: string, index: number) => {
      const all = (board?.cards ?? []).filter((c) => c.column === column && c.id !== card.id);
      const shown = visible.filter((c) => c.column === column && c.id !== card.id);
      const anchor = shown[index];
      const real = anchor ? all.indexOf(anchor) : shown.length ? all.indexOf(shown[shown.length - 1]) + 1 : all.length;
      moving.mutate({ id: card.id, column, index: Math.max(0, real) });
    },
    [board, visible, moving],
  );
  const getId = useCallback((card: BoardCard) => card.id, []);
  const getColumn = useCallback((card: BoardCard) => card.column, []);

  // 오른쪽 내용 칸. 넓은 화면은 늘 열어 두고(답을 기다리는 세션의 카드를 먼저 고른다), 좁으면 카드를 누를 때 열고 X 로 닫는다.
  const { side, width, onLayout } = useSplit(compact);
  const always = side !== null && width >= ROOMY_MIN;
  const waiting = new Set([...needAnswer, ...attention].map((ref) => ref.id));
  const first = live.find((c) => c.sessionId && waiting.has(c.sessionId)) ?? live.find((c) => c.column === "doing") ?? live[0];
  const [pickedId, setPickedId] = useSelection(first?.id ?? null, (id) => live.some((c) => c.id === id));
  /** 직접 눌러 연 카드. 지워지면 다른 카드가 대신 열리지 않고 닫힌다. */
  const [openedId, setOpenedId] = useState<string | null>(null);
  const open = live.some((c) => c.id === openedId);
  /** 새로 만든 카드 id, 새 세션 칸을 펴고 연 카드 id. seq 는 같은 카드를 다시 열 때 내용 칸을 새로 시작하게 한다. */
  const [mode, setMode] = useState<{ newId?: string; startId?: string; seq: number }>({ seq: 0 });
  const shownCard = always || open ? live.find((c) => c.id === (always ? pickedId : openedId)) : undefined;
  /** 같은 카드의 내용 칸을 새로 시작하는 중인 카드. 떠난 것이 아니므로 비어 있어도 지우지 않는다. */
  const reopened = useRef<string | null>(null);
  const select = (card: BoardCard, how: { isNew?: boolean; startOpen?: boolean } = {}) => {
    if (how.startOpen && shownCard?.id === card.id) reopened.current = card.id;
    // 보고 있던 새 카드를 다시 눌러도 새 카드로 남는다(빈 채 떠나면 지운다).
    setMode((m) => ({ newId: how.isNew || m.newId === card.id ? card.id : undefined, startId: how.startOpen ? card.id : undefined, seq: how.isNew || how.startOpen ? m.seq + 1 : m.seq }));
    setPickedId(card.id);
    setOpenedId(card.id);
  };
  const openHidden = useRpc(openSession);
  /** 카드의 세션을 연다. 화면 세션 목록에 없는 세션(숨은·보관된 세션)은 보관을 풀지 않고 데스크톱 앱에서 연다. */
  const openCardSession = (card: BoardCard, session: { id: string; hostId: string } | null) => {
    if (session) navigation?.openAgent({ agentId: session.id, serverId: session.hostId });
    else if (card.sessionId) openHidden({ agentId: card.sessionId }).catch((error: unknown) => toast.error(`세션을 열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`));
  };
  const startSaved = useSettings(startSettings);
  /** 카드의 프로젝트로 바로 새 세션을 연다. 프로젝트·상위 세션·바꿔 연결할 세션처럼 정할 것이 남은 카드는 시작 칸을 편다. */
  const startNow = (card: BoardCard) => {
    const target = startProjects(names).find((p) => p.id === chosenProject(card));
    if (!target || card.sessionId || card.parentId || !card.title.trim()) return select(card, { startOpen: true });
    if (starting.isPending || preparing.isPending) return;
    select(card);
    toast.show("새 세션을 여는 중입니다");
    const pr = cardPrNumber(card, target);
    // PR 을 이어 작업하는 세션은 메인 체크아웃이 아니라 그 브랜치의 워크트리에서 연다.
    const isolation = pr ? "worktree" : startSaved.status === "ready" ? startSaved.values.isolation : "worktree";
    starting.mutate({
      cardId: card.id,
      cwd: target.main,
      project: projectValue(target),
      isolation,
      base: pr ? { kind: "pr", number: pr } : undefined,
      prompt: [card.title.trim(), card.body.trim()].filter(Boolean).join("\n\n"),
    });
  };
  // 사이드바가 「편집」·「새 세션 열기」로 보드를 열면 params.edit / params.start 에 카드 id, params.at 에 누른 시각이 온다.
  // params 는 탭에 남아 다른 화면에 다녀오거나 앱을 다시 열어 보드가 다시 마운트돼도 그대로 오므로, 방금(30초 안) 누른 것만 한 번 연다.
  useEffect(() => {
    const id = params.edit ?? params.start;
    const at = Number(params.at);
    if (!id || !board || (params.now && !userProjects) || !at || handledOpenAt === at || Date.now() - at > 30_000) return;
    const card = board.cards.find((c) => c.id === id);
    if (!card) return;
    handledOpenAt = at;
    if (params.now) startNow(card);
    else select(card, { startOpen: Boolean(params.start) });
  }, [params.edit, params.start, params.at, params.now, board, userProjects]);

  const addTo = (column: string) => {
    // 빈 카드를 먼저 만들어 두어야 첨부·세션 시작·예약을 바로 쓸 수 있다. 아무것도 쓰지 않고 떠나면 지운다.
    if (adding.isPending) return;
    const before = new Set(query.data?.cards.map((c) => c.id));
    adding.mutate(
      { title: NEW_CARD_TITLE, column },
      {
        onSuccess: (board) => {
          // 기다리는 사이 서버가 만든 세션 카드를 새 카드로 잡지 않게 제목으로 좁힌다.
          const card = board.cards.find((c) => !before.has(c.id) && c.title === NEW_CARD_TITLE);
          if (card) select(card, { isNew: true });
        },
      },
    );
  };
  /** 새 카드를 떠날 때 비어 있으면 지운다. 비었는지는 서버가 지우기 직전에 본다. */
  const discard = (id: string) => {
    if (reopened.current === id) return void (reopened.current = null);
    if (client.isMutating({ mutationKey: [ATTACHING, id] })) return;
    removing.mutate({ id, ifEmpty: true });
  };
  const close = () => {
    setOpenedId(null);
    setPickedId(null);
  };
  const detail = shownCard ? (
    <CardDetail
      key={`${shownCard.id}:${mode.seq}`}
      card={shownCard}
      columns={columns}
      theme={theme}
      compact={compact}
      navigation={navigation}
      picked={openedId === shownCard.id}
      isNew={mode.newId === shownCard.id}
      startOpen={mode.startId === shownCard.id}
      // 시작은 「글 저장 → 세션 시작」 두 단계라 둘 중 하나라도 돌면 다시 누르지 못하게 한다.
      starting={starting.isPending || preparing.isPending}
      headRight={
        <View style={{ flexDirection: "row", gap: SPACE[1] }}>
          <IconAction theme={theme} icon="Ellipsis" drawn accessibilityLabel="카드 메뉴" onPress={(rect) => openMenu(shownCard, rect)} />
          {side !== null && (!always || mode.newId === shownCard.id) ? <IconAction theme={theme} icon="X" drawn accessibilityLabel="내용 닫기" onPress={close} /> : null}
        </View>
      }
      onPatch={(patch) => updating.mutate({ id: shownCard.id, ...patch })}
      onDiscard={() => discard(shownCard.id)}
      onMove={(column) => moving.mutate({ id: shownCard.id, column })}
      onPickProject={(projectId) => assignProject({ cardId: shownCard.id, projectId }).then(settle.onSuccess, fail)}
      onOpen={(session) => openCardSession(shownCard, session)}
      onReopen={(agentId) => reopening.mutate(agentId)}
      onStart={(patch, input) => {
        preparing.mutate({ id: shownCard.id, ...patch }, { onSuccess: () => starting.mutate({ cardId: shownCard.id, ...input }) });
      }}
      onSchedule={(patch, start) => updating.mutate({ id: shownCard.id, ...patch }, { onSuccess: () => void scheduleStart(shownCard.id, start) })}
      onDelete={() => {
        removing.mutate({ id: shownCard.id });
        close();
      }}
      onClose={close}
    />
  ) : null;

  return (
    <View ref={rootRef} onLayout={onLayout} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <ListDetail
        theme={theme}
        compact={compact}
        fill
        board
        toolbar={() => (
          <>
            <View style={{ justifyContent: "center", width: compact ? "100%" : 260 }}>
              <FieldInput theme={theme} compact={compact} value={search} onChangeText={setSearch} placeholder="카드 검색" accessibilityLabel="카드 검색" style={{ paddingLeft: SPACE[8] }} />
              <View pointerEvents="none" style={{ position: "absolute", left: SPACE[3] }}>
                <Icon name="Search" size={16} color={theme.colors.foregroundMuted} />
              </View>
            </View>
            {projects.length > 1 ? (
              <Segmented theme={theme} compact={compact} value={project} options={[{ value: "all", label: "전체" }, ...projects.map((p) => ({ value: p, label: p }))]} onChange={setProject} />
            ) : null}
            <View style={{ flex: 1 }} />
            {needAnswer.length > 0 ? <StateText theme={theme} tone="warning" icon="MessageCircleQuestion" label={`답이 필요한 세션 ${needAnswer.length}`} /> : null}
            {attention.length > 0 ? <StateText theme={theme} tone="success" icon="BellRing" label={`확인이 필요한 세션 ${attention.length}`} /> : null}
            {running.length > 0 ? <StateText theme={theme} tone="running" icon={RUNNING_ICON} label={`실행 중 ${running.length}`} /> : null}
          </>
        )}
        list={
          board ? (
            <Kanban
              theme={theme}
              padding={compact ? SPACE[3] : SPACE[6]}
              columns={columns}
              items={visible}
              getId={getId}
              getColumn={getColumn}
              onMove={onMove}
              startAt={compact || width < 900 ? "doing" : undefined}
              reveal={shownCard && !always ? shownCard.column : null}
              renderCard={(card, dragging) => (
                <WorkCard
                  card={card}
                  theme={theme}
                  compact={compact || TOUCH}
                  dragging={dragging}
                  selected={card.id === shownCard?.id}
                  navigation={navigation}
                  onSelect={(c) => select(c)}
                  onOpen={openCardSession}
                  onMenu={openMenu}
                />
              )}
              renderFooter={(column) => (
                <View style={{ gap: SPACE[1] }}>
                  {column.id === "done" && hiddenDone > 0 ? (
                    <Button
                      theme={theme}
                      compact={compact}
                      size="sm"
                      variant="ghost"
                      icon={showOldDone ? "EyeOff" : "History"}
                      label={showOldDone ? "지난 카드 숨기기" : `${DONE_RECENT_DAYS}일 지난 카드 ${hiddenDone}개 보기`}
                      onPress={() => setShowOldDone((v) => !v)}
                    />
                  ) : null}
                  <AddCard theme={theme} compact={compact} onAdd={() => addTo(column.id)} />
                </View>
              )}
            />
          ) : (
            <Empty theme={theme} text={query.error ? `보드를 못 읽었습니다: ${String(query.error)}` : "불러오는 중..."} />
          )
        }
        detail={detail}
        detailKey={shownCard?.id ?? null}
        open={open}
        onBack={() => setOpenedId(null)}
      />
      {/* 팝오버는 화면 루트 기준으로 띄운다. */}
      {menu ? (
        <CardMenu
          card={menu.card}
          anchor={menu.anchor}
          compact={compact}
          columns={columns}
          theme={theme}
          onClose={() => setMenu(null)}
          onMove={(column) => {
            setMenu(null);
            moving.mutate({ id: menu.card.id, column });
          }}
          onEdit={() => {
            setMenu(null);
            select(menu.card);
          }}
          onStartSession={(now) => {
            setMenu(null);
            if (now) startNow(menu.card);
            else select(menu.card, { startOpen: true });
          }}
          onOpenSession={(session) => {
            setMenu(null);
            navigation?.openAgent({ agentId: session.id, serverId: session.hostId });
          }}
          onReopenSession={(agentId) => {
            setMenu(null);
            reopening.mutate(agentId);
          }}
          onArchiveSession={(agentId) => {
            setMenu(null);
            archiving.mutate(agentId);
          }}
          onDelete={() => {
            setMenu(null);
            removing.mutate({ id: menu.card.id });
          }}
        />
      ) : null}
    </View>
  );
}
