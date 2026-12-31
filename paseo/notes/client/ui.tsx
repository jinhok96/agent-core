import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, View, type TextInputProps } from "react-native";

/*
 * Paseo 디자인 토큰(packages/app/src/styles/theme.ts)과 규칙(docs/design.md)을 dispatch-board/client/ui.tsx 에서 옮겨 온 것이다.
 * 플러그인 SDK 에 Button·입력칸·세그먼트가 없어 같은 모양으로 다시 만든다. 카드·행·섹션은 SDK 의 Settings* 를 쓴다.
 */
/** 글자 크기. Paseo 설정 > Appearance 의 크기를 따른다(theme.fontSize, 0.21 미만 앱은 기본값). */
export function font(theme: PluginTheme) {
  return { body: theme.fontSize?.base ?? 14, meta: theme.fontSize?.sm ?? 12 };
}
export const SPACE = { 0.5: 2, 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16, 6: 24 } as const;
export const RADIUS = { lg: 8, full: 9999 } as const;
export const WEIGHT = { normal: "normal", medium: "500" } as const;

/** 손가락으로 쓰는 기기. 창이 넓어도(펼친 폴더블·태블릿) 단추를 손가락 크기로 두고, 마우스를 올려야 뜨는 단추를 늘 보인다. */
export const TOUCH = Platform.OS !== "web" || Boolean((globalThis as { matchMedia?(q: string): { matches: boolean } }).matchMedia?.("(pointer: coarse)").matches);

/** 포인터 32, 터치 44 (control-geometry.ts). sm 은 28 / 32. */
export function controlHeight(compact: boolean, size: "md" | "sm" = "md") {
  if (size === "sm") return compact || TOUCH ? 32 : 28;
  return compact || TOUCH ? 44 : 32;
}

type PressState = { pressed: boolean; hovered?: boolean };

/**
 * Paseo `<Button>`: pill, 높이 32(터치 44), medium 굵기 라벨.
 * default 는 화면에 하나만(accent), secondary 는 같은 무게의 짝, outline 은 줄 안의 드문 동작, ghost 는 크롬.
 */
export function Button({
  theme,
  label,
  onPress,
  variant = "secondary",
  compact = false,
  danger = false,
  disabled = false,
  icon,
}: {
  theme: PluginTheme;
  label: string;
  icon?: string;
  onPress(): void;
  /** destructive 는 확인 안의 최종 버튼에만 쓴다(design.md §4). */
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive";
  compact?: boolean;
  /** 확인 뒤의 파괴적 동작. 글자만 위험 색으로 바꾼다. */
  danger?: boolean;
  disabled?: boolean;
}) {
  const fill = {
    default: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
    secondary: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.surface2 },
    outline: { backgroundColor: "transparent", borderColor: theme.colors.border },
    ghost: { backgroundColor: "transparent", borderColor: "transparent" },
    destructive: { backgroundColor: theme.colors.statusDanger, borderColor: theme.colors.statusDanger },
  }[variant];
  // statusDanger 는 다크 테마에서 밝아 흰 글자 대비가 낮으므로 destructive 는 바탕색 글자를 쓴다.
  const textColor = danger ? theme.colors.statusDanger : variant === "destructive" ? theme.colors.surface0 : variant === "default" ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: SPACE[1.5],
        height: controlHeight(compact),
        paddingHorizontal: SPACE[4],
        borderRadius: RADIUS.full,
        borderWidth: 1,
        ...fill,
        ...(hovered && !disabled && (variant === "ghost" || variant === "outline") ? { backgroundColor: theme.colors.surface2 } : null),
        // 비활성은 색을 바꾸지 않고 흐리게만 한다(design.md §11).
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={16} color={textColor} /> : null}
      <Text style={{ color: textColor, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{label}</Text>
    </Pressable>
  );
}

/** 아이콘만 있는 행 안 동작(Paseo `<ToolbarButton>` 모양): sm 원, muted 글리프가 hover 때 foreground 로 밝아진다. */
export function IconButton({ theme, compact, icon, label, onPress }: { theme: PluginTheme; compact: boolean; icon: string; label: string; onPress(): void }) {
  const size = controlHeight(compact, "sm");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => ({
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.full,
        backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      {({ hovered, pressed }: PressState) => (
        <Icon name={icon} size={16} color={hovered || pressed ? theme.colors.foreground : theme.colors.foregroundMuted} />
      )}
    </Pressable>
  );
}

/** 입력칸: 컨트롤 높이, 반경 lg, border 토큰. 포커스되면 테두리만 강조색. */
export function FieldInput({
  theme,
  compact,
  multiline = false,
  insetRight = 0,
  ...props
}: Omit<TextInputProps, "style"> & { theme: PluginTheme; compact: boolean; /** 입력칸 안 오른쪽에 겹쳐 둘 버튼 자리. */ insetRight?: number }) {
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      placeholderTextColor={theme.colors.foregroundMuted}
      underlineColorAndroid="transparent"
      {...props}
      multiline={multiline}
      onFocus={(event) => {
        setFocused(true);
        props.onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        props.onBlur?.(event);
      }}
      style={{
        color: theme.colors.foreground,
        fontSize: font(theme).body,
        minHeight: multiline ? 120 : controlHeight(compact),
        paddingLeft: SPACE[3],
        paddingRight: SPACE[3] + insetRight,
        paddingVertical: multiline ? SPACE[2] : 0,
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: focused ? theme.colors.accent : theme.colors.border,
        backgroundColor: theme.colors.surface0,
        textAlignVertical: multiline ? "top" : "center",
        outlineWidth: 0,
      }}
    />
  );
}

/** 모달 입력칸 위 라벨: medium 글자(구조 라벨). 보조 설명은 muted sm 로 아래에 붙인다. */
export function FieldLabel({ theme, text, hint }: { theme: PluginTheme; text: string; hint?: string }) {
  return (
    <View style={{ gap: SPACE[0.5] }}>
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{text}</Text>
      {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{hint}</Text> : null}
    </View>
  );
}

/** 고정폭 글꼴. */
export const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' });

/** 오류를 사용자에게 보일 문장으로. 플러그인 RPC 오류는 「Request failed: … requestType=… code=…」 로 감싸 오므로 서버 문장만 꺼낸다. */
export function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Request failed: /, "").replace(/\s+requestType=\S+(\s+code=\S+)?\s*$/, "");
}

/** #rrggbb 색에 투명도를 붙인다. 다른 형식이면 그대로 돌려준다. */
export function alpha(color: string, opacity: number) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return color + Math.round(opacity * 255).toString(16).padStart(2, "0");
}
