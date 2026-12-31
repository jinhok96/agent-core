import type { PluginTheme } from "@getpaseo/plugin";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, ScrollView, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { font, RADIUS, ShowMore, SPACE, useSecondPass, WEIGHT } from "./ui";
import { TOUCH_HOLD_MS, TOUCH_SLOP } from "./web";

export interface KanbanColumn {
  id: string;
  title: string;
  icon?: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Drag {
  id: string;
  pointer: { x: number; y: number };
  /** 카드 왼쪽 위에서 포인터까지 거리. 측정이 끝나기 전에는 null. */
  offset: { x: number; y: number } | null;
  width: number;
  target: { column: string; index: number } | null;
}

/** 칸은 최소 288px, 화면이 넓으면 400px 까지 늘어난다. */
const COLUMN_MIN = 288;
const COLUMN_MAX = 400;
const COLUMN_GAP = SPACE[3];

const EDGE = 64;
const SCROLL_STEP = 24;
const DRAG_THRESHOLD = 6;
/** 웹에서 끄는 동안 글자가 선택되지 않고, 길게 눌러도 iOS 메뉴가 뜨지 않게 한다. RN 타입에는 없는 웹 전용 스타일이다. */
const WEB_NO_SELECT = { userSelect: "none", WebkitTouchCallout: "none" } as object;

type TouchLike = { nativeEvent: { pageX: number; pageY: number } };

/** 칸마다 처음 그리는 카드 수. 카드가 수백 장이어도 화면을 여는 데 오래 걸리지 않게 하고, 나머지는 「더 보기」로 늘린다. */
const PAGE = 50;
/** 가장 낮은 카드(제목 한 줄, CardShell)에서 글자를 뺀 높이: 위아래 여백·테두리·줄 간격과 카드 사이 여백. */
const CARD_CHROME = 2 * SPACE[3] + 2 + 6 + SPACE[2];
/** 칸 머리(아이콘 높이와 여백)와 카드 목록 위 여백. */
const COLUMN_HEAD = SPACE[3] + 16 + SPACE[1] + SPACE[1];

type Measurable = View & { measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void };

function measure(view: Measurable | undefined | null): Promise<Rect | null> {
  return new Promise((resolve) => {
    if (!view) return resolve(null);
    view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
  });
}

/**
 * 끌 수 있는 카드. 마우스는 조금만 움직여도 끌고, 터치는 TOUCH_HOLD_MS 동안 가만히 누르고 있어야 끈다
 * (그 전에 움직이면 칸·보드 스크롤로 넘긴다). 눌러 둔 카드는 살짝 흐려져 이제 끌 수 있음을 알린다.
 * memo: 끄는 동안 포인터가 움직일 때마다 보드가 다시 그려지는데, 끄는 카드 말고는 그대로 두어 카드 수에 비례해 느려지지 않게 한다.
 */
const DraggableCard = memo(function DraggableCard({
  id,
  dimmed,
  onStart,
  onMove,
  onEnd,
  onHold,
  setRef,
  children,
}: {
  id: string;
  dimmed: boolean;
  onStart(id: string, x: number, y: number): void;
  onMove(x: number, y: number): void;
  onEnd(commit: boolean): void;
  /** 터치로 끌 준비가 됐거나(true) 풀렸을 때(false). 그동안 스크롤을 막는다. */
  onHold(held: boolean): void;
  setRef(id: string, view: View | null): void;
  children: ReactNode;
}) {
  const handlers = useRef({ onStart, onMove, onEnd, onHold });
  handlers.current = { onStart, onMove, onEnd, onHold };
  /** 지금 누르고 있는 터치. 없으면 마우스(또는 누르지 않음)다. */
  const touch = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | null; held: boolean } | null>(null);
  const [held, setHeld] = useState(false);
  const release = () => {
    const t = touch.current;
    touch.current = null;
    if (t?.timer) clearTimeout(t.timer);
    if (t?.held) {
      setHeld(false);
      handlers.current.onHold(false);
    }
  };
  const touchHandlers = {
    onTouchStart: (e: TouchLike) => {
      release();
      const t = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, timer: null as ReturnType<typeof setTimeout> | null, held: false };
      t.timer = setTimeout(() => {
        t.timer = null;
        t.held = true;
        setHeld(true);
        handlers.current.onHold(true);
      }, TOUCH_HOLD_MS);
      touch.current = t;
    },
    onTouchMove: (e: TouchLike) => {
      const t = touch.current;
      if (!t || t.held) return;
      if (Math.abs(e.nativeEvent.pageX - t.x) + Math.abs(e.nativeEvent.pageY - t.y) > TOUCH_SLOP) release();
    },
    onTouchEnd: release,
    onTouchCancel: release,
  };
  useEffect(() => release, []);
  const pan = useMemo(() => {
    // 터치는 오래 누른 뒤에만, 마우스는 조금 움직이면 끈다. 오래 누르고 그대로 떼면 메뉴다(web.ts holdReleaseProps).
    const moved = (_: unknown, g: { dx: number; dy: number }) =>
      touch.current ? touch.current.held && Math.abs(g.dx) + Math.abs(g.dy) > TOUCH_SLOP : Math.abs(g.dx) + Math.abs(g.dy) > DRAG_THRESHOLD;
    return PanResponder.create({
      onMoveShouldSetPanResponder: moved,
      onMoveShouldSetPanResponderCapture: moved,
      onPanResponderGrant: (_, g) => handlers.current.onStart(id, g.x0, g.y0),
      onPanResponderMove: (_, g) => handlers.current.onMove(g.moveX, g.moveY),
      onPanResponderRelease: () => handlers.current.onEnd(true),
      onPanResponderTerminate: () => handlers.current.onEnd(false),
      onPanResponderTerminationRequest: () => false,
    });
  }, [id]);
  return (
    <View ref={(view) => setRef(id, view)} {...pan.panHandlers} {...touchHandlers} style={{ opacity: dimmed ? 0.35 : held ? 0.7 : 1, ...WEB_NO_SELECT }}>
      {children}
    </View>
  );
});

/**
 * Trello 식 칸반. 카드를 끌어 다른 칸이나 같은 칸의 다른 자리에 놓으면 onMove 를 부른다.
 * 끄는 동안 칸 가장자리로 가면 가로로 저절로 넘어간다. 터치는 카드를 잠깐 누르고 있다가 끈다(바로 움직이면 스크롤).
 * 터치 기기에서는 카드의 이동 메뉴를 함께 쓴다.
 */
export function Kanban<T>({
  theme,
  columns,
  items,
  getId,
  getColumn,
  renderCard,
  renderFooter,
  startAt,
  plain = false,
  padding = 0,
  reveal,
  onMove,
}: {
  theme: PluginTheme;
  columns: readonly KanbanColumn[];
  items: readonly T[];
  getId(item: T): string;
  getColumn(item: T): string;
  renderCard(item: T, dragging: boolean): ReactNode;
  renderFooter?(column: KanbanColumn): ReactNode;
  /** 처음 보일 칸 id. 한 번에 칸 하나쯤 보이는 좁은 화면에서만 준다. */
  startAt?: string;
  /** 칸 하나짜리 목록으로 쓴다(칸 머리·바탕 없이 폭을 채움). */
  plain?: boolean;
  /** 보드 양옆 여백. 스크롤 영역 안에 두어 가로로 넘길 때 칸이 화면 끝까지 이어진다. */
  padding?: number;
  /** 이 칸이 화면 밖이면 보이게 넘긴다(내용 칸이 열려 보드가 좁아졌을 때). */
  reveal?: string | null;
  onMove(item: T, column: string, index: number): void;
}) {
  const rootRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const columnRefs = useRef(new Map<string, View>());
  const cardRefs = useRef(new Map<string, View>());
  const scrollX = useRef(0);
  const layout = useRef<{
    root: Rect;
    scrollX: number;
    columns: { id: string; rect: Rect }[];
    cards: Map<string, Rect>;
  } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const started = useRef(false);
  const columnBoxes = useRef(new Map<string, { x: number; width: number }>());
  const viewWidth = useRef(0);
  const showColumn = () => {
    const box = reveal ? columnBoxes.current.get(reveal) : undefined;
    if (!box || !viewWidth.current) return;
    const left = scrollX.current;
    if (box.x < left) scrollRef.current?.scrollTo({ x: Math.max(0, box.x - padding), animated: true });
    else if (box.x + box.width > left + viewWidth.current) scrollRef.current?.scrollTo({ x: box.x + box.width + padding - viewWidth.current, animated: true });
  };
  useEffect(showColumn, [reveal]);
  /** 넓게 열었다가 창을 줄이거나 폴드를 접어 startAt 이 뒤늦게 생긴 경우. 이미 옆으로 넘겼으면 그대로 둔다. */
  useEffect(() => {
    const box = startAt ? columnBoxes.current.get(startAt) : undefined;
    if (!box || started.current || scrollX.current > 0) return;
    started.current = true;
    scrollRef.current?.scrollTo({ x: Math.max(0, box.x - COLUMN_GAP), animated: false });
  }, [startAt]);
  /** 칸별로 그리는 카드 수(PAGE 부터 「더 보기」로 늘린다). */
  const [limits, setLimits] = useState<Record<string, number>>({});
  /** 처음에는 창 높이를 가장 낮은 카드로 채울 만큼만 그리고(보이는 자리는 늘 찬다), 화면 밖 카드는 바로 이어 그린다. */
  const firstPage = Math.ceil((useWindowDimensions().height - COLUMN_HEAD) / (font(theme).body + CARD_CHROME));
  const complete = useSecondPass();
  /** 카드 내용. 끄는 동안(카드 목록·renderCard 가 그대로인 동안) 다시 만들지 않는다. */
  const rendered = useMemo(() => new Map(items.map((item) => [getId(item), renderCard(item, false)])), [items, getId, renderCard]);
  /** 터치로 끌 준비가 된 카드가 있으면 스크롤을 멈춰, 끄는 손가락에 보드가 따라 움직이지 않게 한다. */
  const [holding, setHolding] = useState(false);
  const locked = Boolean(drag) || holding;

  const byColumn = useMemo(() => {
    const map = new Map<string, T[]>(columns.map((c) => [c.id, []]));
    for (const item of items) map.get(getColumn(item))?.push(item);
    return map;
  }, [columns, items, getColumn]);

  const update = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const targetAt = useCallback(
    (x: number, y: number, draggedId: string) => {
      const l = layout.current;
      if (!l) return null;
      const shift = scrollX.current - l.scrollX;
      const column = l.columns.find((c) => x >= c.rect.x - shift && x <= c.rect.x - shift + c.rect.width);
      if (!column) return null;
      const others = (byColumn.get(column.id) ?? []).filter((item) => getId(item) !== draggedId);
      let index = 0;
      for (const item of others) {
        const rect = l.cards.get(getId(item));
        if (rect && rect.y + rect.height / 2 < y) index += 1;
      }
      return { column: column.id, index };
    },
    [byColumn, getId],
  );

  const onStart = useCallback(
    (id: string, x: number, y: number) => {
      update({ id, pointer: { x, y }, offset: null, width: COLUMN_MIN - 16, target: null });
      void (async () => {
        const root = await measure(rootRef.current as Measurable | null);
        const cols = await Promise.all(
          columns.map(async (c) => ({ id: c.id, rect: await measure(columnRefs.current.get(c.id) as Measurable) })),
        );
        const cards = new Map<string, Rect>();
        await Promise.all(
          [...cardRefs.current.entries()].map(async ([cardId, view]) => {
            const rect = await measure(view as Measurable);
            if (rect) cards.set(cardId, rect);
          }),
        );
        const current = dragRef.current;
        const own = cards.get(id);
        if (!root || !current || current.id !== id || !own) return;
        layout.current = {
          root,
          scrollX: scrollX.current,
          columns: cols.filter((c): c is { id: string; rect: Rect } => c.rect !== null),
          cards,
        };
        update({
          ...current,
          offset: { x: x - own.x, y: y - own.y },
          width: own.width,
          target: targetAt(current.pointer.x, current.pointer.y, id),
        });
      })();
    },
    [columns, targetAt],
  );

  const onDragMove = useCallback(
    (x: number, y: number) => {
      const current = dragRef.current;
      if (!current) return;
      const root = layout.current?.root;
      if (root) {
        if (x > root.x + root.width - EDGE) scrollRef.current?.scrollTo({ x: scrollX.current + SCROLL_STEP, animated: false });
        else if (x < root.x + EDGE) scrollRef.current?.scrollTo({ x: Math.max(0, scrollX.current - SCROLL_STEP), animated: false });
      }
      update({ ...current, pointer: { x, y }, target: targetAt(x, y, current.id) });
    },
    [targetAt],
  );

  const onEnd = useCallback(
    (commit: boolean) => {
      const current = dragRef.current;
      update(null);
      layout.current = null;
      if (!commit || !current?.target) return;
      const item = items.find((i) => getId(i) === current.id);
      if (!item) return;
      const fromColumn = getColumn(item);
      const fromIndex = (byColumn.get(fromColumn) ?? []).indexOf(item);
      if (fromColumn === current.target.column && fromIndex === current.target.index) return;
      onMove(item, current.target.column, current.target.index);
    },
    [items, getId, getColumn, byColumn, onMove],
  );

  const setCardRef = useCallback((id: string, view: View | null) => {
    if (view) cardRefs.current.set(id, view);
    else cardRefs.current.delete(id);
  }, []);

  const dragged = drag ? items.find((i) => getId(i) === drag.id) : undefined;
  const root = layout.current?.root;

  const placeholder = <View style={{ height: 2, borderRadius: RADIUS.full, backgroundColor: theme.colors.accent }} />;

  return (
    <View ref={rootRef} style={{ flex: 1 }}>
      <ScrollView
        ref={scrollRef}
        horizontal
        scrollEnabled={!locked}
        onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrollX.current = e.nativeEvent.contentOffset.x;
        }}
        scrollEventThrottle={16}
        onLayout={(e) => {
          const shrunk = e.nativeEvent.layout.width < viewWidth.current;
          viewWidth.current = e.nativeEvent.layout.width;
          if (shrunk) showColumn();
        }}
        // flexGrow 로 화면 너비만큼 펼쳐 칸이 COLUMN_MAX 까지 늘어나게 한다. 좁으면 가로로 스크롤된다.
        contentContainerStyle={{ flexGrow: 1, gap: COLUMN_GAP, paddingHorizontal: padding, paddingBottom: SPACE[3], alignItems: "stretch" }}
      >
        {columns.map((column) => {
          const cards = byColumn.get(column.id) ?? [];
          const isTarget = drag?.target?.column === column.id;
          const visible = cards.filter((c) => getId(c) !== drag?.id);
          const limit = limits[column.id] ?? PAGE;
          // 끄는 카드가 「더 보기」 뒤에 있으면 놓기 전까지 함께 그린다(끄는 동안 사라지지 않게).
          const shown = cards.filter((c, i) => i < (complete ? limit : Math.min(limit, firstPage)) || getId(c) === drag?.id);
          let position = 0;
          return (
            <View
              key={column.id}
              ref={(view) => {
                if (view) columnRefs.current.set(column.id, view);
                else columnRefs.current.delete(column.id);
              }}
              onLayout={(e) => {
                const { x, width } = e.nativeEvent.layout;
                columnBoxes.current.set(column.id, { x, width });
                if (column.id !== startAt || started.current) return;
                started.current = true;
                scrollRef.current?.scrollTo({ x: Math.max(0, x - COLUMN_GAP), animated: false });
              }}
              style={{
                flexGrow: 1,
                flexShrink: 0,
                // 내용 폭(카드 글 길이)이 아니라 이 폭을 기준으로 펼친다. 없으면 칸이 COLUMN_MAX 까지 벌어져 뒤 칸이 화면 밖으로 밀린다.
                width: COLUMN_MIN,
                flexBasis: COLUMN_MIN,
                minWidth: COLUMN_MIN,
                maxWidth: plain ? undefined : COLUMN_MAX,
                borderRadius: RADIUS.lg,
                backgroundColor: plain ? "transparent" : isTarget ? theme.colors.surface2 : theme.colors.surface1,
                maxHeight: "100%",
              }}
            >
              {plain ? null : (
                <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingHorizontal: SPACE[3], paddingTop: SPACE[3], paddingBottom: SPACE[1] }}>
                  {column.icon ? <Icon name={column.icon} size={16} color={theme.colors.foregroundMuted} /> : null}
                  <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{column.title}</Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{cards.length}</Text>
                </View>
              )}
              <ScrollView scrollEnabled={!locked} style={{ flexGrow: 0 }} // 위 여백: 맨 위 카드·입력칸의 포커스 테두리가 스크롤 영역 끝에서 잘리지 않게 한다.
                contentContainerStyle={plain ? { gap: SPACE[0.5] } : { gap: SPACE[2], paddingHorizontal: SPACE[2], paddingTop: SPACE[1], paddingBottom: SPACE[2] }}>
                {shown.map((item) => {
                  const id = getId(item);
                  // 끄는 카드를 뺀 순번(놓일 자리 표시와 견준다).
                  const at = id === drag?.id ? -1 : position++;
                  return (
                    <Fragment key={id}>
                      {isTarget && drag?.target?.index === at ? placeholder : null}
                      <DraggableCard
                        id={id}
                        dimmed={drag?.id === id}
                        onStart={onStart}
                        onMove={onDragMove}
                        onEnd={onEnd}
                        onHold={setHolding}
                        setRef={setCardRef}
                      >
                        {rendered.get(id)}
                      </DraggableCard>
                    </Fragment>
                  );
                })}
                {isTarget && drag?.target && drag.target.index >= Math.min(visible.length, position) ? placeholder : null}
                {cards.length > limit ? (
                  <ShowMore theme={theme} rest={cards.length - limit} onPress={() => setLimits((prev) => ({ ...prev, [column.id]: limit + PAGE }))} />
                ) : null}
                {renderFooter?.(column)}
              </ScrollView>
            </View>
          );
        })}
      </ScrollView>
      {drag && dragged && drag.offset && root ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: drag.pointer.x - root.x - drag.offset.x,
            top: drag.pointer.y - root.y - drag.offset.y,
            width: drag.width,
            opacity: 0.95,
          }}
        >
          {renderCard(dragged, true)}
        </View>
      ) : null}
    </View>
  );
}
