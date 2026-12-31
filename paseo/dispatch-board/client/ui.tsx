import type { PluginAgentSnapshot, PluginTheme } from "@getpaseo/plugin";
import { Icon as PaseoIcon, TextInput, type IconProps } from "@getpaseo/plugin/client/ui";
import { startTransition, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type Ref } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, Text, View, type TextInput as NativeTextInput, type TextInputProps } from "react-native";
import { ensureResizeStyles, startIndicatorLoop, type IndicatorLoop } from "./web";
import { autoResumeWhen, isStarting, resumeLabel, routineResultOf, runningSubagents, waitsOutside } from "../shared/contracts";

/**
 * Paseo `Icon` 과 같다. 진행 중·로딩 중(RUNNING_ICON)은 RunningRing 으로 그리고, 웹에서
 * 「확인 필요」 BellRing 은 2초마다 흔들고, 「질문 대기」 MessageCircleQuestion 은
 * 2초마다 통통 튀게 하고, 「기다리는 중」 Hourglass 는 2.4초마다 뒤집는다. 움직임은 web.ts startIndicatorLoop.
 */
export function Icon(props: IconProps) {
  const ring = props.name === "BellRing";
  const ask = props.name === "MessageCircleQuestion";
  const flip = props.name === "Hourglass";
  // 버튼처럼 같은 자리의 아이콘 이름이 바뀌어도 훅 순서가 같도록 RunningRing 분기보다 먼저 둔다.
  const loop = useIndicatorLoop(ring ? "ring" : ask ? "ask" : flip ? "flip" : null);
  if (props.name === RUNNING_ICON) return <RunningRing color={props.color ?? "#5caaf6"} size={props.size} />;
  if (!ring && !ask && !flip) return <PaseoIcon {...props} />;
  // 감싼 View 를 아이콘 크기로 고정한다. 부모가 늘이면(alignItems stretch) 회전 중심이 아이콘 밖으로 나간다.
  return (
    <View ref={loop} style={props.size === undefined ? undefined : { width: props.size, height: props.size, alignSelf: "center" }}>
      <PaseoIcon {...props} />
    </View>
  );
}

/** 진행 중·로딩 중 아이콘 이름. `Icon` 이 Lucide 대신 RunningRing 으로 그린다. */
export const RUNNING_ICON = "RunningRing";

/**
 * Paseo 「백그라운드 작업」 알약의 진행 중 표시(StatusRing)와 같은 모양이다. 14px 칸 기준 6px 점 둘레에 12px 링을 두르고,
 * 링 위쪽 호만 진하게 해 0.9초마다 돌린다. 웹·데스크톱은 web.ts startIndicatorLoop 로, 네이티브(모바일 앱)는 Animated 로 돌린다.
 * spin 을 끄면 진한 호 없이 흐린 링과 점만 남는다.
 */
export function RunningRing({ color, size = 14, spin = true }: { color: string; size?: number; spin?: boolean }) {
  const orbit = useIndicatorLoop(spin ? "spin" : null);
  const rotation = useNativeSpin(spin && Platform.OS !== "web");
  const ringSize = size - 2;
  const dot = Math.round((size * 6) / 14);
  const ring = { position: "absolute", top: 1, left: 1, width: ringSize, height: ringSize, borderRadius: RADIUS.full, borderWidth: 1.5 } as const;
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <View style={{ ...ring, borderColor: color, opacity: 0.3 }} />
      {spin && Platform.OS === "web" ? <View ref={orbit} style={{ ...ring, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} /> : null}
      {spin && Platform.OS !== "web" ? (
        <Animated.View
          style={{
            ...ring,
            borderColor: "transparent",
            borderTopColor: color,
            opacity: 0.9,
            transform: [{ rotate: rotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }],
          }}
        />
      ) : null}
      <View style={{ width: dot, height: dot, borderRadius: RADIUS.full, backgroundColor: color }} />
    </View>
  );
}

/** 웹에서 ref 를 단 View 에 name 반복을 건다(web.ts startIndicatorLoop). null 이면 멈춘다. */
export function useIndicatorLoop(name: IndicatorLoop | null) {
  const ref = useRef<View>(null);
  useLayoutEffect(() => (name ? startIndicatorLoop(ref.current, name) : undefined), [name]);
  return ref;
}

/** 0→1 을 0.9초마다 되풀이하는 값(네이티브 전용). 시스템 「동작 줄이기」가 켜져 있으면 돌리지 않는다. */
function useNativeSpin(active: boolean) {
  const value = useRef(new Animated.Value(0)).current;
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (!active) return;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduced)
      .catch(() => undefined);
  }, [active]);
  useEffect(() => {
    if (!active || reduced) return;
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [active, reduced]);
  return value;
}

/** Paseo 는 화면을 다시 그릴 때마다 테마 객체를 새로 넘긴다. 내용이 같으면 같은 객체를 돌려줘 memo 한 줄이 다시 그려지지 않게 한다. */
export function useStableTheme(theme: PluginTheme): PluginTheme {
  const key = JSON.stringify(theme);
  return useMemo(() => theme, [key]);
}

/** Paseo 의 statusDotRunning. 플러그인 테마에 없어 바탕 밝기로 다크(#5caaf6)·라이트(#268ae0) 값을 고른다. */
export function runningColor(theme: PluginTheme): string {
  return darkSurface(theme) ? "#5caaf6" : "#268ae0";
}

/** 사이드바의 묶음 이름·세션 이름 색. 다크 테마 본문색(#fafafa)은 가는 글자에서 회색으로 보여 순백을 쓴다. */
export function titleColor(theme: PluginTheme): string {
  return darkSurface(theme) ? "#ffffff" : theme.colors.foreground;
}

/** 「기다리는 중」 모래시계의 흐린 모래색. 경고 노랑(statusWarning)과 헷갈리지 않게 채도를 낮춘다. */
function sandColor(theme: PluginTheme): string {
  return darkSurface(theme) ? "#bfa76f" : "#8f7a4c";
}

/** 바탕(surface0)이 어두운가. 색을 읽지 못하면 다크로 본다. */
function darkSurface(theme: PluginTheme): boolean {
  const hex = /^#([0-9a-f]{6})$/i.exec(theme.colors.surface0);
  if (!hex) return true;
  const n = parseInt(hex[1], 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 < 0.5;
}

/*
 * Paseo 디자인 토큰(packages/app/src/styles/theme.ts)과 규칙(docs/design.md)을 옮겨 온 것이다.
 * 플러그인은 앱의 Button·StatusBadge 를 가져올 수 없어 같은 모양으로 다시 만든다.
 * 글자 크기는 font(theme) 로 Paseo 설정 > Appearance 의 크기를 따른다(theme.fontSize, 0.21 미만 앱은 14 기준 기본값).
 */
export function font(theme: PluginTheme) {
  const size = theme.fontSize;
  return { body: size?.base ?? 14, meta: size?.sm ?? 12, heading: size?.lg ?? 16, title: size?.xl ?? 18 };
}
export const SPACE = { 0.5: 2, 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32 } as const;
export const RADIUS = { md: 6, lg: 8, xl: 12, full: 9999 } as const;
export const WEIGHT = { normal: "normal", medium: "500" } as const;
/** 손가락으로 쓰는 기기. 창이 넓어도(펼친 폴더블·태블릿) 단추를 손가락 크기로 두고, 마우스를 올려야 뜨는 단추를 늘 보인다. */
export const TOUCH = Platform.OS !== "web" || Boolean((globalThis as { matchMedia?(q: string): { matches: boolean } }).matchMedia?.("(pointer: coarse)").matches);

/** 명령·경로를 보이는 글꼴. 한국어 Windows 의 monospace 는 굴림체라 백슬래시가 ₩ 로 보인다. */
export const PLAIN_MONO = Platform.OS === "web" && /Windows/.test((globalThis as { navigator?: { userAgent: string } }).navigator?.userAgent ?? "") ? "Consolas, monospace" : "monospace";

/** 포인터 32, 터치 44 (control-geometry.ts). sm 은 28 / 32. */
export function controlHeight(compact: boolean, size: "md" | "sm" = "md") {
  if (size === "sm") return compact || TOUCH ? 32 : 28;
  return compact || TOUCH ? 44 : 32;
}

/** running 은 진행 중 상태(Paseo statusDotRunning 파랑), sand 는 기다리는 중(흐린 모래색). */
export type Tone = "muted" | "accent" | "running" | "sand" | "success" | "warning" | "danger" | "merged";

/** 머지된 PR(GitHub 머지 보라). 테마에 보라색이 없어 고정 값을 쓴다. */
export const MERGED_COLOR = "#8957e5";

export function toneColor(theme: PluginTheme, tone: Tone): string {
  switch (tone) {
    case "accent":
      return theme.colors.accent;
    case "running":
      return runningColor(theme);
    case "sand":
      return sandColor(theme);
    case "success":
      return theme.colors.statusSuccess;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    case "merged":
      return MERGED_COLOR;
    default:
      return theme.colors.foregroundMuted;
  }
}

export interface AgentState {
  label: string;
  tone: Tone;
  icon: string;
  /** 정렬·묶음 순서. 작을수록 먼저 봐야 한다. */
  rank: number;
  section: "attention" | "running" | "idle";
}

type AgentStateInput = Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason" | "backgroundWork"> &
  Partial<Pick<PluginAgentSnapshot, "metadata" | "updatedAt">>;

/**
 * `waitingOn` 은 턴이 끝난 뒤 기다리는 것(백그라운드 작업·진행 중인 하위 세션)의 수다. 주지 않으면 백그라운드 작업 수만 센다.
 * 백그라운드 서브에이전트(server/subagents.ts 가 metadata 에 적은 수)는 늘 더한다.
 * 안 읽은 「확인 필요」 다음에 둔다. 앞에 두면 사이드바 「확인 필요」 칸은 세는데 줄은 모래시계로 보여 어느 세션인지 못 찾는다.
 */
export function agentState(agent: AgentStateInput, waitingOn = agent.backgroundWork?.count ?? 0): AgentState {
  waitingOn += runningSubagents(agent.metadata);
  if (agent.requiresAttention && agent.attentionReason === "permission") {
    return { label: "권한 요청", tone: "warning", icon: "ShieldAlert", rank: 0, section: "attention" };
  }
  const failed = agent.status === "error" || (agent.requiresAttention && agent.attentionReason === "error");
  // 한도나 연결 끊김으로 멈춘 세션은 스스로 이어 가므로 「에러」로 부르지 않고, 내 차례에도 올리지 않는다.
  const resumes = failed || agent.status === "closed" ? autoResumeWhen(agent.status, agent.metadata) : null;
  if (resumes) {
    return { label: resumeLabel(resumes), tone: "sand", icon: "Hourglass", rank: 3, section: "running" };
  }
  if (failed) {
    return { label: "에러", tone: "danger", icon: "CircleAlert", rank: 1, section: "attention" };
  }
  if (agent.requiresAttention && routineResultOf(agent.metadata)?.kind === "stuck") {
    return { label: "막힘", tone: "warning", icon: "TriangleAlert", rank: 2, section: "attention" };
  }
  if (agent.requiresAttention) {
    return { label: "확인 필요", tone: "success", icon: "BellRing", rank: 2, section: "attention" };
  }
  if (agent.status !== "running" && (waitingOn > 0 || (agent.status === "idle" && waitsOutside(agent.metadata)))) {
    return { label: "기다리는 중", tone: "sand", icon: "Hourglass", rank: 3, section: "running" };
  }
  if (agent.status === "running") return { label: "진행 중", tone: "running", icon: RUNNING_ICON, rank: 3, section: "running" };
  // closed 는 Paseo 를 다시 켠 뒤 아직 다시 열지 않은 세션이다. 메시지를 보내면 이어지므로 끄기 전처럼 「대기」로 보인다.
  if (agent.status === "initializing" && (!agent.updatedAt || isStarting({ status: agent.status, updatedAt: agent.updatedAt }))) return { label: "시작 중", tone: "muted", icon: RUNNING_ICON, rank: 3, section: "running" };
  return { label: "대기", tone: "muted", icon: "CirclePause", rank: 4, section: "idle" };
}

/**
 * 대기 중인 요청이 있으면 그 상태가 무엇보다 먼저다(세션이 답을 기다리며 멈춰 있다).
 * Paseo 의 「확인 필요」는 세션을 열면 지워지지만, 요청은 답할 때까지 남는다.
 */
export function pendingState(kind: string): AgentState {
  if (kind === "question") return { label: "질문 대기", tone: "warning", icon: "MessageCircleQuestion", rank: -2, section: "attention" };
  if (kind === "plan") return { label: "계획 승인 대기", tone: "warning", icon: "ClipboardCheck", rank: -1, section: "attention" };
  return { label: "권한 요청", tone: "warning", icon: "ShieldAlert", rank: -1, section: "attention" };
}

export function planTone(status: string): Tone {
  if (status.startsWith("머지")) return "success";
  if (status.startsWith("검토")) return "warning";
  if (status.startsWith("수정")) return "danger";
  if (status.startsWith("진행")) return "accent";
  return "muted";
}

/** 작업 보드 칸 아이콘. */
export const COLUMN_ICON: Record<string, string> = {
  backlog: "Inbox",
  todo: "ListTodo",
  doing: "CirclePlay",
  review: "Eye",
  done: "CircleCheckBig",
};

/** 아이콘 하나와 글자 한 줄. 메타 정보(프로젝트·시간·모델 등)에 쓴다. */
export function IconText({
  theme,
  icon,
  text,
  color,
  size = font(theme).meta,
}: {
  theme: PluginTheme;
  icon: string;
  text: string;
  color?: string;
  size?: number;
}) {
  const tint = color ?? theme.colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 1 }}>
      <Icon name={icon} size={size} color={tint} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: tint, fontSize: size }}>
        {text}
      </Text>
    </View>
  );
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

/** 시간이 지나 표시가 바뀌는 때(ms 뒤)에 이 훅을 쓰는 컴포넌트를 다시 그린다. null 이면 걸지 않는다. */
function useRerenderIn(ms: number | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (ms === null) return;
    const timer = setTimeout(tick, ms);
    return () => clearTimeout(timer);
  });
}

/** 「3분 전」. 표시가 바뀌는 시각에 맞춰 이 훅을 쓰는 컴포넌트만 다시 그린다. */
export function useAgo(iso: string | null | undefined): string {
  const past = iso ? Date.now() - new Date(iso).getTime() : 0;
  const unit = past < 3_600_000 ? 60_000 : past < 86_400_000 ? 3_600_000 : 86_400_000;
  useRerenderIn(iso ? unit - (past % unit) : null);
  return ago(iso);
}

/** 시작한 뒤 지난 시간 「12분째」. 표시가 바뀌는 시각에 다시 그린다. */
export function useElapsed(iso: string | null | undefined): string {
  const past = iso ? Math.max(0, Date.now() - new Date(iso).getTime()) : 0;
  useRerenderIn(iso ? 60_000 - (past % 60_000) : null);
  if (!iso) return "";
  const minutes = Math.floor(past / 60_000);
  if (minutes < 1) return "방금 시작";
  return minutes < 60 ? `${minutes}분째` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분째`;
}

/** 「오늘·내일」 이 든 표시를 자정에 다시 그린다. */
export function useMidnight(shown: boolean) {
  useRerenderIn(shown ? new Date().setHours(24, 0, 0, 0) - Date.now() : null);
}

/** 처음 그린 바로 뒤에 true 가 된다. 화면 밖에 있거나 무거운 것을 이어서 끊어 그려, 보이는 것이 먼저 뜨게 한다. */
export function useSecondPass(): boolean {
  const [second, setSecond] = useState(false);
  useEffect(() => startTransition(() => setSecond(true)), []);
  return second;
}

export { repoName } from "../shared/paths";

export function stripTicks(text: string): string {
  return text.replace(/`/g, "");
}

/** 상태 점. Paseo 와 같이 원형에 상태 색을 채운다. */
export function Dot({ theme, tone, size = 8 }: { theme: PluginTheme; tone: Tone; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: RADIUS.full, backgroundColor: toneColor(theme, tone) }} />;
}

/** 색을 투명도 alpha(0~1)로. hex·rgb 를 못 읽으면 fallback. 바탕이 비쳐야 하는 hover·배지 바탕에 쓴다. */
export function translucent(color: string, alpha: number, fallback: string) {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  const rgb = hex
    ? [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16))
    : /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color)?.slice(1, 4).map(Number);
  return rgb ? `rgba(${rgb.join(", ")}, ${alpha})` : fallback;
}

/** 6자리 hex 에 투명도를 붙인다. Paseo 의 status*Tint 토큰이 플러그인 테마에 없어 대신 쓴다. */
function tint(color: string, alpha = "1F") {
  return /^#[0-9a-f]{6}$/i.test(color) ? `${color}${alpha}` : color;
}

/** Paseo `<StatusBadge>`: 둥근 알약, sm 글자, 보통 굵기. 상태가 있으면 옅은 상태색 바탕에 상태색 글자. */
export function StatusBadge({
  theme,
  tone,
  label,
  dot,
  icon,
}: {
  theme: PluginTheme;
  tone: Tone;
  label: string;
  dot?: boolean;
  /** 점 대신 앞에 붙는 Lucide 아이콘. */
  icon?: string;
}) {
  const muted = tone === "muted";
  const color = toneColor(theme, tone);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: icon ? SPACE[1] : SPACE[1.5],
        borderRadius: RADIUS.full,
        borderWidth: 1,
        borderColor: muted ? theme.colors.border : "transparent",
        // 회색 배지는 surface1: 마우스를 올린 카드 바탕(surface2)과 겹쳐 사라지지 않게 한다.
        backgroundColor: muted ? theme.colors.surface1 : tint(color),
        paddingHorizontal: SPACE[2],
        paddingVertical: 3,
      }}
    >
      {icon ? <Icon name={icon} size={12} color={muted ? theme.colors.foregroundMuted : color} /> : dot ? <Dot theme={theme} tone={tone} size={6} /> : null}
      <Text style={{ fontSize: font(theme).meta, fontWeight: WEIGHT.normal, color: muted ? theme.colors.foregroundMuted : color }}>{label}</Text>
    </View>
  );
}

export type ButtonVariant = "default" | "secondary" | "outline" | "ghost";

/**
 * Paseo `<Button>`: pill(반경 full, design.md §4), 높이 32(터치 44), medium 굵기 라벨.
 * default 는 화면에 하나만(accent), secondary 는 같은 무게의 짝, outline 은 줄 안의 드문 동작, ghost 는 크롬.
 */
export function Button({
  theme,
  label,
  onPress,
  variant = "secondary",
  size = "md",
  compact = false,
  danger = false,
  tone,
  icon,
  accessibilityLabel,
}: {
  theme: PluginTheme;
  label: string;
  /** 라벨 앞 Lucide 아이콘. */
  icon?: string;
  onPress(): void;
  variant?: ButtonVariant;
  size?: "md" | "sm";
  compact?: boolean;
  /** 확인 뒤의 파괴적 동작. 글자만 위험 색으로 바꾼다. */
  danger?: boolean;
  /** 아이콘·글자(outline 이면 옅은 테두리까지)의 상태 색. */
  tone?: Tone;
  accessibilityLabel?: string;
}) {
  const fill = {
    default: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
    secondary: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.surface2 },
    outline: { backgroundColor: "transparent", borderColor: tone ? translucent(toneColor(theme, tone), 0.4, theme.colors.border) : theme.colors.border },
    ghost: { backgroundColor: "transparent", borderColor: "transparent" },
  }[variant];
  const textColor = danger ? theme.colors.statusDanger : tone ? toneColor(theme, tone) : variant === "default" ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: SPACE[1.5],
        height: controlHeight(compact, size),
        paddingHorizontal: size === "sm" ? SPACE[3] : SPACE[4],
        borderRadius: RADIUS.full,
        borderWidth: 1,
        ...fill,
        ...(hovered && (variant === "ghost" || variant === "outline") ? { backgroundColor: theme.colors.surface2 } : null),
        opacity: pressed ? 0.85 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={size === "sm" ? 14 : 16} color={textColor} /> : null}
      <Text style={{ color: textColor, fontSize: size === "sm" ? font(theme).meta : font(theme).body, fontWeight: WEIGHT.medium }}>{label}</Text>
    </Pressable>
  );
}

/** Paseo settings 섹션: 카드 위의 muted sm 제목 + 테두리 카드. 카드 안 줄은 위 테두리로만 나눈다. */
export function Section({
  theme,
  title,
  icon,
  count,
  right,
  children,
}: {
  theme: PluginTheme;
  title: string;
  icon?: string;
  count?: number;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: SPACE[3], marginLeft: SPACE[1] }}>
        <IconText theme={theme} icon={icon ?? "Dot"} text={`${title}${count !== undefined ? ` ${count}` : ""}`} />
        {right}
      </View>
      <View style={{ backgroundColor: theme.colors.surface1, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" }}>
        {children}
      </View>
    </View>
  );
}

export function Empty({ theme, text }: { theme: PluginTheme; text: string }) {
  return <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body, padding: SPACE[4] }}>{text}</Text>;
}

/** 입력칸: 컨트롤 높이, 반경 lg, border 토큰. */
function inputStyle(theme: PluginTheme, compact: boolean, multiline = false) {
  return {
    color: theme.colors.foreground,
    fontSize: font(theme).body,
    minHeight: multiline ? 120 : controlHeight(compact),
    paddingHorizontal: SPACE[3],
    paddingVertical: multiline ? SPACE[2] : 0,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    textAlignVertical: multiline ? ("top" as const) : ("center" as const),
    // 긴 글은 웹 textarea 처럼 우측 하단을 끌어 높이를 늘린다(RN Web 전용 스타일).
    ...(multiline ? { resize: "vertical" as const } : null),
  };
}

/**
 * 플러그인 입력칸. Paseo 입력칸처럼 브라우저 기본 포커스 링(흰색에서 파란색으로 바뀌는 2px 바깥 링)을 끄고,
 * 포커스되면 1px 테두리만 강조색으로 바꾼다. 자동 포커스도 뜨자마자 칠해진다.
 */
export function FieldInput({
  theme,
  compact,
  multiline = false,
  style,
  onFocus,
  onBlur,
  ...props
}: Omit<TextInputProps, "style"> & { theme: PluginTheme; compact: boolean; style?: object; ref?: Ref<NativeTextInput> }) {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (multiline) ensureResizeStyles();
  }, [multiline]);
  // dataSet 은 RN Web 전용 prop 이라 RN 타입에 없다(web.ts 의 data-db-resize).
  const webProps = multiline ? ({ dataSet: { dbResize: "1" } } as object) : null;
  return (
    <TextInput
      placeholderTextColor={theme.colors.foregroundMuted}
      {...webProps}
      {...props}
      multiline={multiline}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={{
        ...inputStyle(theme, compact, multiline),
        outlineWidth: 0,
        ...(focused ? { borderColor: theme.colors.accent } : null),
        ...style,
      }}
    />
  );
}

/** Paseo `<SegmentedControl>` 모양: surface1 틀 안에서 고른 칸만 surface2 채움 + foreground medium. */
export function Segmented<Value extends string>({
  theme,
  compact,
  value,
  options,
  onChange,
}: {
  theme: PluginTheme;
  compact: boolean;
  value: Value | null;
  options: readonly { value: Value; label: string; icon?: string }[];
  onChange(value: Value): void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: SPACE[1],
        padding: SPACE[0.5],
        borderRadius: RADIUS.lg,
        backgroundColor: theme.colors.surface1,
        alignSelf: "flex-start",
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: SPACE[1.5],
              height: controlHeight(compact, "sm"),
              paddingHorizontal: SPACE[3],
              borderRadius: RADIUS.lg,
              backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
            })}
          >
            {option.icon ? (
              <Icon name={option.icon} size={14} color={selected ? theme.colors.foreground : theme.colors.foregroundMuted} />
            ) : null}
            <Text
              style={{
                color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontSize: font(theme).body,
                fontWeight: selected ? WEIGHT.medium : WEIGHT.normal,
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 모달 입력칸 위 라벨: 아이콘 + medium 글자(구조 라벨). */
export function FieldLabel({ theme, icon, text }: { theme: PluginTheme; icon: string; text: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1.5] }}>
      <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{text}</Text>
    </View>
  );
}

/** 긴 목록을 나눠 그릴 때 끝에 붙이는 「N개 더 보기」. 항목이 수백 개여도 화면을 여는 데 오래 걸리지 않게 한다. */
export function ShowMore({ theme, rest, unit = "개", onPress }: { theme: PluginTheme; rest: number; unit?: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        paddingVertical: SPACE[2],
        borderRadius: RADIUS.md,
        alignItems: "center",
        backgroundColor: hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${rest}${unit} 더 보기`}</Text>
    </Pressable>
  );
}
