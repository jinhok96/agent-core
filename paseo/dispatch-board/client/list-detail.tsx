import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { Button, font, Icon, RADIUS, RUNNING_ICON, SPACE, toneColor, WEIGHT, type Tone } from "./ui";

/*
 * 플러그인 화면이 함께 쓰는 「목록과 내용」 틀. 왼쪽 줄을 한 번 누르면 오른쪽 칸에 내용과 단추가 뜬다.
 * 두 칸을 둘 자리가 없으면(휴대폰·좁은 칸) 목록만 보이고, 누르면 내용으로 바뀌었다가 「목록」으로 돌아온다.
 */

/** 이 너비부터 목록 옆에 내용 칸을 둔다. */
const SPLIT_MIN = 860;
/** 목록 칸이 이보다 좁으면 줄에 꼭 볼 것만 둔다. 창이 넓어도 사이드바나 내용 칸이 옆에 있으면 목록은 좁다(펼친 폴더블 400). */
const TIGHT_MAX = 600;
/** 이 너비부터 내용 칸을 넓게 쓴다(폭 2560 모니터). */
export const ROOMY_MIN = 1700;
/** 넓은 화면의 목록 폭과 내용 글의 최대 폭. 줄의 제목과 끝 값, 목록과 내용 사이를 눈과 마우스가 멀리 오가지 않게 한다. */
const LIST_WIDTH = 800;
/** 달력처럼 한 칸만 쓰는 보기를 목록·내용 두 칸과 같은 자리에 둔다. 보기를 바꿔도 도구 줄이 옆으로 움직이지 않는다. */
export const CENTERED = { flex: 1, width: "100%", maxWidth: 2 * LIST_WIDTH, alignSelf: "center" } as const;
/** 넓은 화면에서 보드(최소 폭 칸 다섯)가 차지하는 폭. 남는 폭은 내용이 써서 카드에서 내용까지 마우스가 덜 간다. */
const BOARD_WIDTH = 5 * 288 + 4 * 12 + 2 * SPACE[6];
/** 내용 칸이 새로 열린 직후 이만큼은 누름을 받지 않는다. 목록을 두 번 누르면 둘째 누름이 커서 밑에 막 뜬 단추에 떨어진다. */
const SETTLE_MS = 600;

function useSettling(shown: boolean) {
  const [settling, setSettling] = useState(false);
  const before = useRef(shown);
  useLayoutEffect(() => {
    if (before.current === shown) return undefined;
    before.current = shown;
    setSettling(shown);
    if (!shown) return undefined;
    const timer = setTimeout(() => setSettling(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return settling;
}

/** 화면 폭으로 정한 배치. side 가 null 이면 목록과 내용을 번갈아 보인다. */
export function useSplit(compact: boolean) {
  // 처음 그릴 때는 사이드바(320)를 뺀 창 폭으로 어림하고, 그린 뒤 잰 폭으로 맞춘다.
  const guess = useWindowDimensions().width - 320;
  const [measured, setMeasured] = useState<number | null>(null);
  const width = measured ?? guess;
  const side = compact || width < SPLIT_MIN ? null : width >= ROOMY_MIN ? 600 : 440;
  return { side, width, onLayout: (e: { nativeEvent: { layout: { width: number } } }) => setMeasured(e.nativeEvent.layout.width) };
}

/**
 * 고른 것의 id. 직접 고르기 전에는 처음 골라 둔 것(first)을 지킨다. 목록이 다시 읽히거나 결정이 바뀌어 순서가 달라져도
 * 보고 있던 내용이 저절로 다른 것으로 바뀌지 않는다. 그 항목이 없어지면 그때의 첫 것으로 간다.
 */
export function useSelection(first: string | null, exists: (id: string) => boolean) {
  const [picked, setPicked] = useState<string | null>(null);
  const initial = useRef<string | null>(null);
  if (initial.current === null || !exists(initial.current)) initial.current = first;
  return [picked !== null && exists(picked) ? picked : initial.current, setPicked] as const;
}

/** 글을 쓰다 멈추면(0.8초) 저장한다. 칸을 떠나거나(flush) 다른 것을 골라 내용 칸이 내려갈 때는 바로 저장한다. */
export function useAutosave(save: () => void) {
  const latest = useRef(save);
  latest.current = save;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    latest.current();
  };
  const touch = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 800);
  };
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => flush, []);
  return { touch, flush, cancel };
}

/** 화면 첫 줄: 찾기·탭·새로고침 같은 도구만 둔다. 제목은 앱 위 막대에 있어 다시 쓰지 않는다. */
export function Toolbar({ compact, children }: { compact: boolean; children: ReactNode }) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: SPACE[3],
        minHeight: 56,
        paddingHorizontal: compact ? SPACE[3] : SPACE[6],
        paddingVertical: SPACE[3],
      }}
    >
      {children}
    </View>
  );
}

/** 도구 줄 오른쪽 끝의 「새로고침」. */
export function Refresh({ theme, compact, busy, onPress }: { theme: PluginTheme; compact: boolean; busy: boolean; onPress(): void }) {
  return <Button theme={theme} compact={compact} variant="ghost" icon={busy ? RUNNING_ICON : "RotateCw"} label="새로고침" onPress={onPress} />;
}

export function ListDetail({
  theme,
  compact,
  toolbar,
  list,
  detail,
  detailKey,
  open,
  onBack,
  fill = false,
  board = false,
}: {
  theme: PluginTheme;
  compact: boolean;
  /** 도구 줄. narrow 는 내용 칸을 옆에 두지 못하는 폭인지. */
  toolbar?(narrow: boolean): ReactNode;
  /** 목록. tight 는 목록 칸이 좁아 줄에 꼭 볼 것만 둘 때다. 창 폭(compact)이 아니라 잰 칸 폭으로 정한다. */
  list: ReactNode | ((tight: boolean) => ReactNode);
  /** 고른 것의 내용. 없으면 목록만 넓게 쓴다. */
  detail: ReactNode | null;
  /** 고른 것의 id. 바뀌면 내용 칸을 맨 위에서 다시 시작한다. */
  detailKey: string | null;
  /** 좁은 폭에서 내용을 보고 있는지. 직접 눌러 열었을 때만 true 다(처음 골라 둔 것은 목록을 가리지 않는다). */
  open: boolean;
  onBack(): void;
  /** 목록이 스스로 스크롤한다(보드·끌어서 순서를 바꾸는 목록). */
  fill?: boolean;
  /** 목록이 칸반 보드다. 넓은 화면에서 칸 다섯이 다 보이는 폭을 준다. */
  board?: boolean;
}) {
  const { side, width, onLayout } = useSplit(compact);
  const roomy = side !== null && width >= ROOMY_MIN;
  const pad = compact ? SPACE[3] : SPACE[6];
  const single = side === null;
  const shown = Boolean(detail) && (!single || open);
  const settling = useSettling(shown);
  const tight = compact || (roomy && detail ? LIST_WIDTH : width - (side && detail ? side : 0)) < TIGHT_MAX;
  const rows = typeof list === "function" ? list(tight) : list;
  // 넓은 화면은 목록과 내용을 가운데로 모은다. 두 칸이 남는 폭을 반씩 받고, 목록은 가운데 선 쪽에 붙는다(여백에서도 스크롤된다).
  const centered = roomy && Boolean(detail) && !board;
  const wide = board ? { flexBasis: BOARD_WIDTH, flexShrink: 1, minWidth: 0 } : { flexGrow: 1, flexBasis: 0, minWidth: 0 };
  const inner = centered ? ({ width: "100%", maxWidth: LIST_WIDTH, alignSelf: "flex-end" } as const) : null;
  return (
    <View onLayout={onLayout} style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}>
      {/* 좁은 폭에서 내용을 보는 동안에도 목록은 숨기기만 한다. 돌아왔을 때 스크롤 위치와 「더 보기」가 그대로다. */}
        <View style={{ ...(roomy && detail ? wide : { flex: 1, minWidth: 0 }), ...(single && open && detail ? { display: "none" } : null) }}>
          {toolbar ? (
            <View style={inner}>
              <Toolbar compact={compact}>{toolbar(single)}</Toolbar>
            </View>
          ) : null}
          {/* 줄 안쪽 여백(12)만큼 당겨 줄 글자가 도구 줄과 세로로 맞게 한다. */}
          {fill ? (
            <View style={{ flex: 1, minHeight: 0, ...inner }}>{rows}</View>
          ) : (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: pad - SPACE[3], paddingTop: toolbar ? 0 : SPACE[3], paddingBottom: SPACE[6], ...inner }}>
              {rows}
            </ScrollView>
          )}
        </View>
      {shown ? (
        <View
          pointerEvents={settling ? "none" : "auto"}
          style={single ? { flex: 1, minWidth: 0 } : { ...(roomy ? { flexGrow: 1, flexBasis: 0, minWidth: side } : { width: side }), borderLeftWidth: 1, borderLeftColor: theme.colors.border }}>
          {single ? <BackBar theme={theme} compact={compact} onBack={onBack} /> : null}
          <ScrollView key={detailKey} style={{ flex: 1 }} contentContainerStyle={{ padding: single ? pad : SPACE[6], gap: SPACE[6], ...(roomy ? { width: "100%", maxWidth: LIST_WIDTH } : null) }}>
            {detail}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

/** 좁은 폭에서 내용 위에 붙는 「목록」 단추 줄. */
function BackBar({ theme, compact, onBack }: { theme: PluginTheme; compact: boolean; onBack(): void }) {
  return (
    <View style={{ flexDirection: "row", paddingHorizontal: SPACE[1], paddingVertical: SPACE[1], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
      <Button theme={theme} compact={compact} variant="ghost" icon="ChevronLeft" label="목록" onPress={onBack} />
    </View>
  );
}

/** 목록의 묶음 제목(「미결정 3」). */
export function GroupHead({ theme, title, count, first, right }: { theme: PluginTheme; title: string; count?: number; first?: boolean; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingHorizontal: SPACE[3], paddingTop: first ? SPACE[1] : SPACE[6], paddingBottom: SPACE[2] }}>
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>{title}</Text>
      {count !== undefined ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

/** 목록 한 줄. 줄 전체가 눌리고, 높이는 44 이상이다. */
export function ListRow({
  theme,
  selected,
  label,
  height = 44,
  onPress,
  children,
}: {
  theme: PluginTheme;
  selected: boolean;
  /** 화면 읽기 이름. */
  label: string;
  height?: number;
  onPress(): void;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-selected={selected}
      onPress={onPress}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[3],
        minHeight: height,
        paddingHorizontal: SPACE[3],
        paddingVertical: SPACE[1.5],
        borderRadius: RADIUS.lg,
        backgroundColor: selected || pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
      })}
    >
      {children}
    </Pressable>
  );
}

/** 목록 안 한 칸의 글자. 너비를 주면 표처럼 세로로 맞는다. 좁은 목록의 제목은 lines 를 2 로 준다. */
export function Cell({ theme, text, width, muted, strong, lines = 1 }: { theme: PluginTheme; text: string; width?: number; muted?: boolean; strong?: boolean; lines?: number }) {
  return (
    <Text
      numberOfLines={lines}
      style={{
        ...(width === undefined ? { flex: 1, minWidth: 0 } : { width }),
        color: muted ? theme.colors.foregroundMuted : theme.colors.foreground,
        fontSize: muted ? font(theme).meta : font(theme).body,
        fontWeight: strong ? WEIGHT.medium : WEIGHT.normal,
      }}
    >
      {text}
    </Text>
  );
}

/**
 * 상태 한 마디. 정상(success)과 쉬는 것(muted)은 점만 칠하고 글자는 흐리게 두어, 손볼 것만 색 글자로 눈에 띄게 한다.
 * 표에서는 점을 다른 줄의 아이콘 가운데에 맞추고, 제목 위처럼 글 위에 홀로 놓일 때(flush)는 점의 왼쪽 끝을 아래 글과 맞춘다.
 */
export function StateText({ theme, tone, icon, label, width, flush = false }: { theme: PluginTheme; tone: Tone; icon?: string; label: string; width?: number; flush?: boolean }) {
  const color = toneColor(theme, tone);
  // 「확인 필요」는 초록이지만 손이 필요한 상태라 조용히 두지 않는다.
  const quiet = (tone === "success" && icon !== "BellRing") || tone === "muted";
  const drawn = icon && (icon === RUNNING_ICON || !quiet) ? icon : null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1.5], ...(width === undefined ? { flexShrink: 1 } : { width }) }}>
      <View style={{ width: flush && !drawn ? 7 : 14, height: 14, alignItems: "center", justifyContent: "center" }}>
        {drawn ? (
          <Icon name={drawn} size={14} color={color} />
        ) : (
          <View style={{ width: 7, height: 7, borderRadius: RADIUS.full, backgroundColor: color, opacity: tone === "muted" ? 0.5 : 1 }} />
        )}
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: quiet ? theme.colors.foregroundMuted : color, fontSize: font(theme).meta, fontWeight: quiet ? WEIGHT.normal : WEIGHT.medium }}>
        {label}
      </Text>
    </View>
  );
}

/** 내용 칸 머리: 작은 앞줄(상태·영역), 제목, 오른쪽 동작. */
export function DetailHead({ theme, eyebrow, title, right }: { theme: PluginTheme; eyebrow?: ReactNode; title: string; right?: ReactNode }) {
  return (
    <View style={{ gap: SPACE[2] }}>
      {eyebrow || right ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: 28 }}>
          <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[3] }}>{eyebrow}</View>
          {right}
        </View>
      ) : null}
      <Text selectable style={{ color: theme.colors.foreground, fontSize: font(theme).title, lineHeight: font(theme).title + 8, fontWeight: WEIGHT.medium }}>
        {title}
      </Text>
    </View>
  );
}

/** 내용 칸의 한 구역: 흐린 제목과 내용. */
export function DetailBlock({ theme, title, right, children }: { theme: PluginTheme; title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <View style={{ gap: SPACE[2] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

/** 이름과 값 한 쌍씩 세로로 맞춘 표. */
export function Facts({ theme, rows }: { theme: PluginTheme; rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <View style={{ gap: SPACE[3] }}>
      {rows.map(([name, value]) => (
        <View key={name} style={{ flexDirection: "row", gap: SPACE[3] }}>
          <Text style={{ width: 88, color: theme.colors.foregroundMuted, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>{name}</Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            {typeof value === "string" ? (
              <Text selectable style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>
                {value}
              </Text>
            ) : (
              value
            )}
          </View>
        </View>
      ))}
    </View>
  );
}
