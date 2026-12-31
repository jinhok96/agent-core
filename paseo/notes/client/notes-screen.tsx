import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, PanResponder, Pressable, Text, View, type LayoutChangeEvent, useWindowDimensions } from "react-native";
import { createNote, listNotes, noteChanges, titleOf, type Pane } from "../shared/contracts";
import { PageEditor } from "./editor";
import { FrameEditor } from "./frame-editor";
import { Sidebar } from "./sidebar";
import { MAX_PANES, NotesProvider, useLayout, useStore } from "./store";
import { Button, errorText, font, IconButton, SPACE, TOUCH } from "./ui";
import { postToAllFrames, setFramesInteractive, WEB } from "./web";

type PressState = { pressed: boolean; hovered?: boolean };

const TREE_KEY = ["notes", "tree"];
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 480;
/** 이보다 좁으면 페이지 목록과 본문을 나란히 두지 않고 번갈아 보여 준다. */
const SPLIT_MIN = 620;
/** 분할 칸 하나의 최소 폭(px). 이보다 좁아지면 탭 제목과 편집기 글이 깨진다. */
const PANE_MIN_PX = 280;

/** 세로 경계를 끌어 너비를 바꾼다. onMove 에는 누른 뒤 움직인 거리(dx)를 준다. */
function Divider({ theme, label, onStart, onMove }: { theme: PluginTheme; label: string; onStart(): void; onMove(dx: number): void }) {
  const handlers = useRef({ onStart, onMove });
  handlers.current = { onStart, onMove };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        // 끄는 동안 편집기(iframe) 위를 지나도 마우스를 놓치지 않게 한다.
        setFramesInteractive(false);
        handlers.current.onStart();
      },
      onPanResponderMove: (_e, g) => handlers.current.onMove(g.dx),
      onPanResponderRelease: () => setFramesInteractive(true),
      onPanResponderTerminate: () => setFramesInteractive(true),
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;
  // cursor 는 RN Web 에서만 쓰인다(RN 타입에는 col-resize 가 없다).
  const webStyle = { cursor: "col-resize" } as object;
  return (
    <View {...responder.panHandlers} accessibilityLabel={label} style={[{ width: 7, marginHorizontal: -3, zIndex: 1, alignItems: "center" }, webStyle]}>
      <View style={{ width: 1, flex: 1, backgroundColor: theme.colors.border }} />
    </View>
  );
}

function Tab({ theme, title, active, focused, onPress, onClose }: { theme: PluginTheme; title: string; active: boolean; focused: boolean; onPress(): void; onClose(): void }) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={title}
      onPress={onPress}
      style={({ hovered }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[1],
        height: 36,
        maxWidth: 220,
        paddingLeft: SPACE[3],
        paddingRight: SPACE[1],
        borderTopWidth: 2,
        borderTopColor: active && focused ? theme.colors.accent : "transparent",
        borderRightWidth: 1,
        borderRightColor: theme.colors.border,
        backgroundColor: active ? theme.colors.surface0 : hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      {({ hovered }: PressState) => (
        <>
          <Icon name="FileText" size={14} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13 }}>
            {title}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title} 탭 닫기`}
            hitSlop={4}
            onPress={onClose}
            style={({ hovered: over }: PressState) => ({
              width: TOUCH ? 28 : 20,
              height: TOUCH ? 28 : 20,
              borderRadius: 4,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: over ? theme.colors.surface2 : "transparent",
              opacity: active || hovered ? 1 : 0,
              // 보이지 않을 때는 눌리지 않게 한다(터치 화면에는 hover 가 없어 보이지 않는 X 가 눌렸다).
              pointerEvents: active || hovered ? "auto" : "none",
            })}
          >
            <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
          </Pressable>
        </>
      )}
    </Pressable>
  );
}

function PaneView({
  theme,
  compact,
  pane,
  focused,
  showSidebarButton,
  canSplit,
  canClose,
  onOpenSidebar,
  onNewPage,
}: {
  theme: PluginTheme;
  compact: boolean;
  pane: Pane;
  focused: boolean;
  showSidebarButton: boolean;
  canSplit: boolean;
  canClose: boolean;
  onOpenSidebar(): void;
  onNewPage(): void;
}) {
  const store = useStore();
  const openNote = useCallback((path: string) => store.open(path, pane.id), [store, pane.id]);
  // 데스크톱 편집기(iframe)를 띄우지 못하면(원격 데몬 등) 이 칸만 간단 편집기로 바꿔 쓴다.
  const [simple, setSimple] = useState(false);
  const empty = compact ? "사이드바 단추로 페이지를 고르거나 새로 만드세요." : showSidebarButton ? "사이드바를 펴서 페이지를 고르거나 새로 만드세요." : "왼쪽에서 페이지를 고르거나 새로 만드세요.";
  return (
    <View
      style={{ flex: 1, minWidth: 0, backgroundColor: theme.colors.surface0 }}
      // 칸 안을 누르면 그 칸이 지금 칸이 된다(사이드바에서 연 페이지가 들어갈 칸).
      onStartShouldSetResponderCapture={() => {
        store.focusPane(pane.id);
        return false;
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "stretch", height: compact || TOUCH ? 44 : 36, backgroundColor: theme.colors.surface1, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        {showSidebarButton ? (
          <View style={{ justifyContent: "center", paddingHorizontal: SPACE[1] }}>
            <IconButton theme={theme} compact={compact} icon="PanelLeftOpen" label="사이드바 펴기" onPress={onOpenSidebar} />
          </View>
        ) : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }}>
          {pane.tabs.map((path) => (
            <Tab
              key={path}
              theme={theme}
              title={titleOf(path)}
              active={pane.active === path}
              focused={focused}
              onPress={() => store.select(pane.id, path)}
              onClose={() => store.close(pane.id, path)}
            />
          ))}
        </ScrollView>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: SPACE[1] }}>
          {canSplit && pane.active ? <IconButton theme={theme} compact={compact} icon="Columns2" label="오른쪽으로 분할" onPress={() => store.openToSide(pane.id)} /> : null}
          {canClose ? <IconButton theme={theme} compact={compact} icon="X" label="이 칸 닫기" onPress={() => store.closePane(pane.id)} /> : null}
        </View>
      </View>
      {pane.active ? (
        // 데스크톱 편집기(iframe)는 넓은 웹 화면에서만. 휴대폰·좁은 화면은 간단 편집기를 쓴다.
        WEB && !compact && !simple ? (
          <FrameEditor
            key={pane.id}
            path={pane.active}
            theme={theme}
            onOpenNote={openNote}
            onClose={() => store.close(pane.id, pane.active!)}
            onFocus={() => store.focusPane(pane.id)}
            onFallback={() => setSimple(true)}
          />
        ) : (
          <PageEditor key={pane.id} path={pane.active} theme={theme} compact={compact} onClose={() => store.close(pane.id, pane.active!)} />
        )
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[3], padding: SPACE[6] }}>
          <Icon name="NotebookPen" size={28} color={theme.colors.foregroundMuted} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body, textAlign: "center" }}>{empty}</Text>
          <Button theme={theme} compact={compact} variant="default" icon="FilePlus" label="새 페이지" onPress={onNewPage} />
        </View>
      )}
    </View>
  );
}

function Notes({ theme, layout: surface, narrow }: PluginScreenProps & { narrow: boolean }) {
  const compact = surface.compact;
  const store = useStore();
  const layout = useLayout();
  const toast = useToast();
  const queryClient = useQueryClient();
  const list = useRpc(listNotes);
  const create = useRpc(createNote);
  const tree = useQuery({ queryKey: TREE_KEY, queryFn: () => list({}) });
  const refresh = useCallback(() => void queryClient.invalidateQueries({ queryKey: TREE_KEY }), [queryClient]);

  // 에이전트가 쓰거나 파일을 직접 고쳐도 트리와 열린 페이지에 바로 보이게 한다.
  // 페이지가 생기거나 없어졌을 때만 사이드바를 다시 읽는다. 내용 변경은 열린 편집기에만 알린다.
  // 플러그인이 다시 뜨거나 연결이 끊기면 구독이 닫힌다. 그때 다시 구독하고, 놓친 변경이 있을 수 있어 열린 페이지를 다시 확인한다.
  const [attempt, setAttempt] = useState(0);
  const recheckAll = useCallback(() => {
    refresh();
    const open = [...new Set([...store.openPaths(), ...(store.layout?.panes.flatMap((p) => p.tabs) ?? [])])];
    if (open.length === 0) return;
    store.onExternalChange(open);
    postToAllFrames({ type: "changes", paths: open, hashes: {} });
  }, [refresh, store]);
  const subscription = useSubscription(noteChanges, { attempt }, (event) => {
    if (event.structural) {
      // 세션 등이 만든 새 페이지를 알린다(내가 방금 만든 것은 빼고).
      const known = new Set(tree.data?.entries.map((e) => e.path));
      const added = Object.entries(event.hashes).filter(([p, hash]) => hash && !known.has(p) && !createdHere.current.has(p)).map(([p]) => p);
      if (added.length > 0) toast.show(added.length === 1 ? `「${titleOf(added[0])}」 페이지가 생겼습니다` : `페이지 ${added.length}개가 생겼습니다`);
      refresh();
    }
    store.onExternalChange(event.paths);
    postToAllFrames({ type: "changes", paths: event.paths, hashes: event.hashes });
  });

  const wasLive = useRef(false);
  useEffect(() => {
    if (subscription.status === "live") {
      // 처음이 아니라 다시 이어진 것이면 그사이 놓친 변경을 확인한다.
      if (attempt > 0 && !wasLive.current) recheckAll();
      wasLive.current = true;
      return;
    }
    if (subscription.status === "connecting") return;
    wasLive.current = false;
    const timer = setTimeout(() => setAttempt((n) => n + 1), 1000);
    return () => clearTimeout(timer);
  }, [subscription.status, attempt, recheckAll]);
  // 휴대폰 앱이 백그라운드에서 돌아오면 연결이 끊겨 있었을 수 있어 다시 확인한다.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") recheckAll();
    });
    return () => sub.remove();
  }, [recheckAll]);

  const [panesWidth, setPanesWidth] = useState(0);
  // 좁은 화면의 사이드바 열림은 기기마다 다르므로 저장하지 않는다(데스크톱 배치를 바꾸지 않게).
  const [mobileSidebar, setMobileSidebar] = useState(true);
  // 배치를 처음 읽었을 때 마지막에 보던 페이지가 있으면 그 페이지부터 보여 준다.
  const layoutLoaded = layout !== null;
  useEffect(() => {
    if (!layoutLoaded) return;
    const l = store.layout;
    setMobileSidebar(!l?.panes.find((p) => p.id === l.activePane)?.active);
  }, [layoutLoaded, store]);
  /** 이 화면에서 만든 페이지. 「새 페이지가 생겼습니다」 알림에서 뺀다. */
  const createdHere = useRef(new Set<string>());
  // 배치 파일은 기기 사이에 하나라 좁은 화면(휴대폰)은 저장하지 않는다(데스크톱 탭·분할을 덮지 않게).
  store.persistEnabled = !narrow;
  const sidebarStart = useRef(0);
  const weightStart = useRef<number[]>([]);

  const onCreate = useCallback(
    async (parent: string, kind: "folder" | "page") => {
      try {
        const { path } = await create({ parent, kind, name: kind === "page" ? "제목 없음" : "새 폴더" });
        createdHere.current.add(path);
        refresh();
        if (kind === "page") {
          store.focusTitle = path;
          store.open(path);
          if (narrow) setMobileSidebar(false);
        }
        return path;
      } catch (error) {
        toast.error(errorText(error));
        return null;
      }
    },
    [create, refresh, store, narrow, toast],
  );

  const onOpen = useCallback(
    (path: string, toSide?: boolean) => {
      const l = store.layout;
      if (toSide && l) store.openToSide(l.activePane, path);
      else store.open(path);
      if (narrow) setMobileSidebar(false);
    },
    [store, narrow],
  );

  if (!layout || tree.isLoading) return <Loading />;
  // 새로 읽기가 한 번 실패해도 이미 읽은 트리로 계속 쓴다.
  if (!tree.data) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: SPACE[6], backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).body }}>메모장을 읽지 못했습니다: {String(tree.error)}</Text>
      </View>
    );
  }

  const sidebar = (
    <Sidebar
      theme={theme}
      compact={compact || TOUCH}
      root={tree.data?.root ?? ""}
      entries={tree.data?.entries ?? []}
      onCreate={onCreate}
      onOpen={onOpen}
      onChanged={refresh}
      onCollapse={() => (narrow ? setMobileSidebar(false) : store.setSidebar({ sidebarOpen: false }))}
    />
  );

  // 좁은 화면은 사이드바와 지금 칸 하나를 번갈아 보여 준다.
  if (narrow) {
    if (mobileSidebar) return <View style={{ flex: 1 }}>{sidebar}</View>;
    const pane = layout.panes.find((p) => p.id === layout.activePane) ?? layout.panes[0];
    return (
      <PaneView
        theme={theme}
        compact={compact}
        pane={pane}
        focused
        showSidebarButton
        canSplit={false}
        canClose={false}
        onOpenSidebar={() => setMobileSidebar(true)}
        onNewPage={() => void onCreate("", "page")}
      />
    );
  }

  const totalWeight = layout.panes.reduce((sum, p) => sum + p.weight, 0);
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}>
      {layout.sidebarOpen ? (
        <>
          <View style={{ width: layout.sidebarWidth }}>{sidebar}</View>
          <Divider
            theme={theme}
            label="사이드바 너비 조절"
            onStart={() => (sidebarStart.current = layout.sidebarWidth)}
            onMove={(dx) => store.setSidebar({ sidebarWidth: Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, sidebarStart.current + dx))) })}
          />
        </>
      ) : null}
      <View style={{ flex: 1, flexDirection: "row", minWidth: 0 }} onLayout={(e: LayoutChangeEvent) => setPanesWidth(e.nativeEvent.layout.width)}>
        {layout.panes.map((pane, i) => (
          <View key={pane.id} style={{ flex: pane.weight, flexDirection: "row", minWidth: 0 }}>
            {i > 0 ? (
              <Divider
                theme={theme}
                label="칸 너비 조절"
                onStart={() => (weightStart.current = layout.panes.map((p) => p.weight))}
                onMove={(dx) => {
                  const start = weightStart.current;
                  if (!panesWidth || start.length !== layout.panes.length) return;
                  const min = Math.min(totalWeight * 0.45, (PANE_MIN_PX / panesWidth) * totalWeight);
                  const pair = start[i - 1] + start[i];
                  const left = Math.max(min, Math.min(pair - min, start[i - 1] + (dx / panesWidth) * totalWeight));
                  const next = [...start];
                  next[i - 1] = left;
                  next[i] = pair - left;
                  store.setWeights(next);
                }}
              />
            ) : null}
            <PaneView
              theme={theme}
              compact={false}
              pane={pane}
              focused={layout.panes.length > 1 && pane.id === layout.activePane}
              showSidebarButton={i === 0 && !layout.sidebarOpen}
              canSplit={layout.panes.length < MAX_PANES && (!panesWidth || panesWidth / (layout.panes.length + 1) >= PANE_MIN_PX)}
              canClose={layout.panes.length > 1}
              onOpenSidebar={() => store.setSidebar({ sidebarOpen: true })}
              onNewPage={() => {
                store.focusPane(pane.id);
                void onCreate("", "page");
              }}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

export function NotesScreen(props: PluginScreenProps) {
  // 창이 넓어도 앱 사이드바가 붙으면 이 화면은 좁다(펼친 폴더블 400). 창이 아니라 잰 폭으로 배치를 정한다.
  const guess = useWindowDimensions().width - 320;
  const [width, setWidth] = useState<number | null>(null);
  return (
    <NotesProvider>
      <View style={{ flex: 1 }} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        <Notes {...props} narrow={props.layout.compact || (width ?? guess) < SPLIT_MIN} />
      </View>
    </NotesProvider>
  );
}
