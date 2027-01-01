import type { PluginTheme } from "@getpaseo/plugin";
import {
  useRpc,
  useSettings,
  useWorkspace,
  useWorkspaceLayout,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { ProjectIcon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useAgents, useProjects, useTerminals, useWorkspaces } from "./core/hosts";
import {
  archiveSession,
  clearAttention,
  completeWork,
  DELETED_COLUMN,
  isRoutineLabels,
  moveCard,
  openRepoProject,
  prepareOtherDir,
  openSession,
  removeCard,
  sidebarSettings,
  unarchiveSession,
  type Board,
  type BoardCard,
  type PrInfo,
  formatResumeAt,
} from "../shared/contracts";
import { pathWithin } from "../shared/paths";
import type { Subagent } from "../shared/activity";
import { CardMenu, SectionsMenu, SessionMenu, type MenuAnchor } from "./card-menu";
import { useHoverPreview } from "./hover-preview";
import { findPlanRow, markArchived, useActivity, useFileChanges, useIsUnarchived, usePending, usePlans, usePrs, useSubagents } from "./data";
import { mountNavTiles } from "./nav-launch";
import { NavTiles } from "./nav-tiles";
import { openCardEditor, openScreen } from "./screens";
import { PrBlock, prCompactLabel, prOverall, prSummary, shownPrs } from "./pr";
import { cardProjectName, projectValue, startProjects, useUserProjects } from "./projects";
import { formatAt, scheduleLabel } from "./schedule-start";
import { openSubagentTab, ROUTINES_UNREAD_KEY, SUBAGENT_PANEL, useRoutineRuns, useSession, type SessionInfo } from "./session";
import { groupItems, TURN_STATES, type AgentStates, type Hold, type LiveGroup, type SidebarItem, type StateKey } from "./sidebar-groups";
import { agentState, ago, Button, COLUMN_ICON, font, Icon, RADIUS, runningColor, SPACE, titleColor, toneColor, TOUCH, useAgo, useElapsed, useMidnight, useStableTheme, WEIGHT } from "./ui";
import { CAN_CHAT, DockedChat } from "./ask-dock";
import { contextMenuProps, holdReleaseProps, holdsFocus, isKeyboardFocus, isMouseClick, isPlainMouseDown, setQuoteTheme, watchPointerLeft, type TouchHold } from "./web";
import { holdTyping } from "./web-typing";
import { useBoard } from "./work-board";
import { AgentIndexProvider, useChildRefs, useHasMainSession } from "./agent-index";
import { openingChildSession } from "./parent-chat";

type Navigation = PluginSidebarViewProps["navigation"];

/** 하위 세션 한 단계 들여쓰기. 부모 아이콘 가운데에서 내려온 선이 꺾여 들어갈 자리를 둔다. */
const CHILD_INDENT = SPACE[6];
/** 줄 앞 아이콘 크기와 소속 선 굵기·꺾임 반경. */
const ROW_ICON = 14;
/** 줄 첫 줄(제목)의 가운데 y. 두 줄 행에서도 아이콘·선·버튼이 제목 높이에 선다. */
const ROW_CENTER = 16;
const TREE_LINE = 1;
/** 이보다 좁은 사이드바(창 폭 600 근처)에서는 줄에 제목과 가장 급한 메타만 남긴다. */
const SLIM_WIDTH = 250;
/** 메인 세션(카드) 줄 사이 간격. 하위 세션 줄은 붙여 그린다. */
const ROW_GAP = SPACE[1];
/** 사이드바 내용의 좌우 바깥 여백. 묶음과 줄은 따로 바깥 여백을 두지 않는다. 자리를 차지하는 스크롤바(11px)보다 넓어야 한다. */
const GUTTER = SPACE[3];
/**
 * 스크롤바가 생기면 그 폭만큼 오른쪽 여백을 줄여 내용 폭을 그대로 둔다(웹·데스크톱). 100cqw 는 스크롤바를 포함한 폭(바깥 View),
 * 100% 는 뺀 폭이라 차이가 스크롤바 폭이다. 겹쳐 뜨는 스크롤바(맥 트랙패드)는 차이가 0 이다.
 */
const GUTTER_BOX = (Platform.OS === "web" ? { containerType: "inline-size" } : null) as object | null;
const GUTTER_RIGHT = (Platform.OS === "web" ? { paddingRight: `calc(${GUTTER}px - (100cqw - 100%))` } : null) as object | null;
const TREE_RADIUS = 8;
/** 소속 선 진하기: foregroundMuted 를 바탕(surface0)에 이 비율로 섞은 불투명 색(테마 border 보다 한 단계 진하게). */
const TREE_MIX = 0.28;

function rgbOf(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as [number, number, number];
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** a 위에 b 를 비율 t 로 섞은 불투명 색. 색을 읽지 못하면 fallback. */
function mix(a: string, b: string, t: number, fallback: string) {
  const from = rgbOf(a);
  const to = rgbOf(b);
  if (!from || !to) return fallback;
  return `rgb(${from.map((v, i) => Math.round(v + (to[i] - v) * t)).join(", ")})`;
}

/** 소속 선 색. 반투명 선은 겹친 곳만 두 번 깔려 얼룩지므로 미리 섞은 불투명 색을 쓴다. */
const treeColor = (theme: PluginTheme) => mix(theme.colors.surface0, theme.colors.foregroundMuted, TREE_MIX, theme.colors.border);

/** 하위 세션 소속 선(유튜브 댓글 식). parent: 아이콘 아래로 내려가는 선, child: 꺾임 + 다음 형제로 이어지는 선, last: 꺾임만. */
type TreeRole = "parent" | "child" | "last";

function TreeLines({ role, indent, color }: { role: TreeRole; indent: number; color: string }) {
  const iconLeft = SPACE[2] + indent * CHILD_INDENT;
  // 부모 줄은 자기 아이콘 가운데, 하위 줄은 한 단계 위(부모) 아이콘 가운데에 세로선이 선다.
  const lineX = (role === "parent" ? iconLeft : iconLeft - CHILD_INDENT) + ROW_ICON / 2 - TREE_LINE / 2;
  if (role === "parent") {
    return (
      <View
        pointerEvents="none"
        style={{ position: "absolute", left: lineX, top: ROW_CENTER + ROW_ICON / 2 + 2, bottom: 0, width: TREE_LINE, backgroundColor: color }}
      />
    );
  }
  return (
    <>
      {role === "child" ? (
        // 꺾임선의 세로 부분과 이어지게 꺾임이 시작되는 지점부터 아래로 잇는다.
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: lineX, top: ROW_CENTER - TREE_RADIUS, bottom: 0, width: TREE_LINE, backgroundColor: color }}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: lineX,
          top: 0,
          height: ROW_CENTER,
          width: iconLeft - 4 - lineX,
          borderLeftWidth: TREE_LINE,
          borderBottomWidth: TREE_LINE,
          borderBottomLeftRadius: TREE_RADIUS,
          borderColor: color,
        }}
      />
    </>
  );
}
type Measurable = View & { measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void };


/* ---------- 줄 ---------- */

/** ⋯ 버튼의 화면 좌표(page). 팝오버를 그 아래(공간이 없으면 위)에 붙인다. */
export interface TriggerRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 우클릭 자리(크기 0). 메뉴 왼쪽 끝을 이 x 에 맞춘다. */
  pointer?: boolean;
}

function measureTrigger(view: View | null, done: (rect: TriggerRect) => void) {
  (view as Measurable | null)?.measureInWindow((x, y, width, height) => done({ x, y, width, height }));
}

/** 줄 위에 뜨는 빠른 동작(읽음·완료). */
interface QuickAction {
  icon: string;
  label: string;
  accessibilityLabel: string;
  onPress(): void;
}

/* ---------- 줄이 저마다 구독하는 값 ---------- */

/** 값 하나. props 로 넘기면 모든 줄이 다시 그려지므로, 줄이 자기에게 필요한 만큼만 골라 구독한다. */
class ValueStore<T> {
  private listeners = new Set<() => void>();
  constructor(private value: T) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get = () => this.value;

  set(value: T) {
    if (value === this.value) return;
    this.value = value;
    for (const listener of this.listeners) listener();
  }
}

/** value 를 담은 저장소. 그린 뒤에 알리므로 구독한 줄은 화면에 나타나기 전에 이어서 다시 그려진다. */
function useValueStore<T>(value: T): ValueStore<T> {
  const [store] = useState(() => new ValueStore(value));
  useLayoutEffect(() => store.set(value), [store, value]);
  return store;
}

const useStoreValue = <T, V extends string | number | boolean>(store: ValueStore<T>, pick: (value: T) => V): V => useSyncExternalStore(store.subscribe, () => pick(store.get()));

/** 열어 둔 세션. 세션을 옮기면 떠난 줄과 새로 연 줄만 다시 그린다. */
const ActiveAgentContext = createContext(new ValueStore<AgentRef | null>(null));
/** 보고 있는 서브에이전트 탭의 도구 호출 id. */
const ActiveSubagentContext = createContext(new ValueStore<string | null>(null));
/** 메인 세션 줄과 그 하위 줄이 「내 차례」 판 위에 있는지. */
const RaisedContext = createContext(new ValueStore(false));
const ON_PANEL = new ValueStore(true);

function RowFrame({
  theme,
  compact,
  selected,
  indent = 0,
  icon,
  iconColor,
  title,
  accessibilityLabel,
  onPress,
  pressDown = null,
  onMenu,
  meta,
  second,
  secondLines = 2,
  tint,
  quick,
  peek,
  tree,
  preview,
  children,
}: {
  theme: PluginTheme;
  compact: boolean;
  selected: boolean;
  indent?: number;
  icon: string;
  iconColor: string;
  title: string;
  /** 하위 세션 소속 선. 없으면 그리지 않는다. 중간 단계 세션은 child·last 와 parent 를 같이 받는다. */
  tree?: TreeRole[];
  accessibilityLabel: string;
  onPress(): void;
  /** 누르면 열리는 세션 id. 있으면 마우스 왼쪽 버튼은 누를 때 바로 onPress 를 부른다(내장 사이드바 줄과 같다). 터치·펜·키보드·수식 키 클릭은 뗄 때 부른다. */
  pressDown?: string | null;
  onMenu?(rect: TriggerRect): void;
  /** 오른쪽 메타(시간·PR 등). 넓은 화면은 hover 때 버튼들이 이 자리에 겹쳐 뜬다(레이아웃이 움직이지 않게). */
  meta?: ReactNode;
  /** 제목 아래 최대 두 줄(진행 요약. 내 차례 줄은 프로젝트·상태·PR 도 함께). */
  second?: ReactNode;
  /** 자주 바뀌는 글은 한 줄로 고정해 아래 줄들이 오르내리지 않게 한다. */
  secondLines?: 1 | 2;
  /** 답·에러 줄 바탕에 옅게 섞을 상태 색. */
  tint?: string | null;
  quick?: QuickAction | null;
  /** 줄을 그 자리에서 펼친다. */
  peek?: { open: boolean; onToggle(): void };
  /** 호버 카드로 미리 볼 세션 id. 없으면 카드를 띄우지 않는다. */
  preview?: string | null;
  /** 펼친 내용. */
  children?: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const menuRef = useRef<View>(null);
  // 이미 열어 둔 세션(선택된 줄)과 펼친 줄은 내용이 보이므로 카드를 띄우지 않는다.
  const hover = useHoverPreview({ agentId: preview, theme, enabled: !compact && !selected && !peek?.open });
  const press = () => {
    hover.close();
    onPress();
  };
  // 마지막 누름을 누를 때 이미 처리했는지. 뗄 때 또 부르지 않는다.
  const pressed = useRef(false);
  const inside = useRef(false);
  const hold = useRef<TouchHold | null>(null);
  const leave = () => {
    if (!inside.current) return;
    inside.current = false;
    setHovered(false);
    hover.leave();
  };
  useEffect(() => (hovered ? watchPointerLeft(hover.ref.current, leave) : undefined), [hovered]);
  // 터치·좁은 폭은 hover 가 없으므로 버튼을 늘 보인다(design.md §12 isHovered || isTouchPlatform).
  const showActions = compact || hovered || focused;
  const lit = hovered || focused || peek?.open;
  // 「내 차례」 판(surface1) 위의 줄은 hover·선택·상태 바탕을 한 단계 진하게 한다. 바탕을 칠하는 줄만 판이 바뀔 때 다시 그린다.
  const raised = useStoreValue(useContext(RaisedContext), (on) => on && Boolean(tint || selected || lit));
  const base = raised ? theme.colors.surface1 : theme.colors.surface0;
  const lifted = raised ? theme.colors.surface2 : theme.colors.surface1;
  const rest = tint ? mix(base, tint, 0.12, base) : base;
  // 버튼이 보이는 줄은 줄 전체를 칠한다. 사이드바 바탕색은 테마마다 surface0 과 달라, 버튼 바탕만 칠하면 상자로 드러난다.
  const background = selected
    ? raised
      ? mix(theme.colors.surface2, theme.colors.foreground, 0.08, theme.colors.surface2)
      : theme.colors.surface2
    : lit
      ? tint
        ? mix(lifted, tint, 0.12, lifted)
        : lifted
      : rest;
  const buttons = (peek ? 1 : 0) + (onMenu ? 1 : 0);
  const menuAt = onMenu && ((p: { x: number; y: number }) => onMenu({ ...p, width: 0, height: 0, pointer: true }));
  return (
    <View
      // 봇(bot 플러그인)이 이 세션의 줄 옆으로 날아올 때 찾는 이름.
      testID={pressDown ? `session-row-${pressDown}` : undefined}
      style={{ borderRadius: RADIUS.lg, backgroundColor: tint || selected || lit ? background : "transparent", overflow: "hidden" }}
    >
      {/* 줄 전체가 누르기 영역이고 버튼들만 따로 동작한다(버튼을 Pressable 안에 중첩하지 않는다). */}
      <View
        ref={hover.ref}
        {...contextMenuProps(menuAt)}
        // 마우스로 누른 뒤 남은 포커스로는 버튼을 띄우지 않는다(키보드로 옮긴 포커스만).
        onFocus={(e) => setFocused(isKeyboardFocus(e.target))}
        onBlur={() => setFocused(false)}
        onPointerEnter={() => {
          inside.current = true;
          setHovered(true);
          hover.enter();
        }}
        onPointerLeave={leave}
        // 새 누름마다 앞 기록을 지운다(⌃·⌥ 누름은 onPressIn 이 오지 않는다).
        onPointerDown={() => (pressed.current = false)}
      >
        {tree?.map((role) => <TreeLines key={role} role={role} indent={indent} color={treeColor(theme)} />)}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected }}
          accessibilityLabel={accessibilityLabel}
          // RN Web 은 누름을 50ms 늦게 알린다. 누를 때 여는 줄은 기다리지 않는다(RN 타입에 없는 prop).
          {...((pressDown && !compact ? { delayPressIn: 0 } : null) as object | null)}
          onPressIn={(e) => {
            pressed.current = pressDown !== null && !compact && isPlainMouseDown(e.nativeEvent);
            if (!pressed.current) return;
            // 세션이 열리는 동안 친 글은 그 세션 작성창에 넣는다. 받을 칸이 잡은 포커스를 이 누름이 줄로 가져오지 않게 막는다.
            if (pressDown && holdTyping(pressDown, selected)) e.preventDefault();
            press();
          }}
          onPress={(e) => {
            // 줄 밖에서 떼는 등 onPress 없이 끝난 누름의 기록이 남아 있을 수 있어, 마우스로 한 click 만 건너뛴다.
            if (!pressed.current || !isMouseClick(e.nativeEvent)) press();
          }}
          {...holdReleaseProps(menuAt, hold)}
          style={{
            minHeight: compact ? 44 : 32,
            paddingVertical: SPACE[1.5],
            paddingLeft: SPACE[2] + indent * CHILD_INDENT,
            paddingRight: SPACE[2],
          }}
        >
          {/* 늘 보이는 버튼 자리는 제목 줄만 비운다. 둘째 줄은 끝까지 쓴다. */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: 20, marginRight: compact ? buttons * 40 - SPACE[1] : 0 }}>
            <Icon name={icon} size={ROW_ICON} color={iconColor} />
            <Text numberOfLines={1} style={{ flex: 1, color: titleColor(theme), fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>
              {title}
            </Text>
            {meta ? <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1.5], opacity: showActions && !compact ? 0 : 1 }}>{meta}</View> : null}
          </View>
          {second ? (
            <Text
              numberOfLines={secondLines}
              style={{ marginLeft: ROW_ICON + SPACE[2], marginTop: 2, color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 }}
            >
              {second}
            </Text>
          ) : null}
        </Pressable>
        {quick || peek || onMenu ? (
          <View
            pointerEvents={showActions ? "box-none" : "none"}
            style={{
              position: "absolute",
              right: SPACE[1],
              // 버튼 가운데를 제목 줄(ROW_CENTER)에 맞춘다.
              top: ROW_CENTER - (compact ? 18 : 12),
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              paddingLeft: SPACE[2],
              borderRadius: RADIUS.md,
              // 긴 제목 위에 겹치므로 줄 바탕과 같은 불투명 색을 깐다.
              backgroundColor: compact ? "transparent" : background,
              opacity: showActions ? 1 : 0,
            }}
          >
            {quick && !compact ? <RowButton theme={theme} compact={compact} icon={quick.icon} label={quick.label} accessibilityLabel={quick.accessibilityLabel} onPress={() => (hover.close(), quick.onPress())} /> : null}
            {onMenu ? (
              <RowButton
                theme={theme}
                compact={compact}
                buttonRef={menuRef}
                icon="Ellipsis"
                accessibilityLabel="메뉴"
                onPress={() => {
                  hover.close();
                  measureTrigger(menuRef.current, (rect) => onMenu(rect));
                }}
              />
            ) : null}
            {peek ? (
              <RowButton
                theme={theme}
                compact={compact}
                icon={peek.open ? "ChevronUp" : "ChevronDown"}
                accessibilityLabel={`${title}, ${peek.open ? "접기" : "펼쳐 보기"}`}
                expanded={peek.open}
                onPress={() => (hover.close(), peek.onToggle())}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {/* 카드는 위 View 밖에 둔다. 안에 두면 카드가 받은 포커스·포인터 이벤트가 React 트리로 올라와, 카드가 닫힌 뒤에도 줄이 강조된 채 남는다. */}
      {hover.card}
      {children}
    </View>
  );
}

function RowButton({
  theme,
  compact,
  icon,
  label,
  accessibilityLabel,
  expanded,
  buttonRef,
  onPress,
}: {
  theme: PluginTheme;
  compact: boolean;
  icon: string;
  label?: string;
  accessibilityLabel: string;
  expanded?: boolean;
  buttonRef?: React.RefObject<View | null>;
  onPress(): void;
}) {
  const size = compact ? 36 : 24;
  return (
    <Pressable
      ref={buttonRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        minWidth: size,
        height: size,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: SPACE[1],
        paddingHorizontal: label ? SPACE[1.5] : 0,
        borderRadius: RADIUS.md,
        backgroundColor: hovered ? mix(theme.colors.surface2, theme.colors.foreground, 0.14, theme.colors.surface2) : "transparent",
      })}
    >
      <Icon name={icon} size={compact ? 18 : 14} color={theme.colors.foreground} />
      {label ? <Text style={{ color: theme.colors.foreground, fontSize: font(theme).meta }}>{label}</Text> : null}
    </Pressable>
  );
}

/** 묶음마다 처음 그리는 줄 수. 카드·세션이 수백 개여도 사이드바가 늦게 뜨지 않게 하고, 나머지는 「더 보기」로 늘린다. */
const SECTION_PAGE = 50;

function MoreRow({ theme, raised, rest, onPress }: { theme: PluginTheme; raised: boolean; rest: number; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        paddingVertical: SPACE[1.5],
        paddingLeft: (raised ? SPACE[1] : 0) + SPACE[2] + ROW_ICON + SPACE[2],
        borderRadius: RADIUS.md,
        backgroundColor: hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${rest}개 더 보기`}</Text>
    </Pressable>
  );
}

function Meta({ theme, text, icon, color }: { theme: PluginTheme; text?: string; icon?: string; color?: string }) {
  const tint = color ?? theme.colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      {icon ? <Icon name={icon} size={12} color={tint} /> : null}
      {text ? <Text style={{ color: tint, fontSize: font(theme).meta }}>{text}</Text> : null}
    </View>
  );
}

/** 「3분 전」. 시간이 지나면 이 글자만 다시 그린다. */
function AgoMeta({ theme, at }: { theme: PluginTheme; at: string }) {
  return <Meta theme={theme} text={useAgo(at)} />;
}

/** 도는데 아직 알려 줄 일이 없을 때 둘째 줄 자리를 지키는 글. */
const STARTING = "시작하는 중";
/** 하위 세션이 이보다 많으면 줄마다 지금 하는 일을 보이지 않는다. */
const MAX_TOLD = 3;

/** 도는 턴이 시작된 뒤 지난 시간. */
function ElapsedMeta({ theme, since }: { theme: PluginTheme; since: string }) {
  return <Meta theme={theme} text={useElapsed(since)} />;
}

/** 세션 하나(하위 세션 줄). 그 세션의 하위 세션도 한 단계 더 들여 아래에 붙인다(깊이 제한 없음). */
// 안쪽 함수 이름이 AgentRow 면 아래의 <AgentRow> 가 memo 를 거치지 않은 자신을 가리킨다.
const AgentRow = memo(function AgentRowBody({
  reference,
  theme,
  compact,
  indent,
  quiet,
  tree,
  onOpen,
  onMenu,
}: {
  reference: AgentRef;
  theme: PluginTheme;
  compact: boolean;
  indent: number;
  /** 형제가 많으면 지금 하는 일을 줄마다 보이지 않는다(호버 카드에서 본다). */
  quiet: boolean;
  tree: "child" | "last";
  onOpen(ref: AgentRef, session: SessionInfo | null): void;
  onMenu(agentId: string, rect: TriggerRect): void;
}) {
  const session = useSession(reference.id);
  const doing = useActivity(reference.id);
  const isUnarchived = useIsUnarchived();
  const children = useChildRefs(reference.id, isUnarchived);
  const subagents = useSubagents(reference.id);
  const hasKids = children.length + subagents.length > 0;
  const selected = useStoreValue(useContext(ActiveAgentContext), (ref) => ref?.key === reference.key);
  if (!session) return null;
  // 형제가 더 남은 줄(child)은 상위 세로선이 자기 하위 줄들을 지나 다음 형제까지 이어져야 한다.
  const lineX = SPACE[2] + (indent - 1) * CHILD_INDENT + ROW_ICON / 2 - TREE_LINE / 2;
  return (
    <View>
      {tree === "child" && hasKids ? (
        <View pointerEvents="none" style={{ position: "absolute", left: lineX, top: 0, bottom: 0, width: TREE_LINE, backgroundColor: treeColor(theme) }} />
      ) : null}
      <RowFrame
        theme={theme}
        compact={compact}
        selected={selected}
        indent={indent}
        tree={[tree, ...(hasKids ? (["parent"] as const) : [])]}
        icon={session.state.icon}
        iconColor={toneColor(theme, session.state.tone)}
        title={session.title}
        preview={session.id}
        accessibilityLabel={`${session.title}, ${session.state.label}`}
        onPress={() => onOpen(reference, session)}
        pressDown={session.id}
        onMenu={(rect) => onMenu(session.id, rect)}
        meta={
          <>
            {session.scheduled ? <Meta theme={theme} icon="CalendarClock" text="일정" /> : null}
            {doing && !session.pending ? <ElapsedMeta theme={theme} since={doing.since} /> : <AgoMeta theme={theme} at={session.lastActivityAt} />}
          </>
        }
        second={doing && !quiet && !session.pending ? (doing.text ?? STARTING) : null}
        secondLines={1}
      />
      <ChildRows refs={children} subagents={subagents} theme={theme} compact={compact} indent={indent + 1} onOpen={onOpen} parent={session} onOpenParent={() => onOpen(reference, session)} onMenu={onMenu} />
    </View>
  );
});

/** 세션 줄 아래에 붙는 하위 세션과, 그 세션이 Agent 도구로 띄워 지금 도는 서브에이전트. */
function ChildRows({
  refs,
  subagents,
  theme,
  compact,
  indent,
  onOpen,
  parent,
  onOpenParent,
  onMenu,
}: {
  refs: readonly AgentRef[];
  subagents: readonly Subagent[];
  theme: PluginTheme;
  compact: boolean;
  indent: number;
  onOpen(ref: AgentRef, session: SessionInfo | null): void;
  /** 서브에이전트를 띄운 세션. 화면 세션 목록에 없으면 null. */
  parent: SessionInfo | null;
  onOpenParent(): void;
  onMenu(agentId: string, rect: TriggerRect): void;
}) {
  const count = refs.length + subagents.length;
  const quiet = count > MAX_TOLD;
  const viewing = useStoreValue(useContext(ActiveSubagentContext), (id) => subagents.findIndex((sub) => sub.toolUseId !== null && sub.toolUseId === id));
  /** 띄운 세션으로 간 뒤 그 위에 서브에이전트 대화 탭을 연다. */
  const openSubagent = (sub: Subagent) => {
    onOpenParent();
    if (parent && sub.toolUseId) openSubagentTab({ workspaceId: parent.workspaceId, parentAgentId: parent.id, subagentId: sub.toolUseId });
  };
  const treeAt = (i: number) => (i === count - 1 ? "last" : "child");
  return (
    <>
      {refs.map((ref, i) => (
        <AgentRow key={ref.key} reference={ref} theme={theme} compact={compact} indent={indent} quiet={quiet} tree={treeAt(i)} onOpen={onOpen} onMenu={onMenu} />
      ))}
      {subagents.map((sub, i) => (
        <RowFrame
          key={sub.id}
          theme={theme}
          compact={compact}
          selected={i === viewing}
          indent={indent}
          tree={[treeAt(refs.length + i)]}
          icon="Bot"
          iconColor={runningColor(theme)}
          title={sub.title}
          accessibilityLabel={`${sub.title}, 서브에이전트 진행 중`}
          onPress={() => openSubagent(sub)}
          meta={<ElapsedMeta theme={theme} since={sub.since} />}
          second={quiet ? null : (sub.text ?? STARTING)}
          secondLines={1}
        />
      ))}
    </>
  );
}

/** 터미널에서 실행한 claude CLI 가 입력을 기다리는 워크스페이스. 누르면 그 터미널로 가고, 포커스가 가면 Paseo 가 대기 표시를 지운다. */
function TerminalWaitRow({ reference, theme, compact, navigation }: { reference: WorkspaceRef; theme: PluginTheme; compact: boolean; navigation: Navigation }) {
  const ws = useWorkspace(reference, (w) => ({ name: w.title ?? w.name, project: w.projectDisplayName }));
  const terminals = useTerminals({ where: (t) => t.workspace.id === reference.id && !t.isScript });
  const color = theme.colors.statusWarning;
  return (
    <RaisedContext.Provider value={ON_PANEL}>
      <RowFrame
        theme={theme}
        compact={compact}
        selected={false}
        tint={color}
        icon="SquareTerminal"
        iconColor={color}
        title={ws?.name ?? ""}
        accessibilityLabel={`${ws?.name ?? ""}, 터미널 입력 대기`}
        onPress={() => (terminals[0] ? navigation.openTerminal(terminals[0]) : navigation.openWorkspace(reference))}
        second={joinParts(theme, [ws?.project, <Text key="state" style={{ color }}>터미널 입력 대기</Text>])}
      />
    </RaisedContext.Provider>
  );
}

/** 조각들을 가운뎃점으로 잇는다(빈 조각은 뺀다). */
function joinParts(theme: PluginTheme, parts: ReactNode[]): ReactNode {
  const shown = parts.filter(Boolean);
  if (!shown.length) return null;
  return shown.map((part, i) => (
    <Text key={i}>
      {i ? <Text style={{ color: theme.colors.foregroundMuted }}> · </Text> : null}
      {part}
    </Text>
  ));
}

/** 줄 하나에 보일 대표 PR. 머지·닫힘만 남았으면 첫 PR. */
function PrText({ theme, prs }: { theme: PluginTheme; prs: readonly PrInfo[] }) {
  const first = shownPrs(prs).shown[0];
  if (!first) return null;
  return (
    <Text>
      <Text style={{ color: toneColor(theme, prOverall(first).tone) }}>{prCompactLabel(first)}</Text>
      {prs.length > 1 ? ` 외 ${prs.length - 1}` : ""}
    </Text>
  );
}

interface RowActions {
  onOpen(ref: AgentRef, session: SessionInfo | null): void;
  onOpenHidden(agentId: string): void;
  onCardMenu(card: BoardCard, rect: TriggerRect): void;
  onSessionMenu(agentId: string, rect: TriggerRect): void;
  onRoutineMenu(routine: { id: string; name: string }, rect: TriggerRect): void;
  onRead(agentId: string): void;
  onComplete(item: SidebarItem, title: string): void;
  /** 줄을 그 자리에서 펼치거나 접는다. */
  onPeek(key: string): void;
}

interface ItemRowProps {
  item: SidebarItem;
  /** 칸 탭에서 그리는 카드면 null. */
  group: LiveGroup | null;
  theme: PluginTheme;
  compact: boolean;
  /** 사이드바가 아주 좁다. 제목이 사라지지 않게 오른쪽 메타를 줄인다. */
  slim: boolean;
  peeked: boolean;
  actions: RowActions;
}

/** 묶음의 줄 하나: 보드 카드·보드 밖 세션·루틴 실행. 내 차례면 판 위에 크게, 나머지는 흐리게 그린다. 진행 요약은 어느 묶음이든 제목 아래에 보인다. */
const ItemRow = memo(function ItemRow({
  item,
  group,
  theme,
  compact,
  slim,
  peeked,
  actions,
}: ItemRowProps) {
  const { card, routine } = item;
  const agentId = item.ref?.id ?? routine?.run.id ?? card?.sessionId ?? null;
  const session = useSession(agentId);
  const doing = useActivity(agentId);
  // 세션이 보관되면 살아 있는 목록에서 빠지므로 카드에 적어 둔 PR 기록을 쓴다.
  const prs = usePrs(session?.prUrls ?? card?.prUrls);
  const plans = usePlans().data?.plans;
  const plan = useMemo(() => findPlanRow(plans, { id: agentId ?? "", labels: {} }), [plans, agentId]);
  const isUnarchived = useIsUnarchived();
  const children = useChildRefs(agentId, isUnarchived);
  const subagents = useSubagents(agentId);
  const projects = useUserProjects().data;

  const turn = group === "turn";
  const unread = Boolean(routine?.run.requiresAttention);
  const title = routine?.name ?? (card && !(card.autoTitle && session) ? card.title : session?.title) ?? "";
  const project = routine ? "루틴" : card ? cardProjectName(card, projects) : session?.repo;
  // 보관 안 됐는데 화면 세션 목록에 없는 세션(일정 실행처럼 숨은 워크스페이스).
  const hidden = !session && Boolean(card?.sessionId) && card?.archived === false;
  const icon = session ? session.state.icon : unread ? "BellRing" : routine ? "CalendarClock" : hidden ? "MessageSquare" : card?.sessionId ? "Archive" : "StickyNote";
  const iconColor = session ? toneColor(theme, session.state.tone) : unread ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
  const label = session?.state.label ?? (unread ? "확인 필요" : null);
  const open = () => {
    if (item.ref) actions.onOpen(item.ref, session);
    // 화면 세션 목록에 없는 세션(숨은·보관된 세션)은 앱 안 이동 대신 데스크톱 앱에서 연다. 보관된 세션은 보관을 풀지 않고
    // 열고, 이어 하려면 Paseo 하단의 보관 해제 버튼을 누른다.
    else if (agentId) actions.onOpenHidden(agentId);
    else if (card) openCardEditor(card.id);
  };

  const canRead = agentId !== null && !session?.pending && (unread || (session?.state.section === "attention" && session.state.tone === "success"));
  // 쉬는 세션만 바로 끝낸다. 돌고 있거나 하위 세션이 도는 세션은 ⋯ 메뉴에서 한다.
  const canComplete = !routine && group !== null && Boolean(session ? session.state.section === "idle" && group !== "run" : card?.sessionId);
  const read = canRead && agentId ? () => actions.onRead(agentId) : null;
  const complete = canComplete ? () => actions.onComplete(item, title) : null;
  const quick: QuickAction | null = read
    ? { icon: "CheckCheck", label: "읽음", accessibilityLabel: `${title}, 읽음으로 표시`, onPress: read }
    : complete
      ? { icon: "CircleCheckBig", label: "완료", accessibilityLabel: `${title}, 작업 완료`, onPress: complete }
      : null;

  const resume = session?.resumeAt ? `${formatAt(session.resumeAt)} 재개` : session?.keep && !session.keep.paused ? `${formatResumeAt(session.keep.until)}까지` : !card?.sessionId && card?.scheduledStart ? scheduleLabel(card.scheduledStart.at) : null;
  useMidnight(resume !== null);
  const danger = session?.state.tone === "danger";
  const asking = turn && Boolean(session?.pending || session?.state.tone === "warning");
  const topPr = shownPrs(prs).shown[0];
  const prAlerts = topPr ? prOverall(topPr).tone === "danger" : false;
  const showPr = Boolean(topPr && !turn && (group === "review" || prAlerts));
  // 손가락 크기 단추 옆이나 좁은 사이드바에서는 제목이 두세 글자만 남으므로 PR 상태를 둘째 줄로 내린다.
  const prBelow = showPr && (compact || slim);
  const selected = useStoreValue(useContext(ActiveAgentContext), (ref) => ref !== null && ref.id === agentId);
  const raised = useValueStore(turn);
  // 도는 동안은 지금 하는 일을, 멈추면 지난 턴 끝에 적은 진행 한 줄을 보인다.
  // 한도나 연결 끊김으로 멈춘 줄은 언제 스스로 이어 가는지를 둘째 줄 앞에 둔다(제목 옆에 두면 제목이 서너 글자만 남는다).
  const waits = session?.autoResumeWhen ? <Text style={{ color: runningColor(theme) }}>{session.state.label}</Text> : null;
  const said = doing?.text ?? session?.progress ?? (doing ? STARTING : null);
  const line = waits ? joinParts(theme, [waits, said]) : said;

  return (
    <RaisedContext.Provider value={raised}>
      <View>
        <RowFrame
          theme={theme}
          compact={compact}
          selected={selected}
          tint={asking ? theme.colors.statusWarning : turn && danger ? theme.colors.statusDanger : null}
          icon={icon}
          iconColor={iconColor}
          title={title}
          tree={children.length + subagents.length > 0 && !peeked ? ["parent"] : undefined}
          preview={session?.id}
          accessibilityLabel={label ? `${title}, ${label}${prs.length ? `, PR ${prs.map(prSummary).join(", ")}` : ""}` : `${title} 카드`}
          onPress={open}
          pressDown={item.ref?.id ?? null}
          onMenu={(rect) => {
            if (routine) actions.onRoutineMenu({ id: routine.run.id, name: routine.name }, rect);
            else if (card) actions.onCardMenu(card, rect);
            else if (agentId) actions.onSessionMenu(agentId, rect);
          }}
          quick={quick}
          peek={session ? { open: peeked, onToggle: () => actions.onPeek(item.key) } : undefined}
          meta={
            <>
              {plan ? <Meta theme={theme} icon="ListChecks" text={plan.row.id} /> : null}
              {resume ? <Meta theme={theme} icon="AlarmClock" text={resume} color={runningColor(theme)} /> : null}
              {(session?.scheduled ?? card?.scheduled) && !routine ? <Meta theme={theme} icon="CalendarClock" text="일정" /> : null}
              {topPr && showPr && !prBelow ? <Meta theme={theme} text={prCompactLabel(topPr)} color={toneColor(theme, prOverall(topPr).tone)} /> : null}
              {/* 손가락 크기에서는 단추 둘이 자리를 차지해 제목이 두세 글자만 남으므로 프로젝트 이름을 뺀다. */}
              {!turn && !compact && !slim && project && !resume && !prAlerts ? <Meta theme={theme} text={project} /> : null}
              {prBelow || (slim && topPr && !turn) ? null : doing && !session?.pending ? <ElapsedMeta theme={theme} since={doing.since} /> : session ? <AgoMeta theme={theme} at={session.lastActivityAt} /> : routine ? <AgoMeta theme={theme} at={routine.run.createdAt} /> : null}
              {/* 펼칠 수 있다는 표시. hover 때 같은 자리에 펼치기 버튼이 겹쳐 뜬다. */}
              {turn && session && !compact ? <Icon name={peeked ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} /> : null}
            </>
          }
          second={
            peeked
              ? null
              : turn
                ? joinParts(theme, [
                    project,
                    asking || danger ? <Text style={{ color: iconColor, fontWeight: WEIGHT.medium }}>{label}</Text> : null,
                    session?.pending?.title ? <Text style={{ color: theme.colors.foreground }}>{session.pending.title}</Text> : null,
                    prs.length ? <PrText theme={theme} prs={prs} /> : null,
                    session?.pending?.title ? null : session?.progress,
                  ])
                : prBelow
                  ? joinParts(theme, [<PrText key="pr" theme={theme} prs={prs} />, line])
                  : line
          }
          // 도는 줄은 턴이 시작될 때부터 한 줄로 둔다. 몇 초 뒤 글이 뜨며 아래 줄을 밀지 않게.
          secondLines={doing && !turn ? 1 : 2}
        >
          {peeked && session ? (
            <PeekPanel
              session={session}
              prUrls={session.prUrls}
              asking={asking}
              theme={theme}
              compact={compact}
              raised={turn}
              childRefs={children}
              subagents={subagents}
              onOpenSession={open}
              onRead={read}
              onComplete={complete}
              actions={actions}
            />
          ) : null}
        </RowFrame>
        {/* 하위 세션과 서브에이전트는 펼치지 않아도 모두 보인다. 펼치면 PeekPanel 안으로 옮겨 그린다. */}
        {!peeked ? <ChildRows refs={children} subagents={subagents} theme={theme} compact={compact} indent={1} onOpen={actions.onOpen} parent={session} onOpenParent={open} onMenu={actions.onSessionMenu} /> : null}
      </View>
    </RaisedContext.Provider>
  );
}, sameItemRow);

/** 묶음을 다시 계산하면 item 은 새로 만들어지고 rank·order 도 자주 바뀐다. 줄이 그리는 것만 견준다. */
function sameItemRow(a: ItemRowProps, b: ItemRowProps) {
  return (
    a.item.key === b.item.key &&
    a.item.card === b.item.card &&
    a.item.ref === b.item.ref &&
    a.item.routine?.run === b.item.routine?.run &&
    a.item.routine?.name === b.item.routine?.name &&
    a.group === b.group &&
    a.theme === b.theme &&
    a.compact === b.compact &&
    a.slim === b.slim &&
    a.peeked === b.peeked &&
    a.actions === b.actions
  );
}

const PEEK_CHAT_HEIGHT = 320;
/** 답할 판이 함께 뜰 때. */
const PEEK_ASK_HEIGHT = 460;

/** 펼친 줄: 대화 끝부분(질문·권한 요청은 그 안에서 바로 답한다), PR, 하위 세션, 처리 버튼. */
function PeekPanel({
  session,
  prUrls,
  asking,
  theme,
  compact,
  raised,
  childRefs,
  subagents,
  onOpenSession,
  onRead,
  onComplete,
  actions,
}: {
  session: SessionInfo;
  prUrls: readonly string[];
  asking: boolean;
  theme: PluginTheme;
  compact: boolean;
  raised: boolean;
  childRefs: readonly AgentRef[];
  subagents: readonly Subagent[];
  onOpenSession(): void;
  onRead: (() => void) | null;
  onComplete: (() => void) | null;
  actions: RowActions;
}) {
  return (
    <View style={{ paddingHorizontal: SPACE[2], paddingBottom: SPACE[2], gap: SPACE[2] }}>
      {session.progress ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 }}>{session.progress}</Text> : null}
      {CAN_CHAT ? (
        <View
          style={{ height: session.pending ? PEEK_ASK_HEIGHT : PEEK_CHAT_HEIGHT, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, overflow: "hidden" }}
        >
          <DockedChat agentId={session.id} hostId={session.hostId} composer={false} theme={theme} compact={compact} />
        </View>
      ) : session.pending ? (
        <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>{session.pending.title}</Text>
      ) : null}
      {prUrls.length ? (
        <View style={{ paddingHorizontal: SPACE[1.5] }}>
          {prUrls.map((url) => (
            <PrBlock key={url} url={url} theme={theme} />
          ))}
        </View>
      ) : null}
      {childRefs.length + subagents.length ? (
        <View style={{ marginHorizontal: raised ? SPACE[1] - SPACE[2] : 0 }}>
          <ChildRows refs={childRefs} subagents={subagents} theme={theme} compact={compact} indent={1} onOpen={actions.onOpen} parent={session} onOpenParent={onOpenSession} onMenu={actions.onSessionMenu} />
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[1.5] }}>
        <Button theme={theme} compact={compact} size="sm" variant={asking ? "default" : "outline"} label="세션 열기" accessibilityLabel={`${session.title}, 세션 열기`} onPress={onOpenSession} />
        {onRead ? <Button theme={theme} compact={compact} size="sm" variant="outline" icon="CheckCheck" label="읽음으로 표시" accessibilityLabel={`${session.title}, 읽음으로 표시`} onPress={onRead} /> : null}
        {onComplete ? <Button theme={theme} compact={compact} size="sm" variant="outline" icon="CircleCheckBig" label="작업 완료" accessibilityLabel={`${session.title}, 작업 완료`} onPress={onComplete} /> : null}
      </View>
    </View>
  );
}

/* ---------- 묶음 머리 ---------- */

const GROUP_TITLE: Record<LiveGroup, string> = { turn: "내 차례", run: "돌아가는 중", review: "검토", rest: "쉬는 중" };

/** 보여 줄 세션이 하나도 없을 때 목록 자리를 채우는 큰 「새 세션」 단추. */
function EmptyNewSession({ ref, theme, onPress }: { ref: Ref<View>; theme: PluginTheme; onPress(): void }) {
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel="새 세션"
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        height: 120,
        alignItems: "center",
        justifyContent: "center",
        gap: SPACE[2],
        borderRadius: RADIUS.xl,
        backgroundColor: pressed || hovered ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <Icon name="Plus" size={28} color={titleColor(theme)} />
      <Text style={{ color: titleColor(theme), fontSize: font(theme).heading, fontWeight: WEIGHT.medium }}>새 세션</Text>
    </Pressable>
  );
}

function SectionHeader({
  theme,
  compact,
  title,
  count,
  detail,
  strong = false,
  collapsed,
  onToggle,
}: {
  theme: PluginTheme;
  compact: boolean;
  title: string;
  count: number;
  /** 오른쪽 작은 요약(답 4 · 에러 1). */
  detail?: ReactNode;
  /** 「내 차례」: 제목을 한 단계 크게. */
  strong?: boolean;
  collapsed: boolean;
  onToggle(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      accessibilityLabel={`${title} ${collapsed ? "펼치기" : "접기"}`}
      onPress={onToggle}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[2],
        marginHorizontal: strong ? SPACE[1] : 0,
        paddingHorizontal: SPACE[2],
        height: compact ? 44 : strong ? 36 : 28,
        borderRadius: RADIUS.md,
        backgroundColor: hovered ? (strong ? theme.colors.surface2 : theme.colors.surface1) : "transparent",
      })}
    >
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 0,
          color: titleColor(theme),
          fontSize: strong ? font(theme).heading : font(theme).body,
          fontWeight: "600",
        }}
      >
        {title}
      </Text>
      <Text style={{ flex: 1, color: strong && count > 0 ? titleColor(theme) : theme.colors.foregroundMuted, fontSize: strong ? font(theme).heading : font(theme).body }}>{count}</Text>
      {detail}
      {/* 펼침 행은 오른쪽 chevron 이 접히면 오른쪽, 펼치면 아래를 본다(design.md §12). */}
      <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** 세션이 삭제된 카드 한 줄. 무엇이 지워졌는지 보기만 한다(누르거나 옮길 수 없다). */
function DeletedRow({ card, theme, compact }: { card: BoardCard; theme: PluginTheme; compact: boolean }) {
  const muted = theme.colors.foregroundMuted;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[2],
        paddingLeft: SPACE[2],
        paddingRight: SPACE[2],
        minHeight: compact ? 44 : 32,
      }}
    >
      <Icon name="Trash2" size={14} color={muted} />
      <Text numberOfLines={1} style={{ flex: 1, color: muted, fontSize: font(theme).body }}>
        {card.title}
      </Text>
      <Text style={{ color: muted, fontSize: font(theme).meta }}>{[card.repo, ago(card.updatedAt)].filter(Boolean).join(" · ")}</Text>
    </View>
  );
}

/** agentId 세션이 목록에 나타나면 연다(최대 10초 기다림). */
function PendingOpener({ agentId, navigation, onDone }: { agentId: string; navigation: Navigation; onDone(): void }) {
  const refs = useAgents({ where: (a) => a.id === agentId });
  useEffect(() => {
    if (refs[0]) {
      navigation.openAgent(refs[0]);
      onDone();
    }
  }, [refs]);
  useEffect(() => {
    const timer = setTimeout(onDone, 10_000);
    return () => clearTimeout(timer);
  }, []);
  return null;
}

/* ---------- 사이드바 ---------- */

/** 「작업 완료」를 누르고 이 시간 안에는 되돌릴 수 있다. 세션 보관·워크트리 정리는 지난 뒤에 한다. */
const UNDO_MS = 8000;
const DRAWERS = ["todo", "backlog", "done", DELETED_COLUMN];
const TAB = "tab:";

/**
 * 내 차례를 맨 위에 모은 사이드바. 세션은 「내 차례(답·에러·확인) / 돌아가는 중 / 검토 / 쉬는 중」에 한 번씩만 보이고,
 * 줄을 펼치면 그 자리에서 대화를 읽고 답한다. 할 일·백로그·완료·삭제됨은 목록 끝 탭, 최근 오간 세션은 아래에 고정한다.
 * 줄의 ⋯ 는 보드와 같은 팝오버 메뉴를 연다. 행마다 세션을 찾으므로 화면 맨 위에서 세션 색인을 한 번 만든다(agent-index).
 */
export function WorkSidebar(props: PluginSidebarViewProps) {
  const theme = useStableTheme(props.theme);
  const activeAgent = useValueStore(props.active.agent);
  const viewing = useWorkspaceLayout(props.active.workspace?.id ?? "", ({ tabs, focusedTabId }) => {
    const tab = tabs.find((t) => t.id === focusedTabId);
    return tab?.panelId === SUBAGENT_PANEL ? { id: String(tab.params.subagentId), parentId: String(tab.params.parentAgentId) } : null;
  });
  const activeSubagent = useValueStore(viewing?.id ?? null);
  return (
    <AgentIndexProvider>
      <ActiveAgentContext.Provider value={activeAgent}>
        <ActiveSubagentContext.Provider value={activeSubagent}>
          <WorkSidebarView {...props} theme={theme} activeId={props.active.agent?.id ?? viewing?.parentId ?? null} />
        </ActiveSubagentContext.Provider>
      </ActiveAgentContext.Provider>
    </AgentIndexProvider>
  );
}

const NONE: readonly AgentRef[] = [];

/** 보관 안 된 세션을 한 번 훑어 상태별·부모별로 묶는다. */
function useAgentStates(): AgentStates {
  const isUnarchived = useIsUnarchived();
  const pending = usePending();
  const groups = useAgents({
    // 보관된 세션(워크스페이스째 보관 포함)은 화면 세션 정보에 그대로 남으므로 서버의 보관 목록으로 뺀다.
    where: (a) => !a.background && isUnarchived(a),
    orderBy: ["lastActivityAt", "desc"],
    groupBy: (a) => {
      // 답을 기다리며 멈춘 세션(질문·계획 승인·권한)이 가장 먼저다. 세션을 열어 「확인 필요」가 지워져도 답할 때까지 남는다.
      const state = agentState(a);
      const key: StateKey = pending.has(a.id) || state.rank === 0 ? "ask" : state.rank === 1 ? "error" : state.rank === 2 ? "check" : state.icon === "Hourglass" ? "wait" : state.section === "running" ? "run" : "idle";
      const keys = [`s:${key}`, a.parentAgentId ? `p:${a.parentAgentId}` : "top"];
      if (isRoutineLabels(a.labels)) keys.push("routine");
      if (a.status === "closed") keys.push("closed");
      return keys;
    },
  });
  return useMemo(() => {
    const map = new Map(groups.map((g) => [g.key, g.items]));
    const ids = (key: string) => new Set((map.get(key) ?? NONE).map((r) => r.id));
    const of = (key: StateKey) => map.get(`s:${key}`) ?? NONE;
    return {
      // 답을 기다리는 것은 오래된 것부터 둔다. 새 질문에 묻히지 않는다.
      byState: { ask: [...of("ask")].reverse(), error: of("error"), check: of("check"), run: of("run"), wait: of("wait"), idle: of("idle") },
      children: new Map([...map].flatMap(([key, items]) => (key.startsWith("p:") ? [[key.slice(2), items] as const] : []))),
      top: map.get("top") ?? NONE,
      routines: ids("routine"),
      closed: ids("closed"),
    };
  }, [groups]);
}

/** 사이드바에 보이는 순서(위에서부터 0). 하위 세션은 상위 줄 바로 아래에 만든 순으로 선다. 「내 차례」 화면이 칸을 이 순서로 놓는다. */
export function useSidebarOrder(): ReadonlyMap<string, number> {
  const states = useAgentStates();
  const isUnarchived = useIsUnarchived();
  const cards = useBoard().data?.cards;
  const { runs } = useRoutineRuns(true);
  const kids = useAgents({ where: (a) => !a.background && a.parentAgentId !== null && isUnarchived(a), orderBy: ["createdAt", "asc"], groupBy: (a) => a.parentAgentId ?? "" });
  return useMemo(() => {
    const { groups } = groupItems({ states, cards: cards ?? [], routines: runs, hold: null });
    const children = new Map(kids.map((g) => [g.key, g.items]));
    const at = new Map<string, number>();
    const add = (id: string) => {
      if (at.has(id)) return;
      at.set(id, at.size);
      children.get(id)?.forEach((r) => add(r.id));
    };
    for (const group of ["turn", "run", "review", "rest"] as const)
      for (const item of groups[group]) {
        const id = item.ref?.id ?? item.routine?.run.id;
        if (id) add(id);
      }
    return at;
  }, [states, cards, runs, kids]);
}

/** activeId 는 보고 있는 세션이다. 서브에이전트 탭을 보고 있으면 그것을 띄운 세션으로 친다. */
function WorkSidebarView({ theme, layout, navigation, activeId, dismiss }: PluginSidebarViewProps & { activeId: string | null }) {
  useEffect(() => setQuoteTheme(theme.colors), [theme]);
  const compact = layout.compact;
  /** 줄과 단추를 손가락 크기로 그린다(펼친 폴더블은 창이 넓어도 손가락으로 누른다). */
  const touch = compact || TOUCH;
  const [slim, setSlim] = useState(false);
  const board = useBoard().data;
  const settings = useSettings(sidebarSettings);
  const stored = settings.status === "ready" ? settings.values.collapsed : [];
  const collapsed = new Set(stored);
  const saveCollapsed = (next: string[]) => {
    if (settings.status === "ready") void settings.save({ collapsed: next }, settings.revision);
  };
  const toggle = (key: string) => saveCollapsed(collapsed.has(key) ? stored.filter((k) => k !== key) : [...stored, key]);

  const states = useAgentStates();
  const pending = usePending();
  // Paseo 는 터미널의 claude CLI 가 입력을 기다리면(idle_prompt) 워크스페이스를 needs_input 으로 두고 독 배지에 센다.
  // 세션 목록에는 안 잡히므로, 답을 기다리는 세션이 없는 needs_input 워크스페이스를 터미널 대기로 따로 센다.
  const pendingWorkspaces = useAgents({ where: (a) => pending.has(a.id), groupBy: (a) => a.workspaceId });
  const terminalWaits = useWorkspaces({
    where: (w) => w.status === "needs_input" && !w.background && !w.archivingAt && !pendingWorkspaces.some((g) => g.key === w.id),
  });

  // 루틴 세션. 일정 실행은 숨은 워크스페이스라 화면 목록에 없어 서버 목록으로 읽는다. 안 읽은 것만 내 차례에 든다.
  useFileChanges("sessions", ROUTINES_UNREAD_KEY);
  useFileChanges("routines", ROUTINES_UNREAD_KEY);
  const { runs: routineRuns, query: routineQuery } = useRoutineRuns(true);

  // 내 차례 줄을 열면 「확인 필요」가 바로 지워진다. 누른 줄이 사라지지 않게 다른 세션으로 떠날 때까지 제자리에 둔다.
  const [hold, setHold] = useState<(Hold & { seen: boolean }) | null>(null);
  const { groups, drawers } = useMemo(
    () => groupItems({ states, cards: board?.cards ?? [], routines: routineRuns, hold }),
    [states, board, routineRuns, hold],
  );
  const holdItem = (id: string, seen: boolean) => {
    const item = groups.turn.find((i) => (i.ref?.id ?? i.routine?.run.id) === id);
    setHold(item ? { id, rank: item.rank, order: item.order, seen } : null);
  };
  useEffect(() => {
    if (!activeId) return;
    if (hold?.id === activeId) setHold({ ...hold, seen: true });
    // 막 누른 줄(seen 전)은 화면이 옮겨 오기를 기다린다.
    else if (!hold || hold.seen) holdItem(activeId, true);
  }, [activeId]);
  const hasMainSession = useHasMainSession();
  const openAgent = (ref: AgentRef, session: SessionInfo | null) => {
    if (ref.id !== activeId) holdItem(ref.id, false);
    setPeeked(null);
    navigation.openAgent(ref);
    if (!compact && session?.child && !hasMainSession(session.workspaceId)) openingChildSession(session.workspaceId);
  };

  const names = useUserProjects().data;
  const projects = startProjects(names);
  // 메인 레포의 Paseo 프로젝트에서 새 세션을 연다. Paseo 에 아직 없는 레포는 서버가 등록하고, 목록에 잡히면 그 프로젝트로 간다.
  const paseoProjects = useProjects({ groupBy: (p) => p.rootPath });
  const openRepo = useRpc(openRepoProject);
  const prepareOther = useRpc(prepareOtherDir);
  const [registering, setRegistering] = useState<string | null>(null);
  useEffect(() => {
    const reference = registering ? paseoProjects.find((g) => pathWithin(g.key, registering) === "")?.items[0] : undefined;
    if (!reference) return;
    setRegistering(null);
    navigation.openProject(reference);
  }, [registering, paseoProjects]);
  const newSessionItems = projects.map((project) => {
    const reference = paseoProjects.find((g) => pathWithin(g.key, project.main) === "")?.items[0];
    return {
      key: project.id,
      icon: "FolderKanban",
      leading: reference ? <ProjectIcon project={reference} size={16} displayName={project.name} /> : undefined,
      label: project.name,
      onPress: () => {
        setProjectMenu(null);
        const open = async () => {
          if (projectValue(project) === null) await prepareOther({});
          if (reference) return navigation.openProject(reference);
          setRegistering(project.main);
          await openRepo({ path: project.main });
        };
        open().catch((error: unknown) => {
          setRegistering(null);
          fail(error);
        });
      },
    };
  });

  // 팝오버(카드 메뉴, 새 세션 프로젝트 목록)는 이 사이드바 루트 기준으로 띄운다.
  const rootRef = useRef<View>(null);
  const [menu, setMenu] = useState<{ card: BoardCard; anchor: MenuAnchor } | null>(null);
  /** 묶음별로 그리는 줄 수(SECTION_PAGE 부터 「더 보기」로 늘린다). */
  const [limits, setLimits] = useState<Record<string, number>>({});
  const limitOf = (key: string) => limits[key] ?? SECTION_PAGE;
  const more = (key: string, total: number) =>
    total > limitOf(key) ? (
      <MoreRow theme={theme} raised={key === "turn"} rest={total - limitOf(key)} onPress={() => setLimits((prev) => ({ ...prev, [key]: limitOf(key) + SECTION_PAGE }))} />
    ) : null;
  /** 펼친 줄(한 번에 하나). */
  const [peeked, setPeeked] = useState<string | null>(null);
  // 카드 없는 세션(하위 세션·보드 밖 세션) 줄의 메뉴.
  const [sessionMenu, setSessionMenu] = useState<{ agentId: string; anchor: MenuAnchor } | null>(null);
  const [routineMenu, setRoutineMenu] = useState<{ id: string; name: string; anchor: MenuAnchor } | null>(null);
  const [projectMenu, setProjectMenu] = useState<MenuAnchor | null>(null);
  // 트리거(⋯·「새 세션」) 화면 좌표를 사이드바 루트 기준으로 바꾼다. 메뉴는 트리거 아래(모자라면 위)에 붙는다.
  const anchorFrom = (rect: TriggerRect, done: (anchor: MenuAnchor) => void) => {
    (rootRef.current as Measurable | null)?.measureInWindow((x, y, width, height) =>
      done({ x: rect.x + rect.width - x, y: rect.y + rect.height - y, top: rect.y - y, left: rect.pointer ? rect.x - x : undefined, width, height }),
    );
  };
  const newSessionRef = useRef<View>(null);
  const emptyRef = useRef<View>(null);
  // 앱을 막 열면 세션 목록이 보드보다 늦게 올 수 있다. 보드가 온 뒤 잠깐 기다려 빈 목록의 「새 세션」이 번쩍이지 않게 한다.
  const loaded = board !== undefined;
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => setSettled(true), 1000);
    return () => clearTimeout(timer);
  }, [loaded]);
  // 넓은 웹 화면은 「새 세션」이 헤더 타일 줄에 있고, 메뉴는 그 바로 아래(사이드바 왼쪽 위)에 뜬다.
  const tiles = Platform.OS === "web" && !compact;
  useEffect(() => {
    if (!tiles) return;
    return mountNavTiles(() =>
      (rootRef.current as Measurable | null)?.measureInWindow((_x, _y, width, height) => setProjectMenu({ x: SPACE[3], y: 0, left: SPACE[3], width, height })),
    );
  }, [tiles]);

  const client = useQueryClient();
  const toast = useToast();
  const markRead = useRpc(clearAttention);
  const openHiddenSession = useRpc(openSession);
  const move = useRpc(moveCard);
  const remove = useRpc(removeCard);
  const archive = useRpc(archiveSession);
  const unarchive = useRpc(unarchiveSession);
  const complete = useRpc(completeWork);
  const fail = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));
  const setBoard = (next: Board) => client.setQueryData(["board"], next);
  const moving = useMutation({ mutationFn: move, onSuccess: setBoard, onError: fail });
  const removing = useMutation({ mutationFn: remove, onSuccess: setBoard, onError: fail });
  // 보관 목록에 먼저 넣어 사이드바에서 바로 빠지게 하고, 실패하면 되돌린다.
  const archiving = useMutation({
    mutationFn: (agentId: string) => archive({ agentId }),
    onMutate: (agentId) => markArchived(client, agentId, true),
    onError: (error, agentId) => (markArchived(client, agentId, false), fail(error)),
  });
  // 열 세션 id. 보관을 막 푼 세션은 목록에 다시 나타난 뒤에야 ref 를 얻을 수 있어 PendingOpener 가 기다렸다 연다.
  const [pendingOpen, setPendingOpen] = useState<string | null>(null);
  const reopening = useMutation({
    mutationFn: (agentId: string) => unarchive({ agentId }).then(() => agentId),
    onSuccess: (agentId) => (markArchived(client, agentId, false), setPendingOpen(agentId)),
    onError: fail,
  });

  // 「작업 완료」: 줄을 먼저 숨기고, 되돌리지 않으면 UNDO_MS 뒤에 실제로 끝낸다. 하나씩만 되돌릴 수 있다.
  const [completing, setCompleting] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<{ key: string; title: string } | null>(null);
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; commit(): void } | null>(null);
  const showAgain = (key: string) => setCompleting((prev) => new Set([...prev].filter((k) => k !== key)));
  const flush = () => {
    const job = waiting.current;
    waiting.current = null;
    if (!job) return;
    clearTimeout(job.timer);
    job.commit();
  };
  useEffect(() => () => flush(), []);
  const startComplete = (item: SidebarItem, title: string) => {
    flush();
    const { key, card, ref } = item;
    const commit = () => {
      setUndo((prev) => (prev?.key === key ? null : prev));
      complete(card ? { cardId: card.id } : { agentId: ref?.id })
        .then((result) => {
          setBoard(result.board);
          // 커밋 안 한 변경 등이 남았으면 서버가 멈춘다. 줄을 되돌리고, 강제로 끝내는 확인은 ⋯ 메뉴가 받는다.
          if (result.needsConfirm) toast.error(`「${title}」을 끝내지 않았습니다. ${result.needsConfirm}. ⋯ 메뉴의 「작업 완료하기」로 확인하세요.`);
          else if (ref) markArchived(client, ref.id, true);
        })
        .catch(fail)
        .finally(() => showAgain(key));
    };
    setCompleting((prev) => new Set(prev).add(key));
    setUndo({ key, title });
    setPeeked(null);
    waiting.current = { commit, timer: setTimeout(flush, UNDO_MS) };
  };
  const undoComplete = () => {
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = null;
    if (undo) showAgain(undo.key);
    setUndo(null);
  };

  // 줄이 다시 그려지지 않게 같은 객체를 넘기고, 부를 때 마지막으로 그린 화면의 동작을 쓴다.
  const latest = useRef<RowActions>(null!);
  latest.current = {
    onOpen: openAgent,
    onOpenHidden: (agentId) => void openHiddenSession({ agentId }).catch(fail),
    onCardMenu: (card, rect) => anchorFrom(rect, (anchor) => setMenu({ card, anchor })),
    onSessionMenu: (agentId, rect) => anchorFrom(rect, (anchor) => setSessionMenu({ agentId, anchor })),
    onRoutineMenu: (routine, rect) => anchorFrom(rect, (anchor) => setRoutineMenu({ ...routine, anchor })),
    onRead: (agentId) => {
      setHold((prev) => (prev?.id === agentId ? null : prev));
      setPeeked(null);
      void markRead({ agentId })
        .then(() => routineQuery.refetch())
        .catch(fail);
    },
    onComplete: startComplete,
    onPeek: (key) => setPeeked((prev) => (prev === key ? null : key)),
  };
  const actions = useMemo<RowActions>(
    () => ({
      onOpen: (ref, session) => latest.current.onOpen(ref, session),
      onOpenHidden: (agentId) => latest.current.onOpenHidden(agentId),
      onCardMenu: (card, rect) => latest.current.onCardMenu(card, rect),
      onSessionMenu: (agentId, rect) => latest.current.onSessionMenu(agentId, rect),
      onRoutineMenu: (routine, rect) => latest.current.onRoutineMenu(routine, rect),
      onRead: (agentId) => latest.current.onRead(agentId),
      onComplete: (item, title) => latest.current.onComplete(item, title),
      onPeek: (key) => latest.current.onPeek(key),
    }),
    [],
  );

  const visible = (items: SidebarItem[]) => items.filter((i) => !completing.has(i.key));
  const row = (item: SidebarItem, group: LiveGroup | null) => (
    <ItemRow
      key={item.key}
      item={item}
      group={group}
      theme={theme}
      compact={touch}
      slim={slim}
      peeked={peeked === item.key}
      actions={actions}
    />
  );

  const turn = visible(groups.turn);
  const turnCount = turn.length + terminalWaits.length;
  const countOf = (state: StateKey) => turn.filter((i) => i.rank === TURN_STATES.indexOf(state)).length;
  const asks = turn.filter((i) => i.rank === 0);
  const tally = [
    { label: "답", count: countOf("ask") + terminalWaits.length, color: theme.colors.statusWarning },
    { label: "에러", count: countOf("error"), color: theme.colors.statusDanger },
    { label: "확인", count: countOf("check"), color: theme.colors.statusSuccess },
  ].filter((t) => t.count > 0);

  const columns = (board?.columns ?? []).map((c) => ({ ...c, icon: COLUMN_ICON[c.id] }));
  const tabs = DRAWERS.map((id) => ({ id, title: id === DELETED_COLUMN ? "삭제됨" : (columns.find((c) => c.id === id)?.title ?? id), cards: drawers[id] ?? [] }));
  // 고른 적이 없고 내 차례가 비었으면 다음에 시작할 「할 일」을 펼쳐 둔다.
  const savedTab = stored.find((k) => k.startsWith(TAB))?.slice(TAB.length);
  const openTab = tabs.find((t) => t.id === (savedTab ?? (turnCount === 0 && drawers.todo?.length ? "todo" : "")));

  // 줄이 위로 옮겨 가면 React 는 그 사이 줄들의 DOM 을 떼었다 붙인다. 그러면 그 안의 포커스와 스크롤이 사라지고,
  // 목록을 내려 두었을 때 브라우저가 보던 자리를 지키지 못한다. 그럴 때는 key 를 바꿔 옮긴 줄만 새로 만든다.
  const linesRef = useRef<View>(null);
  const placed = useRef(new Map<string, { group: LiveGroup; made: number }>());
  const scrolled = useRef(false);
  const guarded = peeked !== null || scrolled.current || holdsFocus(linesRef.current);
  const rowKey = (item: SidebarItem, group: LiveGroup) => {
    const at = placed.current.get(item.key) ?? { group, made: 0 };
    const made = at.made + (at.group !== group && guarded ? 1 : 0);
    placed.current.set(item.key, { group, made });
    return `${item.key}:${made}`;
  };

  // 줄이 다른 묶음으로 옮겨 가도 새로 만들지 않고 자리만 바꾸도록, 모든 묶음의 머리와 줄을 한 View 에 이어 놓는다.
  // 줄을 감싼 View 의 여백은 몇 번째 줄이든 같게 둔다. 보던 줄의 여백이 바뀌면 브라우저가 스크롤 자리를 지키지 않는다.
  // 그래서 줄 간격은 늘 줄 아래에 두고, 마지막 줄 아래에 남는 만큼(tail)은 다음 요소가 줄인다.
  const lines: ReactNode[] = [];
  let tail = 0;
  if (turnCount) {
    const open = !collapsed.has("turn");
    const parts: { key: string; up?: number; below: number; row?: boolean; node: ReactNode }[] = [
      {
        key: "head:turn",
        below: open ? 2 : SPACE[1],
        node: (
          <SectionHeader
            theme={theme}
            compact={touch}
            strong
            title={GROUP_TITLE.turn}
            count={turnCount}
            detail={
              <View style={{ flexDirection: "row", gap: SPACE[2] }}>
                {(slim ? tally.slice(0, 1) : tally).map((t) => (
                  <Text key={t.label} style={{ color: t.color, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>
                    {t.label} {t.count}
                  </Text>
                ))}
              </View>
            }
            collapsed={!open}
            onToggle={() => toggle("turn")}
          />
        ),
      },
    ];
    if (open) {
      const rows = [
        ...asks.map((item) => ({ key: rowKey(item, "turn"), node: row(item, "turn") })),
        ...terminalWaits.map((ref) => ({ key: ref.key, node: <TerminalWaitRow reference={ref} theme={theme} compact={touch} navigation={navigation} /> })),
        ...turn.slice(asks.length, limitOf("turn")).map((item) => ({ key: rowKey(item, "turn"), node: row(item, "turn") })),
      ];
      for (const r of rows) parts.push({ ...r, below: ROW_GAP, row: true });
      const rest = more("turn", turn.length);
      if (rest) parts.push({ key: "more:turn", up: ROW_GAP - 2, below: SPACE[1], node: rest });
    }
    parts.forEach(({ key, up = 0, below, row: inset, node }, i) => {
      const first = i === 0;
      const last = i === parts.length - 1;
      lines.push(
        <View
          key={key}
          style={{
            // 바탕을 1px 겹쳐, 배율에 따라 이어 붙인 자리에 줄이 비치지 않게 한다.
            marginTop: first ? 0 : -1 - up,
            paddingTop: first ? SPACE[1] : 1,
            paddingBottom: below,
            paddingHorizontal: inset ? SPACE[1] : 0,
            backgroundColor: theme.colors.surface1,
            borderTopLeftRadius: first ? RADIUS.xl : 0,
            borderTopRightRadius: first ? RADIUS.xl : 0,
            borderBottomLeftRadius: last ? RADIUS.xl : 0,
            borderBottomRightRadius: last ? RADIUS.xl : 0,
          }}
        >
          {node}
        </View>,
      );
    });
  }
  for (const group of ["run", "review", "rest"] as const) {
    const items = visible(groups[group]);
    if (!items.length) continue;
    const isCollapsed = collapsed.has(group);
    if (lines.length) lines.push(<View key={`gap:${group}`} style={{ height: SPACE[3] - tail }} />);
    tail = 0;
    lines.push(
      <View key={`head:${group}`}>
        <SectionHeader theme={theme} compact={touch} title={GROUP_TITLE[group]} count={items.length} collapsed={isCollapsed} onToggle={() => toggle(group)} />
      </View>,
    );
    if (isCollapsed) continue;
    for (const item of items.slice(0, limitOf(group)))
      lines.push(
        <View key={rowKey(item, group)} style={{ paddingBottom: ROW_GAP }}>
          {row(item, group)}
        </View>,
      );
    tail = ROW_GAP;
    const rest = more(group, items.length);
    if (!rest) continue;
    lines.push(
      <View key={`more:${group}`} style={{ marginTop: -tail }}>
        {rest}
      </View>,
    );
    tail = 0;
  }
  if (tail) lines.push(<View key="end" style={{ marginTop: -tail }} />);

  return (
    <View ref={rootRef} onLayout={(e) => setSlim(e.nativeEvent.layout.width < SLIM_WIDTH)} style={[{ flex: 1 }, GUTTER_BOX]}>
      <ScrollView onScroll={(e) => (scrolled.current = e.nativeEvent.contentOffset.y > 0)} scrollEventThrottle={100} style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: SPACE[2], paddingBottom: SPACE[4], paddingLeft: GUTTER, paddingRight: GUTTER, gap: SPACE[3] }, GUTTER_RIGHT]}>
        {tiles ? null : (
          <NavTiles theme={theme} newSessionRef={newSessionRef} onNewSession={() => measureTrigger(newSessionRef.current, (rect) => anchorFrom(rect, setProjectMenu))} dismiss={dismiss} />
        )}

        {lines.length ? (
          <View ref={linesRef}>{lines}</View>
        ) : settled ? (
          <EmptyNewSession ref={emptyRef} theme={theme} onPress={() => measureTrigger(emptyRef.current, (rect) => anchorFrom(rect, (anchor) => setProjectMenu({ ...anchor, left: GUTTER })))} />
        ) : null}

        <View style={{ marginTop: 80 - SPACE[3] }}>
          <View style={{ flexDirection: "row", gap: SPACE[1], paddingTop: SPACE[2], borderTopWidth: 1, borderTopColor: theme.colors.border }}>
            {tabs.map((tab) => {
              const open = tab.id === openTab?.id;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  accessibilityLabel={`${tab.title} ${open ? "접기" : "펼치기"}`}
                  onPress={() => saveCollapsed([...stored.filter((k) => !k.startsWith(TAB)), open ? TAB : TAB + tab.id])}
                  style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: SPACE[1],
                    height: touch ? 44 : 28,
                    borderRadius: RADIUS.md,
                    backgroundColor: open ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
                  })}
                >
                  <Text style={{ color: titleColor(theme), fontSize: font(theme).meta }}>{tab.title}</Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{tab.cards.length}</Text>
                </Pressable>
              );
            })}
          </View>
          {openTab ? (
            <View style={{ paddingTop: SPACE[1] }}>
              {openTab.cards.length === 0 ? (
                <Text style={{ paddingHorizontal: SPACE[2], paddingVertical: SPACE[2], color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>카드가 없습니다</Text>
              ) : null}
              <View style={{ gap: ROW_GAP }}>
                {openTab.cards
                  .slice(0, limitOf(openTab.id))
                  .map((card) =>
                    openTab.id === DELETED_COLUMN ? (
                      <DeletedRow key={card.id} card={card} theme={theme} compact={touch} />
                    ) : (
                      row({ key: card.id, card, ref: null, rank: TURN_STATES.length, needy: [], order: 0 }, null)
                    ),
                  )}
              </View>
              {more(openTab.id, openTab.cards.length)}
            </View>
          ) : null}
        </View>
      </ScrollView>

      {undo ? (
        <View
          accessibilityLiveRegion="polite"
          style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], marginVertical: SPACE[2], marginHorizontal: GUTTER, paddingLeft: SPACE[3], paddingRight: SPACE[1], height: compact ? 48 : 40, borderRadius: RADIUS.lg, backgroundColor: theme.colors.surface2 }}
        >
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
            완료: {undo.title}
          </Text>
          <Button theme={theme} compact={touch} size="sm" variant="ghost" label="되돌리기" onPress={undoComplete} />
        </View>
      ) : null}

      {routineMenu ? (
        <SectionsMenu
          theme={theme}
          compact={layout.compact}
          anchor={routineMenu.anchor}
          title={routineMenu.name}
          onClose={() => setRoutineMenu(null)}
          sections={[
            {
              title: "세션",
              items: [
                {
                  key: "open",
                  icon: "MessageSquare",
                  label: "세션으로 이동",
                  onPress: () => {
                    const id = routineMenu.id;
                    setRoutineMenu(null);
                    void openHiddenSession({ agentId: id });
                  },
                },
                {
                  key: "mark-read",
                  icon: "CheckCheck",
                  label: "읽음으로 표시",
                  onPress: () => {
                    const id = routineMenu.id;
                    setRoutineMenu(null);
                    void markRead({ agentId: id }).then(() => routineQuery.refetch());
                  },
                },
                { key: "board", icon: "CalendarClock", label: "루틴 보드 열기", onPress: () => (setRoutineMenu(null), openScreen({ screenId: "routines" })) },
              ],
            },
          ]}
        />
      ) : null}
      {menu ? (
        <CardMenu
          card={menu.card}
          columns={columns}
          theme={theme}
          compact={layout.compact}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          onMove={(column) => {
            setMenu(null);
            moving.mutate({ id: menu.card.id, column });
          }}
          onEdit={() => {
            setMenu(null);
            openCardEditor(menu.card.id);
          }}
          onStartSession={(now) => {
            setMenu(null);
            openCardEditor(menu.card.id, true, now);
          }}
          onOpenSession={(session) => {
            setMenu(null);
            setPendingOpen(session.id);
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

      {sessionMenu ? (
        <SessionMenu
          agentId={sessionMenu.agentId}
          theme={theme}
          compact={layout.compact}
          anchor={sessionMenu.anchor}
          onClose={() => setSessionMenu(null)}
          onOpenSession={(session) => {
            setSessionMenu(null);
            setPendingOpen(session.id);
          }}
          onArchiveSession={(agentId) => {
            setSessionMenu(null);
            archiving.mutate(agentId);
          }}
        />
      ) : null}

      {pendingOpen ? <PendingOpener key={pendingOpen} agentId={pendingOpen} navigation={navigation} onDone={() => setPendingOpen(null)} /> : null}

      {projectMenu ? (
        <SectionsMenu
          theme={theme}
          compact={layout.compact}
          anchor={projectMenu}
          title="프로젝트에서 새 세션"
          onClose={() => setProjectMenu(null)}
          sections={[
            {
              title: "프로젝트에서 새 세션",
              items: names?.projects.length
                ? newSessionItems
                : [...newSessionItems, { key: "manage", icon: "FolderKanban", label: "프로젝트 만들기", onPress: () => { setProjectMenu(null); openScreen({ screenId: "projects" }); } }],
            },
          ]}
        />
      ) : null}
    </View>
  );
}
