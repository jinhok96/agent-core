import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { parentOf, titleOf, type NoteEntry } from "../shared/contracts";
import { useLayout, useStore } from "./store";
import { Trash } from "./trash";
import { computeDrop, INDENT, BASE_X, type DropRow, type DropTarget } from "./tree-drop";
import { setFramesInteractive, watchEscape, watchOutside } from "./web";
import { alpha, Button, errorText, FieldInput, font, IconButton, RADIUS, SPACE } from "./ui";

type PressState = { pressed: boolean; hovered?: boolean };
type Mode = "rename" | "move" | "delete";
const MENU_WIDTH = 210;
/** 메모 목록을 한 번에 더 그리는 줄 수. */
const ROW_PAGE = 100;

/** 펼친 폴더 안에 있는 항목만 보인다. entries 는 서버가 트리 순서(폴더 먼저, 깊이 우선)로 준다. */
function visible(entries: NoteEntry[], expanded: string[]) {
  const open = new Set(expanded);
  return entries.filter((e) => {
    const parts = e.path.split("/");
    for (let i = 1; i < parts.length; i++) if (!open.has(parts.slice(0, i).join("/"))) return false;
    return true;
  });
}

/** RN Web 이 View 에 넘겨 주는 DOM 이벤트. RN 타입에는 없어 따로 적는다. */
type WebMouseEvent = { preventDefault(): void; nativeEvent: { pageX: number; pageY: number } };
function webRowEvents(handlers: { onEnter(): void; onLeave(): void; onContextMenu(x: number, y: number): void }) {
  if (Platform.OS !== "web") return {};
  return {
    // mouseleave 는 안쪽 단추로 옮겨 갈 때는 생기지 않아, 단추 위에서 행 hover 가 풀리지 않는다.
    onMouseEnter: handlers.onEnter,
    onMouseLeave: handlers.onLeave,
    onContextMenu: (event: WebMouseEvent) => {
      event.preventDefault();
      handlers.onContextMenu(event.nativeEvent.pageX, event.nativeEvent.pageY);
    },
  } as object;
}

function Row({
  theme,
  compact,
  entry,
  depth,
  active,
  menuOpen,
  expanded,
  subtitle,
  onPress,
  onAdd,
  onMenu,
  dragging,
  dropInto,
  onLayout,
}: {
  theme: PluginTheme;
  compact: boolean;
  entry: NoteEntry;
  depth: number;
  active: boolean;
  /** 이 행의 메뉴가 열려 있다(단추를 계속 보인다). */
  menuOpen: boolean;
  expanded: boolean;
  subtitle?: string;
  onPress(): void;
  onAdd?(): void;
  /** 메뉴를 연다. x·y 는 창 기준 위치(우클릭 자리나 「…」 단추 자리). */
  onMenu(x: number, y: number): void;
  /** 이 행을 끌고 있다. */
  dragging?: boolean;
  /** 이 폴더 안으로 놓으려 한다. */
  dropInto?: boolean;
  onLayout?(height: number): void;
}) {
  const [hover, setHover] = useState(false);
  const folder = entry.kind === "folder";
  const icon = folder ? (expanded ? "FolderOpen" : "Folder") : "FileText";
  // 단추는 늘 그려 두고 보이기만 바꾼다(그렸다 지웠다 하면 마우스를 올릴 때 깜빡이며 사라진다).
  const showButtons = hover || active || menuOpen || compact;
  return (
    <View
      {...webRowEvents({ onEnter: () => setHover(true), onLeave: () => setHover(false), onContextMenu: onMenu })}
      onLayout={(event) => onLayout?.(event.nativeEvent.layout.height)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: compact ? 40 : 30,
        marginHorizontal: SPACE[1.5],
        borderRadius: 6,
        opacity: dragging ? 0.4 : 1,
        borderWidth: 1,
        borderColor: dropInto ? theme.colors.accent : "transparent",
        backgroundColor: dropInto ? alpha(theme.colors.accent, 0.18) : active || hover || menuOpen ? theme.colors.surface2 : "transparent",
        // 끄는 동안 글자가 선택되지 않게 한다(웹 전용 스타일이라 RN 타입에 없다).
        ...({ userSelect: "none" } as object),
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={titleOf(entry.path)}
        onPress={onPress}
        // 길게 눌러 메뉴는 휴대폰에서만. 데스크톱은 우클릭·「…」 로 열고, 누른 채 머무는 것은 끌기 준비라 메뉴를 띄우지 않는다.
        onLongPress={Platform.OS === "web" ? undefined : (event: GestureResponderEvent) => onMenu(event.nativeEvent.pageX, event.nativeEvent.pageY)}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE[1.5], alignSelf: "stretch", paddingLeft: BASE_X - SPACE[1.5] + depth * INDENT, outlineWidth: 0 } as object}
      >
        <View style={{ width: 14, alignItems: "center" }}>
          {folder ? <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} /> : null}
        </View>
        <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: active ? "500" : "normal" }}>
            {titleOf(entry.path)}
          </Text>
          {subtitle ? (
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <View style={{ flexDirection: "row", paddingRight: SPACE[0.5], opacity: showButtons ? 1 : 0 }} pointerEvents={showButtons ? "auto" : "none"}>
        {onAdd ? <IconButton theme={theme} compact={compact} icon="Plus" label="이 폴더에 새 페이지" onPress={onAdd} /> : null}
        <MenuButton theme={theme} compact={compact} onMenu={onMenu} />
      </View>
    </View>
  );
}

/** 「…」 단추. 누른 자리 아래에 메뉴를 연다. */
/**
 * 함수 말고 값이 같으면 행을 다시 그리지 않는다(끄는 동안 포인터가 움직일 때마다 목록이 다시 그려져도 메모 수에 비례해 느려지지 않게).
 * 그래서 Sidebar 는 행 콜백을 늘 최신 값을 읽는 rowActions 를 거쳐 넘긴다(옛 콜백이 남아도 같은 일을 한다).
 */
const MemoRow = memo(Row, (a, b) => {
  for (const key of Object.keys(b) as (keyof typeof b)[]) {
    if (typeof b[key] === "function") {
      if (typeof a[key] !== "function") return false;
    } else if (a[key] !== b[key]) return false;
  }
  return Object.keys(a).length === Object.keys(b).length;
});

function MenuButton({ theme, compact, onMenu }: { theme: PluginTheme; compact: boolean; onMenu(x: number, y: number): void }) {
  const size = compact ? 32 : 24;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="더 보기"
      onPress={(event: GestureResponderEvent) => onMenu(event.nativeEvent.pageX, event.nativeEvent.pageY)}
      style={({ hovered, pressed }: PressState) => ({
        width: size,
        height: size,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered || pressed ? theme.colors.surface1 : "transparent",
      })}
    >
      <Icon name="Ellipsis" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

function MenuItem({ theme, icon, label, danger, dense, onPress }: { theme: PluginTheme; icon: string; label: string; danger?: boolean; dense?: boolean; onPress(): void }) {
  const color = danger ? theme.colors.statusDanger : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ hovered, pressed }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: dense ? SPACE[2] : SPACE[3],
        paddingHorizontal: dense ? SPACE[2] : SPACE[3],
        minHeight: dense ? 30 : 40,
        borderRadius: dense ? 6 : RADIUS.lg,
        // 메뉴 바탕이 surface2 라 hover 는 글자색을 옅게 깐다.
        backgroundColor: hovered || pressed ? (dense ? alpha(theme.colors.foreground, 0.08) : theme.colors.surface2) : "transparent",
      })}
    >
      <Icon name={icon} size={dense ? 15 : 16} color={danger ? color : theme.colors.foregroundMuted} />
      <Text style={{ color, fontSize: dense ? 13 : font(theme).body }}>{label}</Text>
    </Pressable>
  );
}

/**
 * 자리 메뉴. 열릴 때 살짝 커지며 나타나고, 닫힐 때 옅어지며 사라진다.
 * 밖(편집기 포함)을 누르거나 Esc 를 누르면 닫는다. closing 이 되면 사라지는 움직임을 마친 뒤 onClosed 를 부른다.
 */
function Popover({
  theme,
  left,
  top,
  closing,
  onRequestClose,
  onClosed,
  children,
}: {
  theme: PluginTheme;
  left: number;
  top: number;
  closing: boolean;
  onRequestClose(): void;
  onClosed(): void;
  children: ReactNode;
}) {
  const anim = useRef(new Animated.Value(0)).current;
  const node = useRef<View>(null);
  const latest = useRef({ onRequestClose, onClosed });
  latest.current = { onRequestClose, onClosed };
  useEffect(() => {
    Animated.timing(anim, { toValue: 1, duration: 140, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" }).start();
    return watchOutside(node.current, () => latest.current.onRequestClose());
  }, [anim]);
  useEffect(() => {
    if (!closing) return;
    Animated.timing(anim, { toValue: 0, duration: 100, easing: Easing.in(Easing.quad), useNativeDriver: Platform.OS !== "web" }).start(() => latest.current.onClosed());
  }, [closing, anim]);
  return (
    <Animated.View
      ref={node}
      style={{
        position: "absolute",
        left,
        top,
        width: MENU_WIDTH,
        zIndex: 21,
        padding: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
        boxShadow: "0 4px 16px rgba(0, 0, 0, 0.25)",
        opacity: anim,
        transform: [
          { translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) },
          { scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
        ],
      } as object}
    >
      {children}
    </Animated.View>
  );
}

type Drop = DropTarget;
/** 터치는 이만큼 누르고 있어야 끌기가 된다. */
const TOUCH_HOLD_MS = 300;
/** 누르고 있는 동안 이만큼 넘게 움직이면 스크롤로 보고 끌기를 접는다. */
const TOUCH_SLOP = 8;
type DragContext = { rows: NoteEntry[]; entries: NoteEntry[]; enabled: boolean; onDrop(path: string, drop: Drop): void };

/**
 * 사이드바 끌어 놓기(파일 탐색기처럼). 행을 누른 채 움직이면 시작하고, 포인터 높이로 놓일 자리를 고른다.
 * 폴더 행 가운데쯤이면 그 폴더 안, 그 밖에는 행의 위·아래 자리. 접힌 폴더 위에 잠시 머물면 펼친다. 끝에 가면 스크롤한다.
 *
 * 끌기 감지는 행마다 두지 않고 목록 하나에 둔다. RN 응답자 협상은 지금 응답자(누른 행의 Pressable)와 포인터 아래 요소의
 * 공통 조상부터 묻기 때문에, 움직임이 문턱(4px)을 넘기 전에 포인터가 옆 행으로 넘어가면 어느 행도 질문을 받지 못해 끌기가
 * 시작되지 않았다. 목록은 늘 그 공통 조상보다 위라 질문을 받고, 끌 항목은 누른 자리(y0)로 고른다.
 */
function useTreeDrag(rootRef: RefObject<View | null>) {
  const store = useStore();
  /** 행 높이. 위치(y)는 onLayout 에서 받지 않는다: RN Web 의 onLayout 은 크기가 바뀔 때만 불려,
   *  순서 바꾸기·폴더 펼치기로 자리만 옮긴 행은 옛 y 가 남는다. 그래서 보이는 순서대로 높이를 더해 y 를 낸다. */
  const heights = useRef(new Map<string, number>());
  const listRef = useRef<View>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollY = useRef(0);
  const listTop = useRef(0);
  const listHeight = useRef(0);
  /** 목록의 창 기준 가로 범위. 포인터가 이 밖(편집기 쪽 등)이면 놓지 않는다. */
  const listX = useRef({ left: 0, right: 0 });
  /** 사이드바 창 기준 위치. 끌고 있는 항목 표시를 포인터에 붙이는 데 쓴다. */
  const rootOrigin = useRef({ x: 0, y: 0 });
  /** 지금 끄는 항목(비동기 위치 재기 결과가 놓은 뒤에 오는 경우를 거른다). */
  const dragged = useRef<NoteEntry | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  /** 끌기 시작한 포인터 x. 가로로 움직인 만큼 놓일 깊이를 바꾼다. */
  const startX = useRef(0);
  const [state, setState] = useState<{ path: string; drop: Drop | null; x: number; y: number } | null>(null);
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 최신 행·트리·놓기 콜백. PanResponder 는 한 번만 만들고 이것을 읽는다(끄는 도중 다시 그려져도 끊기지 않게). */
  const ctx = useRef<DragContext>({ rows: [], entries: [], enabled: false, onDrop: () => {} });

  /** 보이는 행의 목록 안 위치. */
  const boxes = (): DropRow[] => {
    const expanded = new Set(store.layout?.expanded ?? []);
    const out: DropRow[] = [];
    let y = 0;
    let height = 30;
    for (const row of ctx.current.rows) {
      // 막 펼쳐 아직 높이를 못 받은 행은 바로 위 행 높이로 친다.
      height = heights.current.get(row.path) ?? height;
      out.push({ path: row.path, kind: row.kind, expanded: expanded.has(row.path), y, height });
      y += height;
    }
    return out;
  };

  /** 포인터 위치로 놓일 자리를 고른다. 선과 실제 자리는 computeDrop 이 함께 정한다. */
  const pick = (pageX: number, pageY: number, entry: NoteEntry): Drop | null =>
    pageX < listX.current.left || pageX > listX.current.right
      ? null
      : computeDrop(boxes(), ctx.current.entries, entry.path, pageX - startX.current, pageY - listTop.current + scrollY.current);

  const start = (pageX: number, pageY: number) => {
    setFramesInteractive(false);
    startX.current = pageX;
    listRef.current?.measureInWindow((left, top, width, height) => {
      listX.current = { left, right: left + width };
      listTop.current = top;
      listHeight.current = height;
      // 누른 자리의 행을 끈다. 재는 사이 이미 놓았으면(end 가 불렸으면) 시작하지 않는다.
      if (!lastPointer.current) return;
      const y = pageY - top + scrollY.current;
      const box = boxes().find((b) => y >= b.y && y < b.y + b.height);
      const entry = box ? ctx.current.rows.find((r) => r.path === box.path) : undefined;
      if (!entry) return;
      dragged.current = entry;
      // 끄는 동안 Esc 를 누르면 놓지 않고 그만둔다(웹).
      stopEscape.current = watchEscape(end);
      // 사이드바 위치를 잰 뒤에 표시를 띄운다(재기 전 값으로 그리면 엉뚱한 자리에 한 번 깜빡인다).
      rootRef.current?.measureInWindow((x, y0) => {
        rootOrigin.current = { x, y: y0 };
        if (dragged.current === entry) setState((prev) => prev ?? { path: entry.path, drop: null, x: pageX - x, y: pageY - y0 });
      });
    });
  };

  const move = (pageX: number, pageY: number) => {
    lastPointer.current = { x: pageX, y: pageY };
    const entry = dragged.current;
    if (!entry) return;
    const drop = pick(pageX, pageY, entry);
    setState({ path: entry.path, drop, x: pageX - rootOrigin.current.x, y: pageY - rootOrigin.current.y });
    // 접힌 폴더 위에 0.6초 머물면 펼친다.
    if (expandTimer.current) clearTimeout(expandTimer.current);
    expandTimer.current = null;
    if (drop?.kind === "into" && !store.layout?.expanded.includes(drop.folder))
      expandTimer.current = setTimeout(() => store.toggleFolder(drop.folder, true), 600);
    // 위·아래 끝에 가까우면 스크롤한다. 내용 끝을 넘겨 세면 놓일 자리가 어긋나므로 끝에서 멈춘다.
    const edge = 28;
    const rel = pageY - listTop.current;
    const delta = rel < edge ? -14 : rel > listHeight.current - edge ? 14 : 0;
    if (delta) {
      const last = boxes().at(-1);
      const max = Math.max(0, (last ? last.y + last.height : 0) + SPACE[4] - listHeight.current);
      scrollY.current = Math.max(0, Math.min(max, scrollY.current + delta));
      scrollRef.current?.scrollTo({ y: scrollY.current, animated: false });
    }
  };

  const stopEscape = useRef(() => {});
  const end = () => {
    stopEscape.current();
    stopEscape.current = () => {};
    dragged.current = null;
    lastPointer.current = null;
    if (expandTimer.current) clearTimeout(expandTimer.current);
    expandTimer.current = null;
    setFramesInteractive(true);
    setState(null);
  };

  const release = () => {
    // 마지막 움직임이 아직 그려지지 않았을 수 있어 놓는 순간의 위치로 다시 고른다(보이던 선과 같은 계산).
    const entry = dragged.current;
    const drop = entry && lastPointer.current ? pick(lastPointer.current.x, lastPointer.current.y, entry) : null;
    const onDrop = ctx.current.onDrop;
    end();
    if (entry && drop) onDrop(entry.path, drop);
  };

  const latest = useRef({ start, move, release, end });
  latest.current = { start, move, release, end };
  /** 누른 자리. 끌기를 넘겨받을 때의 gestureState x0·y0 는 누른 자리가 아니라 넘겨받은 순간의 자리라 따로 적는다. */
  const downAt = useRef({ x: 0, y: 0 });
  /**
   * 지금 누르고 있는 터치. 터치는 TOUCH_HOLD_MS 동안 가만히 누르고 있어야 끌고, 그 전에 움직이면 목록 스크롤로 넘긴다
   * (태블릿에서 목록을 스크롤하려다 행이 끌려가지 않게). 없으면 마우스(또는 누르지 않음)다.
   */
  const touch = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | null; held: boolean } | null>(null);
  const [holding, setHolding] = useState(false);
  const releaseTouch = () => {
    const t = touch.current;
    touch.current = null;
    if (t?.timer) clearTimeout(t.timer);
    if (t?.held) setHolding(false);
  };
  const touchHandlers = {
    onTouchStart: (e: GestureResponderEvent) => {
      releaseTouch();
      if (!ctx.current.enabled) return;
      const t = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, timer: null as ReturnType<typeof setTimeout> | null, held: false };
      t.timer = setTimeout(() => {
        t.timer = null;
        t.held = true;
        setHolding(true);
      }, TOUCH_HOLD_MS);
      touch.current = t;
    },
    onTouchMove: (e: GestureResponderEvent) => {
      const t = touch.current;
      if (t && !t.held && Math.abs(e.nativeEvent.pageX - t.x) + Math.abs(e.nativeEvent.pageY - t.y) > TOUCH_SLOP) releaseTouch();
    },
    onTouchEnd: releaseTouch,
    onTouchCancel: releaseTouch,
  };
  const pan = useRef(
    PanResponder.create({
      // 누를 때 자리만 적고 응답자는 되지 않는다(행 누르기·단추는 그대로 동작).
      onStartShouldSetPanResponderCapture: (e) => {
        downAt.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_e, g) =>
        ctx.current.enabled && (touch.current ? touch.current.held : Math.abs(g.dy) > 4 || Math.abs(g.dx) > 4),
      onPanResponderGrant: (_e, g) => {
        lastPointer.current = { x: g.moveX || g.x0, y: g.moveY || g.y0 };
        latest.current.start(downAt.current.x, downAt.current.y);
      },
      onPanResponderMove: (_e, g) => latest.current.move(g.moveX, g.moveY),
      onPanResponderRelease: () => latest.current.release(),
      onPanResponderTerminate: () => latest.current.end(),
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;

  /** 이번 화면의 행·트리·놓기 콜백을 알린다. enabled 가 false 면(좁은 화면·검색 중) 끌지 않는다. */
  const bind = (next: DragContext) => {
    ctx.current = next;
  };

  return { state, holding, heights, listRef, scrollRef, scrollY, panHandlers: { ...pan.panHandlers, ...touchHandlers }, bind };
}

export function Sidebar({
  theme,
  compact,
  root,
  entries,
  onCreate,
  onOpen,
  onChanged,
  onCollapse,
}: {
  theme: PluginTheme;
  compact: boolean;
  root: string;
  entries: NoteEntry[];
  onCreate(parent: string, kind: "folder" | "page"): Promise<string | null>;
  onOpen(path: string, toSide?: boolean): void;
  /** 이름 바꾸기·옮기기·지우기 뒤 트리를 다시 읽는다. */
  onChanged(): void;
  onCollapse(): void;
}) {
  const store = useStore();
  const layout = useLayout();
  const toast = useToast();
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState<NoteEntry | null>(null);
  const [mode, setMode] = useState<Mode>("rename");
  /** 행 메뉴(우클릭·「…」). x·y 는 사이드바 기준 위치. */
  const [pop, setPop] = useState<{ entry: NoteEntry; x: number; y: number; key: number; closing: boolean } | null>(null);
  const closePop = () => setPop((p) => (p && !p.closing ? { ...p, closing: true } : p));
  const rootRef = useRef<View>(null);
  const [rootSize, setRootSize] = useState({ width: 0, height: 0 });
  const drag = useTreeDrag(rootRef);
  const dragged = drag.state ? entries.find((e) => e.path === drag.state!.path) : undefined;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  /** 행 콜백이 늘 최신 상태로 일하게 한다(MemoRow 가 함수 바뀜으로는 다시 그리지 않으므로). 아래 조기 return 앞에 둔다. */
  const rowActions = useRef({ press: (_e: NoteEntry) => {}, add: (_e: NoteEntry) => {}, menu: (_e: NoteEntry, _x: number, _y: number) => {} });
  // 페이지가 많아도 처음엔 ROW_PAGE 줄만 그리고, 끝 가까이 내리면 더 그린다. 찾는 말을 바꾸면 처음으로 돌아간다.
  const [limit, setLimit] = useState(ROW_PAGE);
  useEffect(() => setLimit(ROW_PAGE), [filter]);
  // busy 상태는 다음 렌더에 반영되므로, Enter·더블클릭 같은 연타는 ref 로 막는다.
  const running = useRef(false);
  if (!layout) return null;
  const activePane = layout.panes.find((p) => p.id === layout.activePane);
  const activePath = activePane?.active ?? null;
  /** 새 페이지는 지금 보는 페이지가 있는 폴더에 만든다. */
  const here = activePath ? parentOf(activePath) : "";

  const openPop = (entry: NoteEntry, pageX: number, pageY: number) => {
    // 누른 자리(창 기준)를 사이드바 기준으로 바꿔 그 자리에 메뉴를 띄운다.
    rootRef.current?.measureInWindow((x, y) => setPop({ entry, x: pageX - x, y: pageY - y, key: Date.now(), closing: false }));
  };
  const openMenu = (entry: NoteEntry, start: Mode) => {
    setTarget(entry);
    setMode(start);
    setName(titleOf(entry.path));
  };
  const closeMenu = () => setTarget(null);
  const run = async (fn: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await fn();
      closeMenu();
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const createFolder = async (parent: string) => {
    const path = await onCreate(parent, "folder");
    // 새 폴더는 바로 이름을 짓게 한다.
    if (path) openMenu({ path, kind: "folder" }, "rename");
  };

  /** 끌어 놓기를 마쳤다: 폴더 안이면 맨 끝에, 행 사이면 그 자리에 놓는다. */
  const onDrop = (path: string, drop: Drop) => {
    const parent = drop.kind === "into" ? drop.folder : drop.parent;
    const index = drop.kind === "into" ? entries.filter((e) => parentOf(e.path) === drop.folder && e.path !== path).length : drop.index;
    void run(async () => {
      if (parent) store.toggleFolder(parent, true);
      await store.place(path, parent, index);
    });
  };

  const q = filter.trim().toLowerCase();
  const rows = q
    ? entries.filter((e) => e.kind === "page" && e.path.toLowerCase().includes(q))
    : visible(entries, layout.expanded);
  // 열려 있는 페이지 줄은 늘 그린다.
  const shown = rows.slice(0, Math.max(limit, rows.findIndex((e) => e.path === activePath) + 1));
  drag.bind({ rows: shown, entries, enabled: !compact && !q, onDrop });
  const expandedSet = new Set(layout.expanded);
  rowActions.current = {
    press: (e) => (e.kind === "folder" ? store.toggleFolder(e.path) : onOpen(e.path)),
    add: (e) => {
      store.toggleFolder(e.path, true);
      void onCreate(e.path, "page");
    },
    menu: (e, x, y) => openPop(e, x, y),
  };
  const folders = entries.filter((e) => e.kind === "folder");
  const moveTargets = target
    ? ["", ...folders.map((f) => f.path)].filter((f) => f !== parentOf(target.path) && f !== target.path && !f.startsWith(`${target.path}/`))
    : [];

  const menuItems = (entry: NoteEntry) => {
    const close = closePop;
    const items: { icon: string; label: string; danger?: boolean; run(): void }[] = [];
    if (entry.kind === "folder") {
      items.push({
        icon: "FilePlus",
        label: "이 폴더에 새 페이지",
        run: () => {
          store.toggleFolder(entry.path, true);
          void onCreate(entry.path, "page");
        },
      });
      items.push({
        icon: "FolderPlus",
        label: "이 폴더에 새 폴더",
        run: () => {
          store.toggleFolder(entry.path, true);
          void createFolder(entry.path);
        },
      });
    } else {
      items.push({ icon: "FileText", label: "열기", run: () => onOpen(entry.path) });
      if (!compact) items.push({ icon: "Columns2", label: "오른쪽 칸에 열기", run: () => onOpen(entry.path, true) });
    }
    items.push({ icon: "Pencil", label: "이름 바꾸기", run: () => openMenu(entry, "rename") });
    items.push({ icon: "FolderInput", label: "다른 폴더로 옮기기", run: () => openMenu(entry, "move") });
    items.push({
      icon: "Copy",
      label: "파일 경로 복사",
      run: () =>
        void copyText(root.includes("\\") ? `${root}\\${entry.path.replaceAll("/", "\\")}` : `${root}/${entry.path}`).then(
          () => toast.show("경로를 복사했습니다. 세션에 붙여 넣어 참고하게 할 수 있습니다"),
          () => toast.error("복사하지 못했습니다"),
        ),
    });
    items.push({ icon: "Trash2", label: "삭제", danger: true, run: () => openMenu(entry, "delete") });
    return items.map((item) => (
      <MenuItem
        key={item.label}
        theme={theme}
        dense
        icon={item.icon}
        label={item.label}
        danger={item.danger}
        onPress={() => {
          close();
          item.run();
        }}
      />
    ));
  };
  // 메뉴가 사이드바 밖으로 나가지 않게 자리를 맞춘다. 아래가 모자라면 누른 자리 위로 띄운다.
  const popHeight = pop ? menuItems(pop.entry).length * 30 + 10 : 0;
  const popLeft = pop ? Math.max(4, Math.min(pop.x, rootSize.width - MENU_WIDTH - 4)) : 0;
  const popTop = pop ? (pop.y + 4 + popHeight > rootSize.height ? Math.max(4, pop.y - popHeight - 4) : pop.y + 4) : 0;

  return (
    <View
      ref={rootRef}
      onLayout={(event) => setRootSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
      style={{ flex: 1, backgroundColor: theme.colors.surface1 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: SPACE[4], paddingRight: SPACE[2], height: 44, gap: SPACE[0.5] }}>
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: "500" }}>메모장</Text>
        <IconButton theme={theme} compact={compact} icon="FilePlus" label="새 페이지" onPress={() => void onCreate(here, "page")} />
        <IconButton theme={theme} compact={compact} icon="FolderPlus" label="새 폴더" onPress={() => void createFolder("")} />
        <IconButton theme={theme} compact={compact} icon="PanelLeftClose" label="사이드바 접기" onPress={onCollapse} />
      </View>
      <View style={{ paddingHorizontal: SPACE[3], paddingBottom: SPACE[2] }}>
        <FieldInput theme={theme} compact={compact} value={filter} onChangeText={setFilter} placeholder="페이지 찾기" />
      </View>
      <View ref={drag.listRef} {...drag.panHandlers} style={{ flex: 1 }}>
      <ScrollView
        ref={drag.scrollRef}
        // 터치로 끌 준비가 되면 스크롤을 멈춰 끄는 손가락에 목록이 따라 움직이지 않게 한다.
        scrollEnabled={!drag.holding}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: SPACE[4], flexGrow: 1 }}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent: { layoutMeasurement, contentOffset, contentSize } }) => {
          drag.scrollY.current = contentOffset.y;
          if (shown.length < rows.length && layoutMeasurement.height + contentOffset.y >= contentSize.height - 400) setLimit(shown.length + ROW_PAGE);
        }}
      >
        {rows.length === 0 ? (
          <View style={{ padding: SPACE[4], gap: SPACE[3], alignItems: "flex-start" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>{q ? "찾는 페이지가 없습니다." : "아직 페이지가 없습니다."}</Text>
            {/* 넓은 화면은 칸 안에도 같은 단추가 있어 하나만 둔다. */}
            {q || !compact ? null : <Button theme={theme} compact={compact} icon="FilePlus" label="새 페이지" onPress={() => void onCreate("", "page")} />}
          </View>
        ) : (
          shown.map((entry) => {
            const folder = entry.kind === "folder";
            const expanded = expandedSet.has(entry.path);
            return (
              <MemoRow
                key={entry.path}
                theme={theme}
                compact={compact}
                entry={entry}
                depth={q ? 0 : entry.path.split("/").length - 1}
                subtitle={q ? parentOf(entry.path) || undefined : undefined}
                active={entry.path === activePath}
                expanded={expanded}
                onPress={() => rowActions.current.press(entry)}
                onAdd={folder ? () => rowActions.current.add(entry) : undefined}
                menuOpen={pop?.entry.path === entry.path && !pop.closing}
                onMenu={(x, y) => rowActions.current.menu(entry, x, y)}
                dragging={drag.state?.path === entry.path}
                dropInto={drag.state?.drop?.kind === "into" && drag.state.drop.folder === entry.path}
                onLayout={(height) => drag.heights.current.set(entry.path, height)}
              />
            );
          })
        )}
        {drag.state?.drop?.kind === "between" ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              // 맨 위 틈(lineY 0)은 선 절반이 스크롤 영역 밖으로 잘려 안 보이므로 0 아래로 내리지 않는다.
              top: Math.max(0, drag.state.drop.lineY - 1),
              left: BASE_X + drag.state.drop.depth * INDENT,
              right: SPACE[1.5],
              height: 2,
              borderRadius: 1,
              backgroundColor: theme.colors.accent,
            }}
          />
        ) : null}
      </ScrollView>
      </View>
      <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: SPACE[1] }}>
        <Trash
          theme={theme}
          compact={compact}
          onRestored={(path, kind) => {
            onChanged();
            if (kind === "page") onOpen(path);
          }}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="메모장 폴더 경로 복사"
        onPress={() => void copyText(root).then(() => toast.show("메모장 폴더 경로를 복사했습니다"), () => toast.error("복사하지 못했습니다"))}
        style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1.5], paddingHorizontal: SPACE[4], paddingVertical: 10 }}
      >
        <Icon name="HardDrive" size={13} color={theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          {root.replace(/^(\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, "~")}
        </Text>
      </Pressable>

      {drag.state && dragged ? (
        // 끌고 있는 항목. 포인터 오른쪽 아래에 붙어 따라다닌다.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: drag.state.x + 10,
            top: drag.state.y - 14,
            zIndex: 30,
            maxWidth: 240,
            flexDirection: "row",
            alignItems: "center",
            gap: SPACE[1.5],
            paddingVertical: 5,
            paddingHorizontal: SPACE[2],
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
            opacity: 0.95,
            ...({ boxShadow: "0 6px 20px rgba(0, 0, 0, 0.3)", transform: "rotate(-1.5deg)" } as object),
          }}
        >
          <Icon name={dragged.kind === "folder" ? "Folder" : "FileText"} size={16} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
            {titleOf(dragged.path)}
          </Text>
        </View>
      ) : null}

      {pop ? (
        <>
          {/* 휴대폰처럼 바깥 클릭 감시가 없는 곳에서는 사이드바 빈 곳을 눌러 닫는다. */}
          {Platform.OS === "web" ? null : (
            <Pressable accessibilityLabel="메뉴 닫기" onPress={closePop} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 }} />
          )}
          <Popover
            key={pop.key}
            theme={theme}
            left={popLeft}
            top={popTop}
            closing={pop.closing}
            onRequestClose={closePop}
            onClosed={() => setPop((p) => (p?.key === pop.key ? null : p))}
          >
            {menuItems(pop.entry)}
          </Popover>
        </>
      ) : null}

      <Modal title={target ? titleOf(target.path) : ""} open={target !== null} onOpenChange={(open) => (open ? null : closeMenu())}>
        <Modal.Content>
          {target && mode === "rename" ? (
            <View style={{ gap: SPACE[4] }}>
              <FieldInput
                theme={theme}
                compact={compact}
                value={name}
                onChangeText={setName}
                autoFocus
                selectTextOnFocus
                onSubmitEditing={() => name.trim() && void run(() => store.rename(target.path, name))}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2] }}>
                <Button theme={theme} compact={compact} label="취소" onPress={closeMenu} />
                <Button theme={theme} compact={compact} variant="default" label="저장" disabled={busy || !name.trim()} onPress={() => void run(() => store.rename(target.path, name))} />
              </View>
            </View>
          ) : null}
          {target && mode === "move" ? (
            <View style={{ gap: SPACE[0.5] }}>
              {moveTargets.length === 0 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>옮길 수 있는 폴더가 없습니다.</Text> : null}
              {moveTargets.map((folder) => (
                <MenuItem
                  key={folder || "/"}
                  theme={theme}
                  icon={folder ? "Folder" : "House"}
                  label={folder ? folder.split("/").join(" / ") : "맨 위(메모장)"}
                  onPress={() =>
                    void run(async () => {
                      if (folder) store.toggleFolder(folder, true);
                      await store.move(target.path, folder);
                    })
                  }
                />
              ))}
            </View>
          ) : null}
          {target && mode === "delete" ? (
            <View style={{ gap: SPACE[4] }}>
              <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 6 }}>
                {target.kind === "folder" ? "이 폴더와 그 안의 페이지를 모두 지웁니다." : "이 페이지를 지웁니다."} 사이드바 아래 「휴지통」 에서 되살릴 수
                있습니다.
              </Text>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2] }}>
                <Button theme={theme} compact={compact} label="취소" onPress={closeMenu} />
                <Button theme={theme} compact={compact} variant="destructive" label="삭제" disabled={busy} onPress={() => void run(() => store.remove(target.path))} />
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    </View>
  );
}
