import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type AgentRef, type PluginClientContext, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import { clearAttention, isRoutineLabels } from "../shared/contracts";
import { useIsUnarchived, usePending } from "./data";
import { anchorAt, nextSlots, sidebarSorted } from "./desk-slots";
import { useSession, useSessionTitle, type Navigation } from "./session";
import { agentState, Button, controlHeight, font, Icon, RADIUS, Segmented, SPACE, stripTicks, toneColor, useAgo, useStableTheme, WEIGHT } from "./ui";
import { DockedChat } from "./ask-dock";
import { AsksLeft } from "./asks";
import { reportUse } from "./web";
import { useSidebarOrder } from "./work-sidebar";

/*
 * 「내 차례」 화면. 나를 기다리는 세션의 대화를 여러 칸으로 나란히 보고, 세션을 옮기지 않고 답·확인·이어서 요청한다.
 * 작성창이 있는 AgentChat 은 보이기만 해도 「확인 필요」를 지운다. 그래서 칸은 작성창 없이 띄우고, 「이어서 요청하기」를 누를 때 연다.
 * 칸 배치 규칙은 desk-slots.ts 에 있다.
 */

const SCREEN = "desk";
const ACTION = "desk";
/** 대화를 읽을 수 있는 칸 폭. 이보다 좁아지면 칸 수를 줄인다. */
const COLUMN_MIN = 400;
/** 칸의 최대 폭. 두 칸이면 폭 2560 모니터를 채우고, 하나뿐일 때만 글줄이 너무 길지 않게 가운데에 둔다. 본문 폭은 web.ts 의 DESK_FILL_CSS 가 칸에 맞춘다. */
const COLUMN_MAX = 1280;
const COUNTS = ["2", "3", "4"] as const;
type Count = (typeof COUNTS)[number];

interface Box {
  contains(node: unknown): boolean;
  matches(selector: string): boolean;
  getBoundingClientRect(): { width: number };
  querySelector(selector: string): { value?: string; textContent: string | null; focus(): void } | null;
}
declare const document: { activeElement: { blur?(): void } | null; querySelectorAll(selector: string): ArrayLike<Box> };
declare const location: { pathname: string; hash: string };
const web = Platform.OS === "web";
const storage = (globalThis as { localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } }).localStorage;
const COUNT_KEY = "dispatch-board.desk.count";
/** 이 기기에서 고른 칸 수. 고른 적이 없으면 창 폭에 맞춘다(큰 모니터는 4칸). */
const readCount = () => COUNTS.find((c) => c === storage?.getItem(COUNT_KEY)) ?? null;
const WIDE = 2000;

let composersOf: PluginClientContext["composers"] | null = null;
const COMPOSER = "[data-composer-input]";
const boxOf = (agentId: string) => (web ? Array.from(document.querySelectorAll(`[data-db-desk-column="${agentId}"]`)).find((box) => box.getBoundingClientRect().width > 0) : undefined);
/** 작성창에 보내지 않은 글이 있는지. */
const hasDraft = (agentId: string) => {
  if (!web) return Boolean(composersOf?.({ agentId })[0]?.prompt.trim());
  const composer = boxOf(agentId)?.querySelector(COMPOSER);
  return Boolean((composer?.value ?? composer?.textContent ?? "").trim());
};
/** 가리키거나 포커스가 있는 칸(웹). */
const isTouched = (agentId: string) => {
  const box = boxOf(agentId);
  return Boolean(box && (box.matches(":hover") || box.contains(document.activeElement)));
};
/** 가리키거나 포커스가 있거나 쓰던 글이 남은 칸은 작성창을 닫지 않는다. */
const isHeld = (agentId: string) => hasDraft(agentId) || (web && isTouched(agentId));

/* 작성창을 연 칸이 다른 화면에 다녀와도 남도록 화면 밖에 둔다. */
let slots: string[] = [];
/** 칸을 DOM 에 놓은 순서. 보이는 순서(slots)는 CSS order 로 준다. DOM 을 옮기면 그 칸의 스크롤과 포커스가 사라진다. */
let placed: string[] = [];
const composing = new Set<string>();
/** 멈춘 동안 작성창을 연 세션. 휴대폰 앱은 포커스를 볼 수 없으므로 이 세션이 다시 돌면 보낸 것으로 보고 작성창을 닫는다. */
const replying = new Set<string>();
/** 작성창을 열면 Paseo 가 「확인 필요」 를 지운다. 아직 답하지 않은 세션 → 그때의 마지막 활동. 보내거나 「확인함」 을 누를 때까지 기다리는 세션으로 둔다. */
const unanswered = new Map<string, string>();
/** 「마저 하기」 를 보내고 아직 돌기 시작하지 않은 세션. 보내면 「확인 필요」 가 먼저 풀려 그 사이 칸이 빠지지 않게 자리를 지킨다. */
const handed = new Set<string>();
const HAND_MS = 10_000;
/** 화면을 연 직후에는 세션·보드 목록이 늦게 올 수 있어, 칸을 누르기 전까지 이만큼은 사이드바 순서로 다시 맞춘다. */
const ENTER_MS = 1000;
/** 확인한 세션 → 그때의 마지막 활동. 에러는 읽어도 상태가 남으므로 새 활동이 있을 때까지 다시 띄우지 않는다. */
const confirmed = new Map<string, string>();
/** 「내리기」 한 돌아가는 세션. 나를 기다리게 되면 다시 뜬다. */
const lowered = new Set<string>();

/** 위 상태가 바뀌면 화면과 사이드바 숫자를 다시 셈한다. */
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** 마운트된 화면마다 숫자키가 답할 칸을 다음 질문으로 옮기는 함수. 마지막 것이 맨 위 화면이다. */
const movers: (() => void)[] = [];
/** 이 화면이 맨 앞인지. Paseo 는 다른 플러그인 화면을 위에 열어도 아래 화면을 마운트해 둔다. */
const isFront = () => web && `${location.pathname}${location.hash}`.includes(`/plugin/dispatch-board/surface/${SCREEN}`);

/** 나를 기다리는 세션과 돌아가는 세션. 하위 세션은 상위가 챙기므로 답을 기다릴 때만 넣는다. busy: 돌아가지만 칸을 채우지 않는 하위·루틴 세션. */
function useDeskSessions() {
  useSyncExternalStore(subscribe, () => version);
  const isUnarchived = useIsUnarchived();
  const pending = usePending();
  const groups = useAgents({
    where: (a) => !a.background && isUnarchived(a) && (pending.has(a.id) || composing.has(a.id) || unanswered.has(a.id) || (!a.parentAgentId && agentState(a).rank <= 3)),
    groupBy: (a) => {
      if (pending.has(a.id)) return "0";
      const { rank } = agentState(a);
      if (rank <= 2) return confirmed.get(a.id) === a.lastActivityAt ? "done" : String(rank);
      if (rank > 3) return unanswered.get(a.id) === a.lastActivityAt ? "2" : "read";
      return a.parentAgentId || isRoutineLabels(a.labels) ? "busy" : "run";
    },
  });
  const of = (key: string): readonly AgentRef[] => groups.find((g) => g.key === key)?.items ?? [];
  return { turn: [...of("0"), ...of("1"), ...of("2")].map((r) => r.id), run: of("run").map((r) => r.id), busy: of("busy").map((r) => r.id), all: new Set(groups.flatMap((g) => g.items.map((r) => r.id))), pending };
}

export function DeskScreen({ theme: current, layout, navigation }: PluginScreenProps) {
  const theme = useStableTheme(current);
  const sessions = useDeskSessions();
  const { busy, all, pending } = sessions;
  const order = useSidebarOrder();
  const run = sidebarSorted(sessions.run, order);
  const turn = sidebarSorted(sessions.turn, order);
  const [width, setWidth] = useState(0);
  const [want, setWant] = useState<Count | null>(readCount);
  const [picked, setPicked] = useState<string | null>(null);
  /** 맨 왼쪽에 보이는 칸. */
  const [first, setFirst] = useState(0);
  const scroller = useRef<ScrollView>(null);
  const scrollX = useRef(0);
  /** 사이드바 순서로 맞추기를 끝낼 때. 0 이면 아직 열지 않은 화면이다. */
  const enterUntil = useRef(0);
  const fit = Math.max(1, Math.floor(width / COLUMN_MIN));
  const count = Math.min(Number(want ?? (width >= WIDE ? 4 : 3)), fit);

  for (const id of turn) lowered.delete(id);
  const isRunning = (id: string) => !turn.includes(id) && (run.includes(id) || busy.includes(id));
  for (const id of handed) if (isRunning(id)) handed.delete(id);
  // 보내고 손을 뗀 칸은 작성창을 닫는다. 열어 두면 끝나자마자 읽은 것이 되어 「확인 필요」로 뜨지 않는다.
  for (const id of [...run, ...busy]) if (composing.has(id) && (web || replying.has(id)) && !isHeld(id)) composing.delete(id);
  for (const id of replying) if (!composing.has(id)) replying.delete(id);
  // 보관·삭제된 세션은 칸을 비운다.
  for (const id of composing) if (!all.has(id)) composing.delete(id);
  // 폭을 재기 전이거나 다른 화면에 가려 폭이 0 이면 칸을 만들지 않는다. 다시 보이면 새로 연 것이다.
  if (width === 0) enterUntil.current = 0;
  else {
    if (!enterUntil.current) {
      enterUntil.current = Date.now() + ENTER_MS;
      slots = slots.filter((id) => composing.has(id) || handed.has(id));
    }
    slots = nextSlots(slots, { turn, run: run.filter((id) => !lowered.has(id)), keep: new Set([...composing, ...handed, ...busy.filter((id) => !lowered.has(id))]), count });
    if (Date.now() < enterUntil.current) slots = sidebarSorted(slots, order);
  }
  placed = [...placed.filter((id) => slots.includes(id)), ...slots.filter((id) => !placed.includes(id))];
  const shown = width > 0 ? slots : [];
  const columnWidth = Math.min(COLUMN_MAX, width / Math.max(1, Math.min(count, shown.length)));
  const left = Math.min(first, Math.max(0, shown.length - count));
  const right = Math.max(0, shown.length - count - left);
  const inView = (id: string) => shown.indexOf(id) >= left && shown.indexOf(id) < left + count;
  // 대화는 보이는 칸과 바로 옆 칸만 불러오고, 한 번 불러온 칸은 스크롤이 남도록 그대로 둔다.
  const loaded = useRef(new Set<string>()).current;
  for (const id of loaded) if (!shown.includes(id)) loaded.delete(id);
  for (const id of shown.slice(Math.max(0, left - 1), left + count + 1)) loaded.add(id);

  const scrollTo = (index: number, animated: boolean) => scroller.current?.scrollTo({ x: Math.max(0, Math.min(index, shown.length - count)) * columnWidth, animated });
  // 왼쪽 칸이 빠지거나 칸 폭이 바뀌어도 보던 칸이 화면에서 움직이지 않게 한다.
  const before = useRef<readonly string[]>([]);
  const key = shown.join(" ");
  useLayoutEffect(() => {
    const at = Date.now() < enterUntil.current ? 0 : Math.max(0, Math.min(anchorAt(before.current, first, shown), shown.length - count));
    before.current = shown;
    if (Math.abs(scrollX.current - at * columnWidth) > 1) scrollTo(at, false);
    setFirst(at);
  }, [key, columnWidth]);

  // 답할 칸: 보이는 칸 중 고른 칸, 거기에 질문이 없으면 질문이 있는 첫 칸이다. 화면 밖 칸에는 숫자키로 답하지 않는다.
  const asking = shown.filter((id) => pending.get(id)?.[0]?.kind === "question");
  const answerable = asking.filter(inView);
  const active = answerable.find((id) => id === picked) ?? answerable[0] ?? null;
  const step = useRef(() => {});
  step.current = () => {
    const id = asking[(asking.indexOf(active ?? "") + 1) % (asking.length || 1)];
    if (!id) return;
    setPicked(id);
    if (!inView(id)) scrollTo(shown.indexOf(id), true);
  };
  useEffect(() => {
    const move = () => step.current();
    movers.push(move);
    // 화면을 연 단추에 포커스가 남으면 Enter 가 그 단추로 간다.
    if (web) document.activeElement?.blur?.();
    return () => void movers.splice(movers.indexOf(move), 1);
  }, []);

  // 손을 뗀 칸의 작성창을 닫을 일이 있을 때만 다시 셈한다. blur 때는 포커스가 옮겨 간 뒤에 본다.
  const release = () => {
    if (composing.size > 0) setTimeout(changed, 0);
  };
  const page = (by: number) => {
    enterUntil.current = 1;
    reportUse("dispatch-board", "desk-page");
    scrollTo(left + by, true);
  };
  const setCount = (value: Count) => {
    storage?.setItem(COUNT_KEY, value);
    setWant(value);
  };
  const muted = { color: theme.colors.foregroundMuted, fontSize: font(theme).body };
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[4], minHeight: 48, paddingHorizontal: SPACE[6], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>기다리는 세션 {turn.length}</Text>
        <Text style={muted}>돌아가는 중 {run.length}</Text>
        <View style={{ flex: 1 }} />
        {shown.length > count ? (
          <View style={{ flexDirection: "row", gap: SPACE[1] }}>
            <PageButton theme={theme} compact={layout.compact} side="left" hidden={left} onPress={() => page(-count)} />
            <PageButton theme={theme} compact={layout.compact} side="right" hidden={right} onPress={() => page(count)} />
          </View>
        ) : null}
        {fit > 2 ? (
          <View>
            <Segmented
              theme={theme}
              compact={layout.compact}
              value={String(count) as Count}
              options={COUNTS.filter((c) => Number(c) <= fit).map((c) => ({ value: c, label: `${c}칸` }))}
              onChange={setCount}
            />
          </View>
        ) : null}
      </View>
      {shown.length ? (
        <ScrollView
          ref={scroller}
          horizontal
          onScroll={(e) => {
            scrollX.current = e.nativeEvent.contentOffset.x;
            setFirst(Math.max(0, Math.round(scrollX.current / columnWidth)));
          }}
          scrollEventThrottle={16}
          snapToInterval={web ? undefined : columnWidth}
          decelerationRate="fast"
          style={[{ flex: 1, minHeight: 0 }, (web ? { scrollSnapType: "x mandatory" } : null) as object | null]}
          contentContainerStyle={{ minWidth: "100%", height: "100%", justifyContent: "center" }}
        >
          {(web && width > 0 ? placed : shown).map((id) => (
            <Column
              key={id}
              agentId={id}
              theme={theme}
              compact={layout.compact}
              navigation={navigation}
              at={shown.indexOf(id)}
              width={columnWidth}
              away={!inView(id)}
              loaded={loaded.has(id)}
              active={asking.length > 1 && id === active}
              answering={id === active}
              onPick={() => {
                enterUntil.current = 1;
                setPicked(id);
              }}
              onRelease={release}
            />
          ))}
        </ScrollView>
      ) : width > 0 ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[2] }}>
          <Icon name="CheckCheck" size={24} color={theme.colors.foregroundMuted} />
          <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>기다리는 세션이 없습니다</Text>
          <Text style={muted}>세션이 끝나거나 질문하면 여기에 뜹니다.</Text>
        </View>
      ) : null}
    </View>
  );
}

/** 화면 밖 칸으로 넘기는 단추. 그쪽에 남은 칸이 없으면 흐리게 두어 옆 단추가 밀리지 않게 한다. */
function PageButton({ theme, compact, side, hidden, onPress }: { theme: PluginTheme; compact: boolean; side: "left" | "right"; hidden: number; onPress(): void }) {
  const icon = <Icon name={side === "left" ? "ChevronLeft" : "ChevronRight"} size={14} color={theme.colors.foreground} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${side === "left" ? "왼쪽" : "오른쪽"} 세션 보기, ${hidden}개`}
      disabled={!hidden}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: SPACE[1],
        minWidth: 48,
        height: controlHeight(compact, "sm"),
        paddingHorizontal: SPACE[2],
        borderRadius: RADIUS.full,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: hovered && hidden ? theme.colors.surface2 : "transparent",
        opacity: hidden ? 1 : 0.4,
      })}
    >
      {side === "left" ? icon : null}
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>{hidden}</Text>
      {side === "right" ? icon : null}
    </Pressable>
  );
}

function Column({
  agentId,
  theme,
  compact,
  navigation,
  at,
  width,
  away,
  loaded,
  active,
  answering,
  onPick,
  onRelease,
}: {
  agentId: string;
  theme: PluginTheme;
  compact: boolean;
  navigation: Navigation;
  /** 왼쪽에서 몇 번째 칸인지. */
  at: number;
  width: number;
  /** 가로로 굴려야 보이는 칸인지. */
  away: boolean;
  /** 대화를 불러올지. 멀리 있는 칸은 자리만 잡는다. */
  loaded: boolean;
  /** 질문이 있는 칸이 여럿일 때 숫자키가 답할 칸. */
  active: boolean;
  answering: boolean;
  onPick(): void;
  /** 포인터나 포커스가 칸을 떠났다. */
  onRelease(): void;
}) {
  const session = useSession(agentId);
  const title = useSessionTitle(session);
  const activity = useAgo(session?.lastActivityAt);
  const markRead = useRpc(clearAttention);
  const toast = useToast();
  if (!session) return null;
  const { state, pending } = session;
  const waiting = state.section === "attention";
  const open = composing.has(agentId);

  const write = () => {
    composing.add(agentId);
    if (state.section !== "running") replying.add(agentId);
    if (waiting && session.lastActivityAt) unanswered.set(agentId, session.lastActivityAt);
    changed();
    reportUse("dispatch-board", "desk-write");
    // 작성창은 AgentChat 이 다시 그려진 뒤에 생긴다.
    let left = 40;
    const focus = () => {
      const composer = boxOf(agentId)?.querySelector(COMPOSER);
      if (composer) composer.focus();
      else if (left--) setTimeout(focus, 25);
    };
    if (web) setTimeout(focus, 0);
  };
  const hand = () => {
    handed.add(agentId);
    setTimeout(() => handed.delete(agentId) && changed(), HAND_MS);
  };
  const confirm = () => {
    handed.delete(agentId);
    composing.delete(agentId);
    unanswered.delete(agentId);
    if (waiting || state.section === "idle") {
      if (session.lastActivityAt) confirmed.set(agentId, session.lastActivityAt);
      reportUse("dispatch-board", "desk-confirm");
      if (waiting)
        void markRead({ agentId }).catch((error: unknown) => {
          confirmed.delete(agentId);
          changed();
          toast.error(error instanceof Error ? error.message : String(error));
        });
    } else lowered.add(agentId);
    changed();
  };

  // dataSet 은 RN Web 전용 prop 이라 RN 타입에 없다(isHeld·question-keys 가 읽는다).
  const mark = { dataSet: { dbDeskColumn: agentId, dbDeskActive: String(answering), dbDeskAway: String(away) } } as object;
  return (
    <View
      {...mark}
      onPointerDown={onPick}
      onPointerLeave={onRelease}
      onBlur={onRelease}
      style={{ width, flexShrink: 0, minHeight: 0, borderLeftWidth: at ? 1 : 0, borderLeftColor: theme.colors.border, ...((web ? { order: at, scrollSnapAlign: "start" } : null) as object | null) }}
    >
      <View style={{ height: 2, backgroundColor: active ? theme.colors.accent : "transparent" }} />
      <View style={{ gap: SPACE[0.5], paddingHorizontal: SPACE[6], paddingTop: SPACE[2], paddingBottom: SPACE[3] }}>
        <Text numberOfLines={1} accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: font(theme).heading, fontWeight: WEIGHT.medium }}>
          {title}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1.5] }}>
          <Icon name={state.icon} size={14} color={toneColor(theme, state.tone)} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            <Text style={{ color: toneColor(theme, state.tone) }}>{state.label}</Text>
            {` · ${session.repo} · ${activity}`}
          </Text>
        </View>
        {waiting && session.progress ? (
          <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            {stripTicks(session.progress)}
          </Text>
        ) : null}
      </View>
      <View style={{ flex: 1, minHeight: 0, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        {loaded ? <DockedChat agentId={agentId} hostId={session.hostId} composer={open ? undefined : false} theme={theme} compact={compact} /> : null}
      </View>
      <View style={{ gap: SPACE[2], paddingHorizontal: SPACE[4], paddingTop: SPACE[2], paddingBottom: SPACE[3] }}>
        {pending || state.section === "running" ? null : <AsksLeft theme={theme} compact={compact} agentId={agentId} onSend={hand} />}
        {!open && !pending ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}에 이어서 요청하기`}
            onPress={write}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
              height: controlHeight(compact),
              justifyContent: "center",
              paddingHorizontal: SPACE[3],
              borderRadius: RADIUS.lg,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: hovered ? theme.colors.surface2 : theme.colors.surface1,
            })}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>이어서 요청하기</Text>
          </Pressable>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Button theme={theme} compact={compact} size="sm" variant="ghost" label="세션 열기" accessibilityLabel={`${title} 세션 열기`} onPress={() => navigation?.openAgent({ agentId, serverId: session.hostId })} />
          {pending ? null : (
            <Button
              theme={theme}
              compact={compact}
              size="sm"
              variant="secondary"
              icon={state.section === "running" ? undefined : "Check"}
              label={state.section === "running" ? "내리기" : "확인함"}
              accessibilityLabel={`${title} ${state.section === "running" ? "내리기" : "확인함"}`}
              onPress={confirm}
            />
          )}
        </View>
      </View>
    </View>
  );
}

/** 기다리는 세션 수. */
export function DeskCount({ theme }: Pick<PluginSidebarItemProps, "theme">) {
  const count = useDeskSessions().turn.length;
  return count > 0 ? <Text style={{ color: theme.colors.statusWarning, fontSize: font(theme).meta, fontWeight: "600" }}>{count}</Text> : null;
}

export function DeskItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  return <SidebarRow id={SCREEN} icon="Columns3" label="내 차례" active={currentScreen?.screenId === SCREEN} onPress={() => openScreen({ screenId: SCREEN })} trailing={<DeskCount theme={theme} />} />;
}

/** ⌘/Ctrl+Shift+K: 화면을 연다. 이미 떠 있으면 숫자키가 답할 칸을 다음 질문으로 옮긴다. */
export function registerDesk(client: PluginClientContext, addScreen: PluginClientContext["addScreen"]): () => void {
  composersOf = (selector) => client.composers(selector);
  addScreen({ id: SCREEN, title: "내 차례", Component: DeskScreen });
  const removes = [
    client.addAction({
      id: ACTION,
      title: "내 차례 열기",
      icon: "Columns3",
      context: "global",
      run: () => {
        const move = movers.at(-1);
        if (move && isFront()) return move();
        reportUse("dispatch-board", "desk-key");
        client.openScreen({ screenId: SCREEN });
      },
    }),
    client.addKeybinding({ action: ACTION, combo: "Mod+Shift+K" }),
  ];
  return () => removes.forEach((remove) => void remove());
}
